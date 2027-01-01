import json
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from dsbot_plugin import DSBotPlugin
from config_store import Store, redact, public
from engine import Engine, Message
import images as image_lib
from knowledge import Knowledge
from llm_client import configured, ModelError


class Jobs:
    def __init__(self):
        self.pool = ThreadPoolExecutor(max_workers=4)
        self.slots = threading.BoundedSemaphore(32)
        self.jobs = {}

    def submit(self, fn, *args):
        if not self.slots.acquire(False):
            return None
        future = self.pool.submit(fn, *args)
        future.add_done_callback(lambda _: self.slots.release())
        return future

    # Only the SDK dispatcher accesses this registry. Workers complete futures.
    def start(self, fn, *args):
        if len(self.jobs) >= 48:
            oldest = next(k for k,f in self.jobs.items() if f.done())
            del self.jobs[oldest]
        future = self.submit(self.execute, fn, args)
        if not future:
            raise ValueError('队列已满')
        key = uuid.uuid4().hex
        self.jobs[key] = future
        return dict(jobId=key)

    @staticmethod
    def execute(fn, args):
        # Don't retain exceptions (and HTTP buffers in their tracebacks) in the registry.
        try:
            return dict(status='done', result=fn(*args))
        except ModelError as exc:
            return dict(status='error', error=str(exc))
        except Exception:
            return dict(status='error', error='任务失败，请检查接口和配置')

    def poll(self, key):
        future = self.jobs[key]
        if not future.done():
            return dict(status='running')
        return future.result()


