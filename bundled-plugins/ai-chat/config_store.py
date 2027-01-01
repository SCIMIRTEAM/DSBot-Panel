"""Configuration snapshots and short serialized SQLite transactions."""
import copy
import json
import math
import os
import re
import sqlite3
import threading
import time

MODES = ('all', 'mention_or_prob', 'mention_only')
COMMON = dict(allowList=[], denyList=[], extraPrompt='', splitEnabled=True,
              typingMsPerChar=60, typingJitterMs=500, segmentDelayMinSec=0.8, segmentDelayMaxSec=4)
MODEL = dict(enabled=False, baseUrl='', model='', apiKey='', timeoutSec=25)
DEFAULTS = dict(
    providers=[], judge=dict(MODEL, timeoutSec=15), embeddings=dict(MODEL, topK=3),
    systemPrompt='你是友好自然的聊天助手，简洁回复。', botNames=[],
    maxReplyLength=400, delayMinSec=1.2, delayMaxSec=3.5,
    spamWindowSec=20, spamMaxMsgs=4, temperature=0.7,
    fallbackPromptTokens=3000,
    imageEnabled=True, imageMaxCount=3, imageMaxKB=10240,
    private=dict(COMMON, debounceSec=6, debounceMaxSec=20, maxSegments=4, enabled=True, cooldownSec=5, maxPerMinute=12, memoryLimit=30),
    group=dict(COMMON, debounceSec=8, debounceMaxSec=20, maxSegments=3, enabled=False, cooldownSec=8, maxPerMinute=6,
               defaultTriggerMode='mention_or_prob', sampleProbability=0.2,
               sharedMemoryLimit=30, senderMemoryLimit=5, perGroupOverrides={}))
LIMITS = dict(imageMaxCount=10, imageMaxKB=20480, debounceSec=120, debounceMaxSec=300, maxSegments=10, segmentDelayMinSec=60, segmentDelayMaxSec=60,
              temperature=2, maxReplyLength=4000, sampleProbability=1, timeoutSec=120,
              memoryLimit=100, sharedMemoryLimit=100, senderMemoryLimit=100,
              topK=10, delayMinSec=60, delayMaxSec=60, spamMaxMsgs=500, maxPerMinute=500)


def checked(key, value, default):
    if key in ('defaultTriggerMode', 'triggerMode'):
        assert_valid(value in MODES)
    elif type(default) in (float, int):
        minimum = 0 if key.startswith('typing') or key.endswith('Sec') or key in ('temperature', 'sampleProbability', 'fallbackPromptTokens') or key.endswith('Limit') else 1
        assert_valid(type(value) in (float, int) and math.isfinite(value)
                     and minimum <= value <= LIMITS.get(key, 86400))
        if key == 'timeoutSec':
            assert_valid(value > 0)
        if not key.endswith('Sec') and key not in ('temperature', 'sampleProbability'):
            assert_valid(type(value) is int)
    elif isinstance(default, list):
        assert_valid(isinstance(value, list))
        value = [str(v).strip() for v in value if str(v).strip()]
        if key == 'botNames':
            assert_valid(len(value) <= 100 and all(len(v) <= 100 for v in value))
        else:
            assert_valid(all(v.isdecimal() for v in value))
    else:
        assert_valid(type(value) is type(default))
    return value


def assert_valid(ok):
    if not ok:
        raise ValueError('配置格式或范围错误')


