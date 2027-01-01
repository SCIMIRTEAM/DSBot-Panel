"""Small OpenAI-compatible client. Never forward credentials across redirects."""
import json
import math
import re
from urllib.request import HTTPRedirectHandler, Request, build_opener
from urllib.parse import urlsplit


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


class ModelError(Exception):
    pass


def configured(model):
    return model['enabled'] and model['baseUrl'].strip() and model['model'].strip()


def post(model, endpoint, **fields):
    url = model['baseUrl'].strip().rstrip('/')
    parts = urlsplit(url)
    if parts.scheme not in ('http', 'https') or not parts.hostname or parts.username or parts.query or parts.fragment:
        raise ModelError('接口地址无效')
    if not url.endswith('/' + endpoint):
        url += '/' + endpoint
    # Some API relays (often behind a CDN/WAF) reject urllib's default UA with 403/1010.
    headers = {'Content-Type': 'application/json', 'User-Agent': 'dsbot-ai-chat/1.1'}
    if model['apiKey']:
        headers['Authorization'] = 'Bearer ' + model['apiKey']
    req = Request(url, json.dumps(dict(model=model['model'], **fields)).encode(), headers)
    with build_opener(NoRedirect).open(req, timeout=model['timeoutSec']) as response:
        data = response.read(1048577)
        if not 200 <= response.status < 300 or len(data) > 1048576:
            raise ModelError('接口响应异常')
        return json.loads(data)


def embed(model, text):
    vec = post(model, 'embeddings', input=text)['data'][0]['embedding']
    if not isinstance(vec, list) or not 0 < len(vec) <= 8192 or not all(
            type(n) in (float, int) and math.isfinite(n) for n in vec) or not any(vec):
        raise ModelError('向量无效')
    return vec


def parse_ai_json(text, must_reply=False):
    raw = re.sub(r'<think>[\s\S]*?</think>', '', text).strip() if isinstance(text, str) else ''
    candidate = raw
    start = candidate.find('{')
    if start >= 0:
        candidate = candidate[start:]
        try:
            try:
                obj, _ = json.JSONDecoder().raw_decode(candidate)
            except ValueError:
                candidate = candidate.translate(str.maketrans('“”＂', '"""'))
                obj, _ = json.JSONDecoder().raw_decode(re.sub(r',\s*([}\]])', r'\1', candidate))
            flag = obj.get('should_reply', True if must_reply and ('reply' in obj or 'messages' in obj) else None)
            if isinstance(flag, str):
                flag = {'true': True, 'false': False}[flag.strip().lower()]
            reason, reply = obj.get('reason', ''), obj.get('reply', '')
            parts = obj.get('messages', [reply])
            if (type(flag) is bool and isinstance(reason, str) and isinstance(parts, list)
                    and all(isinstance(part, str) for part in parts)):
                parts = [part.strip() for part in parts if part.strip()]
                reply = '\n'.join(parts)
                reason.encode()
                reply.encode()
                return dict(should_reply=flag, reason=reason.strip(), reply=reply, messages=parts)
        except (KeyError, ValueError, TypeError, RecursionError):
            pass
    looks_like_json = re.search(
        r'^(?:[\[\]{"\x60]|null$|true$|false$)|should_reply|'
        r'(?:reply|reason|messages)["“”＂\x27]?\s*[:：]|["“＂\x27]messages["”＂\x27]|'
        r'\{\s*["“＂\x27]?messages\b', raw, re.I)
    if must_reply and raw and not looks_like_json:
        return dict(should_reply=True, reason='直接回复', reply=raw, messages=[raw])
    return dict(should_reply=False, reason='JSON解析失败', reply='', messages=[])


def chat(model, messages, instruction, temperature):
    context = [dict(role='system', content=messages[0]['content'] + '\n' + instruction), *messages[1:]]
    result = post(model, 'chat/completions', messages=context, temperature=temperature)
    text = result['choices'][0]['message']['content']
    if not isinstance(text, str) or not text.strip() or len(text) > 32768:
        raise ModelError('回复格式错误')
    text.encode()
    usage = result.get('usage')
    tokens = usage.get('prompt_tokens') if isinstance(usage, dict) else None
    return text, tokens if type(tokens) is int and tokens >= 0 else None


