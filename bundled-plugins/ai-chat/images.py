"""Extract, download and compress images. Image bytes stay in memory only."""
import base64
import http.client
import io
import os
import stat
import ipaddress
import re
import socket
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urljoin, urlsplit

UNAVAILABLE = '[用户发送了一张图片，无法查看]'
OUTPUT_MAX = 1024 * 1024
QQ_DOMAINS = ('qq.com', 'qq.com.cn', 'qpic.cn', 'gtimg.cn', 'gtimg.com', 'qlogo.cn')
FACES = {'face', 'mface', 'market_face', 'marketface', 'bface', 'sface', 'emoji', 'dice', 'rps'}
TOKEN = re.compile(r'\[CQ:(\w+)(?:,([^\]]*))?\]|&#91;图片不可用&#93;|\[图片不可用\]')
decode_lock = threading.Lock()
pool_lock = threading.Lock()
pool = None
queued = 0


def unescape(s):
    return re.sub(r'&#44;|&#93;|&#91;|&amp;', lambda m: {
        '&#44;': ',', '&#93;': ']', '&#91;': '[', '&amp;': '&'}[m.group(0)], s)


class ImageRef:
    def __init__(self, url='', data=None):
        self.url = url
        self.data = data
        self.done = data is not None
        self.lock = threading.Lock()
        self.started = False

    def __repr__(self):
        return '<ImageRef>'

    def load(self, config):
        with self.lock:
            if not self.done:
                self.done = True
                try:
                    if self.url:
                        limit = config.get('imageMaxKB', 10240) * 1024
                        if self.url.startswith('/'):
                            self.data = compress(read_local(self.url, limit), limit)
                        else:
                            self.data = compress(download(self.url, limit), limit)
                except Exception:
                    self.data = None
            return self.data


SHARED_IMAGE_DIR = '/var/lib/dsbot-shared/qq-images'


def is_http(value):
    return isinstance(value, str) and value.lower().startswith(('http://', 'https://'))


def local_image(value):
    """Path of an image Napuketto published for plugins, or '' if not one."""
    if not isinstance(value, str) or not value:
        return ''
    if value.startswith('file://'):
        value = value[7:]
    if not value.startswith(SHARED_IMAGE_DIR + '/'):
        return ''
    name = value[len(SHARED_IMAGE_DIR) + 1:]
    if not re.fullmatch(r'[A-Za-z0-9_.-]{1,120}', name) or name.startswith('.'):
        return ''
    return value


def add_image(data, images):
    summary = str(data.get('summary', '') or '')
    subtype = str(data.get('sub_type', data.get('subType', data.get('sub_type_id', ''))) or '')
    if subtype in ('1', 'sticker', 'emoji') or '表情' in summary:
        return '[表情]'
    url = next((v for v in (data.get('url'), data.get('file'), data.get('temp_url'), data.get('resource_id'))
                if is_http(v)), '')
    if not url:
        url = next((p for p in (local_image(data.get('file')), local_image(data.get('url'))) if p), '')
    if len(images) < 100:
        images.append(ImageRef(url if len(images) < 20 else ''))
    return '[图片]'


def parse(text, qq):
    images = []

    def token(m):
        kind = m.group(1)
        if kind is None:
            images.append(ImageRef(''))
            return '[图片]'
        params = {}
        for part in (m.group(2) or '').split(','):
            if '=' in part:
                k, v = part.split('=', 1)
                params[k] = unescape(v)
        if kind == 'at' and params.get('qq') == str(qq):
            return '@你'
        if kind == 'image':
            return add_image(params, images)
        if kind.lower() in FACES:
            return '[表情]'
        return '[' + kind + ']'

    # Keep the original handling of mentions directed at this bot.
    text = re.sub(rf'\[CQ:at,qq={re.escape(str(qq))}(?:,[^\]]*)?\]', '@你', text)
    result = TOKEN.sub(token, text)
    result = re.sub(r'\[CQ:(\w+)[^\]]*\]', r'[\1]', result)
    return result, tuple(images[:100])


def parse_event(event, qq):
    raw = event.get('rawMessage') or event.get('text') or ''
    text, images = parse(raw, qq)
    if not images:
        structured = event.get('segments') or event.get('message')
        if isinstance(structured, list):
            found = []
            for seg in structured:
                if isinstance(seg, dict) and seg.get('type') == 'image' and isinstance(seg.get('data'), dict):
                    add_image(seg['data'], found)
            if found:
                images = tuple(found[:100])
                if '[image]' in text:
                    text = text.replace('[image]', '[图片]')
                else:
                    text += '[图片]' * len(images)
    return text, images


def allowed(url):
    p = urlsplit(url)
    host = (p.hostname or '').lower().rstrip('.')
    if p.scheme not in ('http', 'https') or not host or p.username or p.password:
        raise ValueError('图片地址无效')
    if p.port not in (None, 80, 443):
        raise ValueError('图片端口无效')
    if not any(host == d or host.endswith('.' + d) for d in QQ_DOMAINS):
        raise ValueError('不是 QQ 图片地址')
    return p, host