def merge(old, patch):
    assert_valid(isinstance(patch, dict))
    result = copy.deepcopy(old)
    for key, default in old.items():
        if key not in patch or key == 'apiKey':
            continue
        value = patch[key]
        if key == 'providers':
            previous = {p['id']: p for p in default}
            assert_valid(isinstance(value, list) and len(value) <= 16)
            result[key] = []
            for p in value:
                pid = p['id']
                assert_valid(re.fullmatch(r'[\w-]{1,64}', pid))
                base = previous.get(pid, dict(MODEL, id=pid, name='', enabled=True))
                base = {'supportsImages': False, **base}
                result[key].append(merge(base, p))
            assert_valid(len(set(p['id'] for p in value)) == len(value))
        elif key == 'perGroupOverrides':
            template = dict(enabled=False, triggerMode='all', sampleProbability=0.2,
                            cooldownSec=8, maxPerMinute=6, extraPrompt='')
            result[key] = {}
            for gid, item in value.items():
                assert_valid(gid.isdecimal())
                result[key][gid] = {
                    k: checked(k, item[k], d) if item.get(k) is not None else None
                    for k, d in template.items()}
        elif isinstance(default, dict):
            result[key] = merge(default, value)
        else:
            result[key] = checked(key, value, default)
    if 'apiKey' in old:
        secret = patch.get('apiKey', '').strip()
        assert_valid(len(secret) <= 4096 and not any(c in secret for c in '\r\n'))
        if patch.get('clearApiKey') is True:
            result['apiKey'] = ''
        elif secret:
            result['apiKey'] = secret
        elif old['apiKey'] and old['baseUrl'].rstrip('/') != result['baseUrl'].rstrip('/'):
            raise ValueError('修改地址时请重新填写或清除密钥')
    return result


def models(config):
    return [*config['providers'], config['judge'], config['embeddings']]


def redact(value, config):
    keys = sorted({p['apiKey'] for p in models(config) if p['apiKey']}, key=len, reverse=True)

    def clean(v):
        if isinstance(v, str):
            for key in keys:
                v = v.replace(key, '****')
        elif isinstance(v, dict):
            return {k: x if k in ('jobId', 'status', 'apiKeyMasked') else clean(x)
                    for k, x in v.items() if k != 'apiKey'}
        elif isinstance(v, list):
            return [clean(x) for x in v]
        return v
    return clean(value)


def public(config):
    result = copy.deepcopy(config)
    for p in models(result):
        key = p.pop('apiKey')
        p['hasApiKey'] = bool(key)
        p['apiKeyMasked'] = ('sk-****' + key[-4:] if len(key) > 8 else '****') if key else ''
    return result