class InjectedPrompt(ModelError):
    pass


def text_only(messages):
    last = messages[-1]
    if not isinstance(last.get('content'), list):
        return messages
    text = '\n'.join(part.get('text', '') for part in last['content'] if part.get('type') == 'text')
    text = re.sub(r'\n（本条消息附带 \d+ 张图片[^\n]*', '', text)
    text = text.replace('[图片]', '[用户发送了一张图片，无法查看]')
    if '[用户发送了一张图片，无法查看]' not in text:
        text += '\n[用户发送了一张图片，无法查看]'
    text += '\n（你无法看到用户发送的图片，不要猜测图片内容，请用户用文字描述图片内容。）'
    return [*messages[:-1], dict(last, content=text)]


def decide(config, messages, must_reply, opts=None):
    judge = config['judge']
    judged = None
    if not must_reply and configured(judge):
        try:
            judge_messages = messages if judge.get('supportsImages', False) else text_only(messages)
            answer = chat(judge, judge_messages,
                '判断是否适合参与对话，不适合时 should_reply 为 false，严格输出 JSON {"should_reply":true,"reason":"理由"}', 0.01)
            judged = parse_ai_json(answer[0] if isinstance(answer, tuple) else answer)
            if judged['reason'] == 'JSON解析失败':
                judged = None
            elif not judged['should_reply']:
                return dict(judged, provider=judge['model'])
        except Exception:
            judged = None

    direct = must_reply or judged is not None
    opts = opts or config['private' if must_reply else 'group']
    count = opts['maxSegments'] if opts['splitEnabled'] else 1
    instruction = ('必须回复当前消息。' if direct else '判断是否应参与，不参与时 should_reply 为 false，messages 为空数组。')
    instruction += ('严格输出 JSON {"should_reply":true,"reason":"理由","messages":["回复正文"]}。'
                    f"每条最多 {config['maxReplyLength']} 字。")
    instruction += ('回复时只返回 1 条消息。' if count == 1 else
                    f'像真人聊天一样自然拆分，用短句，一个想法一条，内容短时只发 1 条，最多 {count} 条。')
    malformed = False
    # A relay may silently inject its own hidden prompt; such replies report an
    # inflated prompt_tokens. Discard them and continue with the next provider.
    limit = config.get('fallbackPromptTokens', 0)
    usable = [m for m in config['providers'] if configured(m)]
    content = messages[-1].get('content')
    image_count = sum(1 for part in content if part.get('type') == 'image_url') if isinstance(content, list) else 0
    request_messages = messages
    candidates = list(enumerate(usable))
    if image_count:
        vision = [(i, m) for i, m in candidates if m.get('supportsImages', False)]
        if vision:
            candidates = vision
            # Image input itself consumes tokens; don't mistake that for an injected prompt.
            if limit:
                limit += 1500 * image_count
        else:
            request_messages = text_only(messages)
    for position, (index, model) in enumerate(candidates):
        has_next = position + 1 < len(candidates)
        try:
            answer = chat(model, request_messages, instruction, config['temperature'])
            text, tokens = answer if isinstance(answer, tuple) else (answer, None)
            if limit and has_next and tokens is not None and tokens > limit:
                raise InjectedPrompt('输入 token 超过阈值，疑似被注入隐藏提示词')
            result = parse_ai_json(text, direct)
            if result['reason'] == 'JSON解析失败' or (
                    (direct or result['should_reply']) and not result['reply']):
                malformed = True
                continue
            if direct:
                result['should_reply'] = True
            if judged:
                result['reason'] = judged['reason']
            out = dict(result, provider=model['name'] or model['model'], promptTokens=tokens,
                       fallback=index > 0)
            if image_count and request_messages is not messages:
                out['imagesSeen'] = 0
            return out
        except Exception:
            continue
    raise ModelError('JSON解析失败' if malformed else '没有可用的主模型，请检查配置或网络')