class App:
    def __init__(self, plugin):
        self.plugin = plugin
        self.store = Store(plugin.state_dir)
        self.kb = Knowledge(self.store)
        self.engine = Engine(self.store, self.kb, plugin)
        self.jobs = Jobs()
        self.uploads = {}
        self.upload_lock = threading.Lock()
        self.synced = False
        plugin.on_config_change(self.configure)
        plugin.on_page_query(self.query)
        for scene in ('private','group'):
            plugin.on('message.'+scene)(self.receive)

    def configure(self, flags):
        patch = {k: dict(enabled=flags[k+'Enabled']) for k in ('private','group') if k+'Enabled' in flags}
        self.store.save(patch)
        self.synced = True

    def sync(self):
        if not self.synced:
            self.configure(self.plugin.call('get_config', timeout=0.4)['config'])

    def receive(self, event):
        try:
            self.sync()
            self.engine.receive(event, self.jobs.submit)
        except Exception:
            self.plugin.log('warn', '无法读取配置或处理消息')

    def groups(self):
        groups = []
        try:
            for account in self.plugin.get_accounts():
                qq = account['qq']
                try:
                    for item in self.plugin.get_group_list(qq, timeout=2.5):
                        groups.append(dict(qq=qq, id=str(item['group_id']), name=(item.get('group_name') or '')[:60]))
                        if len(groups) >= 2000:
                            return groups
                except Exception:
                    continue
        except Exception:
            return []
        return groups

    def upload(self, p):
        # Panel IPC accepts at most 256 KB, so test images are uploaded in chunks.
        uid, index, data = p['uploadId'], p['index'], p['data']
        if not isinstance(uid, str) or not 1 <= len(uid) <= 64 or type(index) is not int:
            raise ValueError()
        if not isinstance(data, str) or len(data) > 64000:
            raise ValueError()
        limit = self.store.config.get('imageMaxKB', 10240) * 1024 * 4 // 3 + 128
        with self.upload_lock:
            now = time.monotonic()
            for k in [k for k,v in self.uploads.items() if now-v['time'] > 300]:
                del self.uploads[k]
            if index == 0:
                self.uploads.pop(uid, None)
                if len(self.uploads) >= 6:
                    del self.uploads[min(self.uploads, key=lambda k:self.uploads[k]['time'])]
                self.uploads[uid] = dict(parts=[], size=0, time=now)
            u = self.uploads[uid]
            total = sum(v['size'] for v in self.uploads.values()) + len(data)
            if index != len(u['parts']) or u['size'] + len(data) > limit or total > 16 * 1024 * 1024:
                self.uploads.pop(uid, None)
                raise ValueError()
            u['parts'].append(data)
            u['size'] += len(data)
            u['time'] = now
        return dict(uploadId=uid)

    def start_test(self, p):
        p = dict(p)
        ids = p.pop('imageUploads', [])
        values = p.pop('images', []) or []
        if not isinstance(ids, list) or not isinstance(values, list) or len(ids) + len(values) > 10:
            raise ValueError()
        values = list(values)
        with self.upload_lock:
            for uid in ids:
                values.append(''.join(self.uploads.pop(uid)['parts']))
        return self.jobs.start(self.test, dict(p, images=values), self.store.config)

    def test(self, params, config):
        scene = params['scene']
        attached = params.get('images') or []
        text = params.get('message') or ''
        if scene not in ('private', 'group') or (not text.strip() and not attached):
            raise ValueError()
        refs = tuple(image_lib.from_data_url(v, config) for v in attached)
        if refs:
            text = (text.strip() + ' ' + '[图片]' * len(refs)).strip()
        msg = Message('0', scene, str(params.get('groupId','')), '1',
                      (params.get('sender') or '访客')[:80], text[:8000], bool(params.get('mention')),
                      images=refs)
        if msg.mention:
            msg.text = '@你 ' + msg.text
        return redact(self.engine.generate(msg, config, msg.options(config), test=True), config)

    def query(self, action, params):
        try:
            self.sync()
            result = redact(self.dispatch(action, params), self.store.config)
            if len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode()) > 245000:
                raise ValueError()
            return result
        except Exception:
            # The SDK forwards exception strings verbatim to the iframe.
            raise ValueError('操作失败，请检查参数、数据大小、任务状态或接口地址变更时的密钥') from None

    def dispatch(self, action, p):
        store = self.store
        if action == 'get_config':
            return public(store.config)
        if action == 'save_config':
            return store.save(p)
        if action == 'get_groups':
            return self.jobs.start(self.groups)
        if action == 'get_groups_poll':
            data = self.jobs.poll(p['jobId'])
            if data['status'] == 'done':
                offset = int(p.get('offset', 0))
                groups = data['result']
                return dict(status='done', result=groups[offset:offset+200], more=len(groups)>offset+200)
            return data
        if action in ('test_chat_poll', 'kb_reindex_status'):
            return self.jobs.poll(p['jobId'])
        if action == 'test_chat_start':
            return self.start_test(p)
        if action == 'test_image_upload':
            return self.upload(p)
        if action == 'kb_list':
            return self.kb.status()
        if action == 'kb_get':
            return store.rows('SELECT * FROM kb_docs WHERE id=?', (p['id'],))[0]
        if action == 'kb_save':
            doc_id = self.kb.save(p['title'], p['content'], p.get('id'))
            if configured(store.config['embeddings']):
                try:
                    return dict(id=doc_id, **self.jobs.start(self.kb.reindex, doc_id))
                except ValueError:
                    return dict(id=doc_id, deferred=True)
            return dict(id=doc_id)
        if action == 'kb_delete':
            self.kb.delete(p['id'])
            return {}
        if action == 'kb_reindex_start':
            return self.jobs.start(self.kb.reindex)
        if action == 'clear_memory':
            store.clear_memory(p.get('scope','all'), p.get('targetId'))
            return {}
        if action == 'logs':
            stats = {r['scene']:r['n'] for r in store.rows('SELECT scene,count(*) n FROM messages GROUP BY scene')}
            rows = store.rows("""SELECT * FROM decision_logs WHERE (?='' OR action=?)
                AND (?='' OR scene=?) ORDER BY id DESC LIMIT 26 OFFSET ?""",
                (p.get('action',''),)*2 + (p.get('scene',''),)*2 + (p.get('offset',0),))
            logs = []
            size = 0
            for row in rows[:25]:
                row['segments'] = json.loads(row.pop('segments_json') or '[]')
                size += len(json.dumps(row, ensure_ascii=False).encode())
                if logs and size > 230000:
                    break
                logs.append(row)
            return dict(stats=stats, logs=logs, more=len(rows) > len(logs))
        raise ValueError()


if __name__ == '__main__':
    plugin = DSBotPlugin()
    app = App(plugin)
    try:
        plugin.run()
    finally:
        app.engine.close()
        app.jobs.pool.shutdown(cancel_futures=True)
        app.store.db.close()