class Store:
    def __init__(self, directory):
        path = os.path.join(directory, 'ai_chat.db')
        fd = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        os.fchmod(fd, 0o600)
        os.close(fd)
        self.lock = threading.RLock()
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=0.25)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
        PRAGMA journal_mode=WAL;
        PRAGMA foreign_keys=ON;
        CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT,
          qq TEXT, scene TEXT, target_id TEXT, user_id TEXT, sender_name TEXT,
          role TEXT, content TEXT, created_at REAL);
        CREATE INDEX IF NOT EXISTS context ON messages(qq,scene,target_id,id);
        CREATE INDEX IF NOT EXISTS speaker ON messages(qq,scene,target_id,user_id,id);
        CREATE INDEX IF NOT EXISTS counts ON messages(scene);
        CREATE TABLE IF NOT EXISTS decision_logs(id INTEGER PRIMARY KEY, created_at REAL,
          qq TEXT, scene TEXT, target_id TEXT, user_id TEXT, sender_name TEXT,
          message_preview TEXT, action TEXT, reason TEXT, reply_preview TEXT,
          provider TEXT, latency_ms INTEGER);
        CREATE TABLE IF NOT EXISTS kb_docs(id INTEGER PRIMARY KEY AUTOINCREMENT,
          title TEXT, content TEXT, updated_at REAL);
        CREATE TABLE IF NOT EXISTS kb_chunks(id INTEGER PRIMARY KEY AUTOINCREMENT,
          doc_id INTEGER REFERENCES kb_docs(id) ON DELETE CASCADE,
          chunk_index INTEGER, content TEXT, embedding_json TEXT);
        CREATE INDEX IF NOT EXISTS chunks ON kb_chunks(doc_id);
        """)
        with self.db:
            self.db.execute('BEGIN IMMEDIATE')
            if 'segments_json' not in {r['name'] for r in self.db.execute('PRAGMA table_info(decision_logs)')}:
                self.db.execute('ALTER TABLE decision_logs ADD COLUMN segments_json TEXT')
            if 'image_count' not in {r['name'] for r in self.db.execute('PRAGMA table_info(decision_logs)')}:
                self.db.execute('ALTER TABLE decision_logs ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0')
            row = self.db.execute('SELECT value FROM settings WHERE id=1').fetchone()
            self.config = copy.deepcopy(DEFAULTS)
            if row:
                saved = json.loads(row[0])
                self.config.update(saved)
                self.config['providers'] = [{'supportsImages': False, **p} for p in self.config['providers']]
                for scene in ('private', 'group'):
                    self.config[scene] = {**copy.deepcopy(DEFAULTS[scene]), **saved.get(scene, {})}
                if self.config != saved:
                    self.db.execute('UPDATE settings SET value=? WHERE id=1', (json.dumps(self.config, ensure_ascii=False),))

    def rows(self, sql, args=()):
        with self.lock:
            return [dict(r) for r in self.db.execute(sql, args)]

    def save(self, patch):
        with self.lock:
            c = merge(self.config, patch)
            assert_valid(c['delayMinSec'] <= c['delayMaxSec'])
            for scene in ('private', 'group'):
                assert_valid(c[scene]['segmentDelayMinSec'] <= c[scene]['segmentDelayMaxSec'])
                assert_valid(not c[scene].get('debounceSec', 0) or
                             c[scene]['debounceSec'] <= c[scene].get('debounceMaxSec', 20))
            data = json.dumps(c, ensure_ascii=False)
            assert_valid(len(data.encode()) <= 96000)
            with self.db:
                if any(c['embeddings'][k] != self.config['embeddings'][k] for k in ('model','baseUrl')):
                    self.db.execute('UPDATE kb_chunks SET embedding_json=NULL')
                self.db.execute('REPLACE INTO settings VALUES(1,?)', (data,))
            self.config = c
            return public(c)

    def remember(self, qq, scene, target, user, name, role, content):
        with self.lock, self.db:
            return self.db.execute('INSERT INTO messages VALUES(NULL,?,?,?,?,?,?,?,?)',
                                   (qq, scene, target, user, name, role, content, time.time())).lastrowid

    def history(self, qq, scene, target, user, before, options, exclude=()):
        sql = 'SELECT * FROM messages WHERE qq=? AND scene=? AND target_id=? AND id<? '
        args = (qq, scene, target, before)
        if exclude:
            sql += 'AND id NOT IN (' + ','.join('?' for _ in exclude) + ') '
            args += tuple(exclude)
        limit = options['memoryLimit' if scene == 'private' else 'sharedMemoryLimit']
        recent = self.rows(sql + 'ORDER BY id DESC LIMIT ?', (*args, limit))
        if scene == 'group':
            extra = self.rows(sql + 'AND user_id=? ORDER BY id DESC LIMIT ?',
                              (*args, user, options['senderMemoryLimit']))
            seen = {r['id'] for r in recent}
            for row in extra:
                if row['id'] not in seen:
                    row['earlier'] = True
                    recent.append(row)
        return recent[::-1]

    def clear_memory(self, scope='all', target_id=None):
        assert_valid(scope in ('private','group','all'))
        with self.lock, self.db:
            self.db.execute("""DELETE FROM messages WHERE (?='all' OR scene=?)
                             AND (? IS NULL OR target_id=?)""", (scope, scope, target_id, target_id))

    def log(self, config, qq, scene, target, user, name, message, action, reason, reply, provider, ms, segments=None, image_count=0):
        fields = redact([qq, scene, target, user, name, message, action, reason, reply, provider], config)
        details = json.dumps(redact(segments or [], config), ensure_ascii=False)
        with self.lock, self.db:
            self.db.execute("""INSERT INTO decision_logs
                              (created_at,qq,scene,target_id,user_id,sender_name,message_preview,action,reason,
                               reply_preview,provider,latency_ms,segments_json,image_count)
                              VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                            (time.time(), *(s[:140] for s in fields), ms, details, image_count))
            self.db.execute('DELETE FROM decision_logs WHERE id <= (SELECT max(id)-500 FROM decision_logs)')
