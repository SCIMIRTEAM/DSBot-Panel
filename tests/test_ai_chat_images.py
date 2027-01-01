import base64
import copy
import json
import socket
import sys
import time
import unittest
from io import BytesIO
from unittest.mock import Mock, patch

import test_ai_chat as base
import images
import llm_client
from config_store import Store
from engine import Message

try:
    from PIL import Image
except ImportError:
    Image = None

URL = 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=abc&rkey=xyz'
CQ = '[CQ:image,file=abc.jpg,url=' + URL.replace('&', '&amp;') + ']'


def picture(size=(1600, 800), fmt='PNG', mode='RGB'):
    out = BytesIO()
    Image.new(mode, size, 'red').save(out, fmt)
    return out.getvalue()


def provider(pid, vision=False):
    return dict(id=pid, name=pid, enabled=True, baseUrl='https://example.test/v1',
                model=pid, supportsImages=vision)


ANSWER = json.dumps(dict(should_reply=True, reason='测试', messages=['看到了']), ensure_ascii=False)


@unittest.skipIf(Image is None, 'Pillow not installed')
class ImageTests(base.Fixture):
    def setUp(self):
        super().setUp()
        self.store.save(dict(providers=[provider('text'), provider('vision', True)],
                             spamMaxMsgs=50))
        self.engine = self.app.engine
        self.addCleanup(self.engine.close)
        self.calls = []

        def chat(model, messages, instruction, temperature):
            self.calls.append((model['model'], copy.deepcopy(messages)))
            return ANSWER, 100
        p = patch('llm_client.chat', side_effect=chat)
        p.start()
        self.addCleanup(p.stop)

    def data(self):
        return images.data_url(picture(), 'image/png')

    def generate(self, raw):
        c = self.store.config
        m = Message.read(base.event('private', text=raw), c)
        return m, self.engine.generate(m, c, m.options(c), test=True)

    def wait(self, condition):
        end = time.monotonic() + 4
        while time.monotonic() < end:
            if condition():
                return
            time.sleep(.01)
        self.fail('等待超时')

    def submit(self, fn, *args):
        import threading
        threading.Thread(target=fn, args=args, daemon=True).start()
        return True

    def idle(self):
        with self.engine.dlock:
            return not self.engine.convs

    def test_parse_images_and_faces(self):
        text, found = images.parse(CQ + '[CQ:face,id=1][CQ:mface,emoji_id=2][CQ:market_face,id=3]'
                                   '[CQ:image,file=x,sub_type=1][CQ:image,file=y,summary=&#91;动画表情&#93;]', '123')
        self.assertEqual(text, '[图片]' + '[表情]' * 5)
        self.assertEqual([i.url for i in found], [URL])
        _, found = images.parse('[CQ:image,url=' + URL + '][CQ:image,file=' + URL + ']', '123')
        self.assertEqual([i.url for i in found], [URL, URL])
        text, found = images.parse('&#91;图片不可用&#93;[图片不可用]', '123')
        self.assertEqual(text, '[图片][图片]')
        self.assertEqual(len(found), 2)
        e = base.event('private', text='[image]')
        e['segments'] = [dict(type='image', data=dict(url=URL))]
        self.assertEqual(images.parse_event(e, '123')[0], '[图片]')
        self.assertEqual(images.parse_event(e, '123')[1][0].url, URL)

    def test_faces_never_use_vision(self):
        with patch('images.download') as download:
            _, result = self.generate('[CQ:mface,emoji_id=1][CQ:face,id=2]')
        download.assert_not_called()
        self.assertEqual(self.calls[0][0], 'text')
        self.assertIsInstance(self.calls[0][1][-1]['content'], str)
        self.assertNotIn('imageCount', result)

    def test_compression(self):
        result = images.compress(picture(mode='RGBA'), 10 * 1024 * 1024)
        self.assertTrue(result.startswith('data:image/jpeg;base64,'))
        raw = base64.b64decode(result.split(',', 1)[1])
        with Image.open(BytesIO(raw)) as im:
            self.assertEqual((im.format, im.size, im.mode), ('JPEG', (1280, 640), 'RGB'))
        with patch('images.OUTPUT_MAX', 900):
            small = images.compress(picture(), 100000)
        self.assertLessEqual(len(base64.b64decode(small.split(',', 1)[1])), 900)
        with self.assertRaises(ValueError):
            images.compress(b'not an image', 1000)
        with self.assertRaises(ValueError):
            images.compress(picture(), 10)

    def test_reject_unsafe_urls(self):
        for url in ('file:///etc/passwd', 'http://127.0.0.1/a', 'https://qq.com.evil.test/a',
                    'https://evilqq.com/a', 'https://user:pass@qq.com/a', 'https://qq.com:8080/a'):
            with self.subTest(url=url), self.assertRaises(ValueError):
                images.allowed(url)
        private = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('127.0.0.1', 443))]
        with patch('socket.getaddrinfo', return_value=private), self.assertRaises(ValueError):
            images.connect(URL)
        with self.assertRaises(ValueError):
            images.from_data_url('https://example.test/a.png', self.store.config)

    def test_download_without_credentials_and_size_limit(self):
        public = [(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443))]
        conn = Mock()
        with patch('socket.getaddrinfo', return_value=public), patch('http.client.HTTPSConnection', return_value=conn):
            images.connect(URL)
        headers = conn.request.call_args.kwargs['headers']
        self.assertNotIn('Authorization', headers)
        self.assertNotIn('Cookie', headers)

        def response(status=200, body=b'abc', location=None):
            c = Mock()
            r = c.getresponse.return_value
            r.status = status
            r.getheader.side_effect = lambda k: location if k == 'Location' else None
            stream = BytesIO(body)
            r.read.side_effect = stream.read
            return c
        with patch('images.connect', return_value=response()):
            self.assertEqual(images.download(URL, 10), b'abc')
        with patch('images.connect', return_value=response(body=b'x' * 11)), self.assertRaises(ValueError):
            images.download(URL, 10)
        with patch('images.connect', return_value=response(302, location='http://127.0.0.1/x')):
            with self.assertRaises(ValueError):
                images.download(URL, 10)
        c = response(404)
        with patch('images.connect', return_value=c) as download:
            ref = images.ImageRef(URL)
            self.assertIsNone(ref.load(self.store.config))
            self.assertIsNone(ref.load(self.store.config))
            self.assertEqual(download.call_count, 1)

    def test_vision_routes_past_text_provider_and_limits_count(self):
        with patch('images.download', return_value=picture()) as download:
            _, result = self.generate('报错了' + CQ * 4)
        self.assertEqual(download.call_count, 3)
        self.assertEqual([c[0] for c in self.calls], ['vision'])
        content = self.calls[0][1][-1]['content']
        self.assertEqual(content[0]['type'], 'text')
        self.assertEqual([p['type'] for p in content[1:]], ['image_url'] * 3)
        self.assertTrue(all(p['image_url']['url'].startswith('data:image/jpeg;base64,') for p in content[1:]))
        self.assertIn('另有 1 张图片', content[0]['text'])
        self.assertEqual((result['imageCount'], result['imagesSeen']), (4, 3))

    def test_fallbacks_to_text(self):
        for mode in ('disabled', 'unsupported', 'unavailable'):
            with self.subTest(mode=mode):
                self.calls.clear()
                self.store.save(dict(imageEnabled=mode != 'disabled',
                                     providers=[provider('text'), provider('vision', mode != 'unsupported')]))
                raw = '&#91;图片不可用&#93;' if mode == 'unavailable' else CQ
                with patch('images.download', return_value=picture()) as download:
                    _, result = self.generate(raw)
                if mode != 'unavailable':
                    download.assert_not_called()
                self.assertEqual(self.calls[0][0], 'text')
                content = self.calls[0][1][-1]['content']
                self.assertIn(images.UNAVAILABLE, content)
                self.assertIn('请用户用文字描述', content)
                self.assertEqual(result['imagesSeen'], 0)

    def test_text_messages_and_token_allowance(self):
        self.generate('你好')
        self.assertEqual(self.calls[-1][0], 'text')
        c = copy.deepcopy(self.store.config)
        c['providers'] = [dict(provider('v1', True), apiKey=''), dict(provider('v2', True), apiKey='')]
        c['fallbackPromptTokens'] = 1000
        msg = [dict(role='system', content='s'), dict(role='user', content=[
            dict(type='text', text='[图片]'), dict(type='image_url', image_url=dict(url=self.data()))])]
        with patch('llm_client.chat', return_value=(ANSWER, 1500)) as chat:
            result = llm_client.decide(c, msg, True)
        self.assertEqual(result['provider'], 'v1')
        self.assertEqual(chat.call_count, 1)
        with patch('llm_client.chat', side_effect=[ValueError(), (ANSWER, 100)]) as chat:
            result = llm_client.decide(c, msg, True)
        self.assertEqual(result['provider'], 'v2')

    def test_debounced_images_memory_and_log(self):
        self.store.save(dict(private=dict(debounceSec=.2, debounceMaxSec=1)))
        fetched = __import__('threading').Event()

        def download(url, limit):
            fetched.set()
            return picture()
        with patch('images.download', side_effect=download) as dl:
            self.engine.receive(base.event('private', text=CQ), self.submit)
            self.assertTrue(fetched.wait(2))
            time.sleep(.03)
            self.engine.receive(base.event('private', text='这个报错怎么办'), self.submit)
            self.engine.receive(base.event('private', text=CQ), self.submit)
            self.wait(lambda: self.plugin.send_private_message.call_count == 1 and self.idle())
        self.assertEqual(dl.call_count, 2)
        self.assertEqual(len(self.calls), 1)
        content = self.calls[0][1][-1]['content']
        self.assertIn('这个报错怎么办', content[0]['text'])
        self.assertEqual(sum(p['type'] == 'image_url' for p in content), 2)
        users = self.store.rows("SELECT content FROM messages WHERE role='user' ORDER BY id")
        self.assertEqual([r['content'] for r in users], ['[图片]', '这个报错怎么办', '[图片]'])
        logs = self.query('logs', {})['logs']
        self.assertEqual(logs[0]['image_count'], 2)
        dump = '\n'.join(self.store.db.iterdump())
        self.assertNotIn('base64', dump)

    def test_chunked_test_upload(self):
        data = self.data()
        for index, start in enumerate(range(0, len(data), 400)):
            self.query('test_image_upload', dict(uploadId='u1', index=index, data=data[start:start+400]))
        job = self.query('test_chat_start', dict(scene='private', message='', imageUploads=['u1']))
        result = self.poll('test_chat_poll', job)
        self.assertEqual((result['imageCount'], result['imagesSeen']), (1, 1))
        self.assertEqual(self.calls[0][0], 'vision')
        self.assertFalse(self.app.uploads)
        self.plugin.send_private_message.assert_not_called()
        with self.assertRaises(Exception):
            self.query('test_image_upload', dict(uploadId='bad', index=1, data='x'))
        self.store.save(dict(imageMaxKB=1))
        with self.assertRaises(Exception):
            self.query('test_image_upload', dict(uploadId='big', index=0, data='x' * 3000))

    def test_config_validation_and_migration(self):
        for bad in (dict(imageMaxCount=0), dict(imageMaxCount=11), dict(imageMaxKB=0),
                    dict(imageMaxKB=20481), dict(imageEnabled='yes'),
                    dict(providers=[dict(provider('text'), supportsImages='yes')])):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.store.save(bad)
        c = copy.deepcopy(self.store.config)
        for k in ('imageEnabled', 'imageMaxCount', 'imageMaxKB'):
            c.pop(k)
        for p in c['providers']:
            p.pop('supportsImages')
        with self.store.db:
            self.store.db.execute('UPDATE settings SET value=? WHERE id=1', (json.dumps(c),))
            self.store.db.execute('ALTER TABLE decision_logs DROP COLUMN image_count')
        other = Store(self.plugin.state_dir)
        try:
            self.assertEqual((other.config['imageEnabled'], other.config['imageMaxCount']), (True, 3))
            self.assertFalse(other.config['providers'][0]['supportsImages'])
            self.assertIn('image_count', {r[1] for r in other.db.execute('PRAGMA table_info(decision_logs)')})
        finally:
            other.db.close()