def connect(url, timeout=10):
    p, host = allowed(url)
    port = p.port or (443 if p.scheme == 'https' else 80)
    infos = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    if not infos or any(not ipaddress.ip_address(i[4][0]).is_global for i in infos):
        raise ValueError('图片地址不可用')
    infos.sort(key=lambda i: i[0] != socket.AF_INET)

    def create(_address, timeout=timeout, source_address=None):
        last = None
        for family, kind, proto, _, addr in infos:
            s = socket.socket(family, kind, proto)
            try:
                s.settimeout(timeout)
                s.connect(addr)
                return s
            except OSError as exc:
                last = exc
                s.close()
        raise last or OSError('连接失败')

    cls = http.client.HTTPSConnection if p.scheme == 'https' else http.client.HTTPConnection
    conn = cls(host, port, timeout=timeout)
    conn._create_connection = create
    path = (p.path or '/') + ('?' + p.query if p.query else '')
    # QQ image URLs carry their own temporary signature; do not send any API credentials.
    conn.request('GET', path, headers={'User-Agent': 'Mozilla/5.0 dsbot-ai-chat/1.2', 'Accept': 'image/*'})
    return conn


def read_local(path, limit):
    if local_image(path) != path:
        raise ValueError('图片路径无效')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | getattr(os, 'O_CLOEXEC', 0))
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > limit:
            raise ValueError('图片过大或不是文件')
        with os.fdopen(fd, 'rb', closefd=False) as f:
            data = f.read(limit + 1)
    finally:
        os.close(fd)
    if len(data) > limit:
        raise ValueError('图片过大')
    return data


def download(url, limit):
    deadline = time.monotonic() + 20
    for _ in range(4):
        conn = connect(url)
        try:
            r = conn.getresponse()
            if r.status in (301, 302, 303, 307, 308):
                location = r.getheader('Location')
                if not location:
                    raise ValueError('图片重定向无效')
                url = urljoin(url, location)
                allowed(url)
                continue
            if r.status != 200:
                raise ValueError('图片下载失败')
            length = r.getheader('Content-Length')
            if length and int(length) > limit:
                raise ValueError('图片过大')
            out = bytearray()
            while True:
                chunk = r.read(65536)
                if not chunk:
                    break
                out += chunk
                if len(out) > limit or time.monotonic() > deadline:
                    raise ValueError('图片过大或下载超时')
            return bytes(out)
        finally:
            conn.close()
    raise ValueError('图片重定向过多')


def sniff(data):
    if data.startswith(b'\xff\xd8\xff'):
        return 'image/jpeg'
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'image/png'
    if data[:6] in (b'GIF87a', b'GIF89a'):
        return 'image/gif'
    if data[:4] == b'RIFF' and data[8:12] == b'WEBP':
        return 'image/webp'
    if data[:2] == b'BM':
        return 'image/bmp'
    raise ValueError('不支持的图片格式')


def data_url(data, mime):
    return 'data:' + mime + ';base64,' + base64.b64encode(data).decode('ascii')


def compress(data, limit):
    if not data or len(data) > limit:
        raise ValueError('图片为空或过大')
    mime = sniff(data)
    lib = '/opt/dsbot-panel/ai-chat-libs'
    if lib not in sys.path:
        sys.path.append(lib)
    try:
        from PIL import Image, ImageOps
    except ImportError:
        if len(data) <= min(limit, OUTPUT_MAX) and mime != 'image/bmp':
            return data_url(data, mime)
        raise ValueError('缺少图片处理组件') from None

    with decode_lock:
        with Image.open(io.BytesIO(data)) as im:
            if im.format == 'JPEG':
                im.draft('RGB', (1280, 1280))
            if im.width * im.height > 30_000_000:
                raise ValueError('图片分辨率过大')
            im.seek(0)
            im = ImageOps.exif_transpose(im)
            im.thumbnail((1280, 1280), Image.Resampling.LANCZOS)
            if im.mode in ('RGBA', 'LA') or (im.mode == 'P' and 'transparency' in im.info):
                rgba = im.convert('RGBA')
                bg = Image.new('RGB', rgba.size, 'white')
                bg.paste(rgba, mask=rgba.getchannel('A'))
                im = bg
            else:
                im = im.convert('RGB')
            cap = min(limit, OUTPUT_MAX)
            for _ in range(8):
                for quality in (85, 70, 55):
                    out = io.BytesIO()
                    im.save(out, 'JPEG', quality=quality, optimize=True)
                    if out.tell() <= cap:
                        return data_url(out.getvalue(), 'image/jpeg')
                if min(im.size) <= 32:
                    break
                im = im.resize((max(1, im.width * 3 // 4), max(1, im.height * 3 // 4)), Image.Resampling.LANCZOS)
    raise ValueError('图片压缩后仍过大')


def from_data_url(value, config):
    if not isinstance(value, str):
        raise ValueError('图片格式错误')
    limit = config.get('imageMaxKB', 10240) * 1024
    m = re.fullmatch(r'data:image/(?:png|jpeg|jpg|gif|webp|bmp);base64,([A-Za-z0-9+/=]+)', value)
    if not m or len(m.group(1)) > (limit * 4 // 3 + 8):
        raise ValueError('图片格式错误或过大')
    data = base64.b64decode(m.group(1), validate=True)
    return ImageRef(data=compress(data, limit))


def prefetch(images, config):
    global pool, queued
    if not images or not config.get('imageEnabled', True):
        return
    for index, image in enumerate(images[:config.get('imageMaxCount', 3)]):
        if image.done or not image.url or image.started:
            continue
        with pool_lock:
            if queued >= 12:
                return
            if pool is None:
                pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix='ai-chat-image')
            image.started = True
            queued += 1

        def task(image=image):
            global queued
            try:
                image.load(config)
            finally:
                with pool_lock:
                    queued -= 1
        pool.submit(task)
