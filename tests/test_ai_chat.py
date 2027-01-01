import json
from io import BytesIO
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
PLUGIN = ROOT / 'bundled-plugins/ai-chat'
sys.path[:0] = [str(PLUGIN), str(ROOT / 'sdk/python')]
from config_store import DEFAULTS, Store
from engine import segments, segment_delay, Message, clean, mentioned, truncate
from knowledge import Knowledge, chunks, tokens
from llm_client import decide, parse_ai_json
from main import App

SECRET = 'sk-my-secret-1234'
PROMPT = [dict(role='system', content='测试'), dict(role='user', content='你好')]


class Formats(unittest.TestCase):
    def test_parser(self):
        for text in (
            '{"should_reply":true,"reply":"好"}',
            '前言 {"should_reply":"true","reply":"好","reason":"} { \\""} 后记 {}',
            '```json\n{"should_reply":true,"reply":"好"}\n```',
            '{“should_reply”:“TRUE”,“reply”:“好”,}',
        ):
            with self.subTest(text=text):
                result = parse_ai_json(text)
                self.assertTrue(result['should_reply'])
                self.assertEqual(result['reply'], '好')
        self.assertFalse(parse_ai_json('{"should_reply":"false"}')['should_reply'])
        self.assertEqual(parse_ai_json('  直接说  ', True)['reply'], '直接说')
        for text in ('', 'bad', '{"should_reply":', '{"should_reply":1}', '["broken'):
            result = parse_ai_json(text, text != 'bad')
            self.assertEqual(result['reason'], 'JSON解析失败')
            self.assertFalse(result['should_reply'])

    def test_mentions_and_length(self):
        for text in ('[CQ:at,qq=123]', '[CQ:at,qq=123,name=x]', '@123你好', 'HeLLo 小Ai'):
            for field in ('text','rawMessage'):
                self.assertTrue(mentioned({'selfId':123, field:text}, ['', '小ai']))
        self.assertFalse(mentioned(dict(selfId=123, text='@1234 [CQ:at,qq=1234]'), ['']))
        self.assertEqual(clean('[CQ:at,qq=123,a=1][CQ:image,file=x]', 123), '@你[图片]')
        self.assertEqual(truncate('第一句。第二句。', 6), '第一句。')
        self.assertEqual(truncate('123456', 3), '123')

    def test_chunks(self):
        parts = list(chunks('# 标题\n' + '春风吹。'*300))
        self.assertGreater(len(parts), 2)
        for a,b in zip(parts, parts[1:]):
            self.assertTrue(350 <= len(a) <= 450)
            self.assertEqual(a[-55:], b[:55])
        self.assertEqual(list(tokens('中文 CHAT123')), ['中','文','中文','chat123'])

    def test_manifest_and_page(self):
        html = (PLUGIN/'pages/ai-chat.html').read_text()
        self.assertNotRegex(html, r'(?i)inset|:has|Object\.hasOwn|replaceAll|\s(?:style|on\w+)\s*=\s*["\x27]|fetch\(|https?://')
        subprocess.run(['node','--input-type=module','-e',"""
          import fs from 'node:fs'
          import {validateManifest} from './server/plugin-manifest.js'
          const dir='bundled-plugins/ai-chat/'
          const manifest=validateManifest(JSON.parse(fs.readFileSync(dir+'manifest.json')))
          if (manifest.id!=='ai-chat') throw Error()
          new Function(fs.readFileSync(dir+manifest.pages[0].entry,'utf8').split('<script>')[1].split('</script>')[0])
        """], cwd=ROOT, check=True)


def event(scene='group', user='7', text='你好', group='9'):
    return dict(type='message.'+scene, selfId='123', userId=user, groupId=group,
                sender=dict(nickname='小明'), text=text)


class Fixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.plugin = Mock(state_dir=tmp.name)
        self.plugin.call.return_value = dict(config=dict(groupEnabled=False, privateEnabled=True))
        self.app = App(self.plugin)
        self.store = self.app.store
        self.kb = self.app.kb
        self.query = self.app.query
        self.addCleanup(lambda: self.store.db.close())
        self.addCleanup(self.app.jobs.pool.shutdown)
        self.app.sync()
        # Existing pipeline tests exercise immediate processing; DebounceTests enables merging.
        self.store.save(dict(private=dict(debounceSec=0), group=dict(debounceSec=0)))

    def poll(self, action, job):
        deadline = time.monotonic()+4
        while time.monotonic() < deadline:
            data = self.query(action, job)
            if data['status'] != 'running':
                self.assertEqual(data['status'], 'done', data)
                return data['result']
            time.sleep(.01)
        self.fail('任务超时')

    def history(self, scene='group'):
        return self.store.history('123', scene, '9', '7', 9999, self.store.config[scene])


class Storage(Fixture):
    def test_memory(self):
        path = Path(self.plugin.state_dir)/'ai_chat.db'
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.store.db.execute('pragma journal_mode').fetchone()[0], 'wal')
        for i in range(40):
            self.store.remember('123','private','9','9','某人','user',str(i))
            self.store.remember('123','group','9','7' if i<10 or i==39 else '8','某人','user',str(i))
        self.store.remember('123','private','9','123','机器人','assistant','回复')
        self.store.remember('456','group','9','7','其他账号','user','其他')
        self.store.db.close()
        self.store = Store(self.plugin.state_dir)
        private = self.history('private')
        self.assertEqual(len(private), 30)
        self.assertEqual(private[0]['content'], '11')
        self.assertEqual(private[-1]['role'], 'assistant')
        group = self.history()
        self.assertEqual([int(r['content']) for r in group], list(range(6,40)))
        self.assertEqual(sum(bool(r.get('earlier')) for r in group), 4)
        self.store.clear_memory('private','7')
        self.assertEqual(len(self.history('private')),30)
        self.store.clear_memory('private','9')
        self.assertFalse(self.history('private'))
        self.assertTrue(self.history())
        self.store.clear_memory()
        self.assertFalse(self.history())

    def test_secrets_and_flags(self):
        data = dict(providers=[dict(id='p',apiKey=SECRET),dict(id='q',apiKey='tiny')],
                    judge=dict(apiKey=SECRET), embeddings=dict(apiKey=SECRET))
        saved = self.query('save_config', data)
        self.assertEqual(saved['providers'][0]['apiKeyMasked'],'sk-****1234')
        self.assertEqual(saved['providers'][1]['apiKeyMasked'],'****')
        self.assertNotIn(SECRET, json.dumps(saved))
        self.assertNotIn('"apiKey"', json.dumps(self.query('get_config', {})))
        saved['providers'].reverse()
        saved['providers'][1]['apiKey']=''
        saved['judge']['clearApiKey']=True
        saved['embeddings']['apiKey']='changed'
        self.query('save_config', saved)
        c = self.store.config
        self.assertEqual([p['apiKey'] for p in c['providers']],['tiny',SECRET])
        self.assertEqual(c['judge']['apiKey'],'')
        self.assertEqual(c['embeddings']['apiKey'],'changed')
        with self.assertRaises(ValueError):
            self.query('save_config', dict(providers=[dict(id='p',baseUrl='different')]))
        self.app.configure(dict(privateEnabled=False,groupEnabled=True))
        self.assertFalse(self.store.config['private']['enabled'])
        self.assertTrue(self.store.config['group']['enabled'])
        self.assertEqual(self.store.config['providers'][1]['apiKey'],SECRET)

    def test_log_limit_and_redaction(self):
        self.store.save(dict(judge=dict(apiKey=SECRET)))
        for i in range(510):
            self.store.log(self.store.config,'123','group','9','7','某人',SECRET,'error',str(i),SECRET,'a',12)
        rows = self.store.rows('SELECT * FROM decision_logs')
        self.assertEqual(len(rows),500)
        self.assertNotIn(SECRET,json.dumps(rows))
        self.assertEqual(self.query('logs',dict(action='error'))['logs'][0]['reason'],'509')
        self.assertFalse(self.query('logs',dict(scene='private'))['logs'])

    def test_bm25_and_vectors(self):
        self.kb.save('天气','今天深圳有雨')
        self.kb.save('动物','大熊猫喜欢竹子')
        model = self.store.config['embeddings']
        self.assertEqual(self.kb.search('熊猫',model)[0]['title'],'动物')
        self.assertFalse(self.kb.search('abc',model))
        self.store.save(dict(embeddings=dict(enabled=True,baseUrl='mock',model='e',topK=1)))
        model = self.store.config['embeddings']
        with patch('llm_client.embed',side_effect=[[3,0],[0,1],[2,0],ValueError()]):
            self.kb.reindex()
            self.assertEqual(self.kb.search('熊猫',model)[0]['title'],'天气')
            self.assertEqual(self.kb.search('熊猫',model)[0]['title'],'动物')
        self.store.save(dict(embeddings=dict(model='changed')))
        self.assertEqual(self.kb.status()['docs'][0]['ready'],0)

    def test_groups(self):
        self.plugin.get_accounts.return_value = [dict(qq='123')]
        self.plugin.get_group_list.side_effect = TimeoutError()
        self.assertEqual(self.poll('get_groups_poll',self.query('get_groups',{})),[])
        self.plugin.get_group_list.assert_called_once_with('123',timeout=2.5)
        self.plugin.get_group_list.side_effect = None
        self.plugin.get_group_list.return_value = [dict(group_id=i,group_name='群') for i in range(201)]
        job = self.query('get_groups',{})
        self.assertEqual(len(self.poll('get_groups_poll',job)),200)
        self.assertEqual(self.poll('get_groups_poll',dict(job,offset=200))[0]['id'],'200')

    def test_numeric_round_trip(self):
        for n in [0,0.25,1,0.8]:
            c = self.query('save_config',dict(temperature=n,group=dict(sampleProbability=n)))
            self.assertEqual(c['temperature'],n)
            self.assertEqual(c['group']['sampleProbability'],n)
        for n in [-1,1.1,float('nan'),True]:
            with self.assertRaises(ValueError):
                self.query('save_config',dict(group=dict(sampleProbability=n)))
        self.assertEqual(self.store.config['group']['sampleProbability'],0.8)

    def test_reindex_during_edit(self):
        self.store.save(dict(embeddings=dict(enabled=True,baseUrl='mock',model='e')))
        doc = self.kb.save('第一版','原文')
        entered = threading.Event()
        release = threading.Event()

        def slow(*args):
            entered.set()
            release.wait(3)
            return [1,0]

        with patch('llm_client.embed',side_effect=slow):
            try:
                start = time.monotonic()
                job = self.query('kb_reindex_start',{})
                self.assertTrue(entered.wait(1))
                self.assertEqual(self.query('kb_reindex_status',job)['status'],'running')
                self.kb.save('第二版','新内容',doc)
                self.assertLess(time.monotonic()-start,1)
            finally:
                release.set()
            self.assertEqual(self.poll('kb_reindex_status',job)['indexed'],0)
        self.assertEqual(self.query('kb_get',dict(id=doc))['content'],'新内容')
        self.assertEqual(self.kb.status()['docs'][0]['ready'],0)

    def test_bounded_jobs(self):
        gate = threading.Event()
        try:
            futures = [self.app.jobs.submit(gate.wait,3) for i in range(32)]
            self.assertLessEqual(sum(f.running() for f in futures),4)
            self.assertIsNone(self.app.jobs.submit(gate.wait))
            with self.assertRaises(ValueError):
                self.query('get_groups',{})
        finally:
            gate.set()
        for f in futures:
            self.assertTrue(f.result(1))



class Rules(Fixture):
    def test_modes(self):
        def blocked(e):
            m = Message.read(e,self.store.config)
            return m.blocked(m.options(self.store.config))
        self.assertTrue(blocked(event()))
        self.assertFalse(blocked(event('private')))
        self.assertTrue(blocked(event('private',123)))
        self.store.save(dict(private=dict(enabled=False),group=dict(enabled=True,defaultTriggerMode='all')))
        self.assertTrue(blocked(event('private')))
        self.assertFalse(blocked(event()))
        for scene,key in [('group',9),('private',7)]:
            for allow,deny,expected in [([1],[],True),([key],[key],True),([key],[],False)]:
                self.store.save({scene:dict(enabled=True,allowList=allow,denyList=deny)})
                self.assertEqual(bool(blocked(event(scene))),expected)
        self.store.save(dict(botNames=['小白'],group=dict(defaultTriggerMode='mention_only')))
        self.assertTrue(blocked(event()))
        self.assertFalse(blocked(event(text='小白')))
        self.store.save(dict(group=dict(defaultTriggerMode='mention_or_prob',sampleProbability=0)))
        self.assertTrue(blocked(event()))
        self.assertFalse(blocked(event(text='@123')))
        self.store.save(dict(group=dict(sampleProbability=1)))
        self.assertFalse(blocked(event()))
        self.store.save(dict(group=dict(perGroupOverrides={'9':dict(triggerMode='mention_only',cooldownSec=2)})))
        self.assertTrue(blocked(event()))
        self.assertEqual(Message.read(event(),self.store.config).options(self.store.config)['cooldownSec'],2)
        self.store.save(dict(group=dict(perGroupOverrides={'9':dict(enabled=False)})))
        self.assertTrue(blocked(event(text='@123')))

    def test_limits(self):
        m = Message.read(event(),DEFAULTS)
        limits = self.app.engine.limits
        opts = dict(cooldownSec=5,maxPerMinute=1)
        with patch('engine.time.monotonic',return_value=10) as clock:
            self.assertFalse(limits.check(m,opts,True))
            self.assertTrue(limits.check(m,opts,True))
            limits.finish(m,True)
            self.assertEqual(limits.check(m,opts),'冷却中')
            for _ in range(4):
                self.assertFalse(limits.spam(m,DEFAULTS))
            self.assertTrue(limits.spam(m,DEFAULTS))
            clock.return_value=16
            self.assertEqual(limits.check(m,opts),'每分钟上限')
            clock.return_value=71
            self.assertFalse(limits.check(m,opts))
            self.assertFalse(limits.spam(m,DEFAULTS))

    def test_delivery_and_429(self):
        self.store.save(dict(delayMinSec=0,delayMaxSec=0,maxReplyLength=4))
        self.plugin.send_private_message.side_effect = [RuntimeError('429 '+SECRET), None]
        with patch('llm_client.decide',return_value=dict(should_reply=True,reply='好。再试一次',reason='ok',provider='a')):
            for user in ('123','7','7','7'):
                self.app.engine.receive(event('private',user),lambda fn,*a:(fn(*a),True)[1])
        self.assertEqual(self.plugin.send_private_message.call_count,2)
        self.plugin.send_private_message.assert_called_with('123','7','好。')
        self.assertNotIn(SECRET,str(self.plugin.log.call_args))
        self.assertEqual([r['action'] for r in self.store.rows('SELECT action FROM decision_logs')],
                         ['error','replied','skipped'])
        self.assertEqual(len(self.store.rows("SELECT * FROM messages WHERE role='assistant'")),1)


class OpenAI(Fixture):
    @classmethod
    def setUpClass(cls):
        class Handler(BaseHTTPRequestHandler):
            def log_message(self,*args):
                pass

            def do_POST(self):
                data = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                model = data['model']
                cls.calls.append((self.path,model,data,self.headers.get('Authorization')))
                if model == 'broken':
                    self.send_error(500)
                    return
                if model == 'slow':
                    cls.gate.wait(4)
                if self.path == '/v1/embeddings':
                    vec = [0,1] if '香蕉' in data['input'] else [1,0]
                    result = dict(data=[dict(embedding=vec)])
                elif self.path == '/v1/chat/completions':
                    cls.systems.append(data['messages'][0])
                    text = {'yes':'{"should_reply":true,"reason":"相关"}',
                            'no':'{"should_reply":false,"reason":"无关"}',
                            'plain':'已回答', 'echo':SECRET,
                            'invalid':'{"should_reply":'}.get(model,'{"should_reply":true,"reply":"回答","reason":"测试"}')
                    result = dict(choices=[dict(message=dict(content=text))])
                    if model.startswith('injected'):
                        result['usage'] = dict(prompt_tokens=4800)
                    elif model.startswith('counted'):
                        result['usage'] = dict(prompt_tokens=1200)
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(result).encode())

        cls.calls = []
        cls.systems = []
        cls.gate = threading.Event()
        try:
            server = ThreadingHTTPServer(('127.0.0.1',0),Handler)
        except PermissionError:
            # When TCP is prohibited, HTTPConnection still serializes requests
            # and parses responses. Run the same handler over in-memory streams.
            cls.url = 'http://127.0.0.1:9801/v1/'

            class MemoryHTTP:
                def __init__(self):
                    self.request = BytesIO()
                    self.response = BytesIO()

                def sendall(self, data):
                    self.request.write(data)

                def makefile(self, mode):
                    peer = Mock()
                    peer.makefile.return_value = BytesIO(self.request.getvalue())
                    peer.sendall.side_effect = self.response.write
                    Handler(peer, ('127.0.0.1',9801), None)
                    return BytesIO(self.response.getvalue())

                def close(self):
                    pass

            def connect(connection):
                if (connection.host,connection.port) != ('127.0.0.1',9801):
                    raise AssertionError('Unexpected endpoint')
                connection.sock = MemoryHTTP()

            transport = patch.object(HTTPConnection,'connect',connect)
            transport.start()
            cls.addClassCleanup(transport.stop)
        else:
            cls.url = 'http://127.0.0.1:%s/v1/' % server.server_port
            thread = threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            cls.addClassCleanup(server.server_close)
            cls.addClassCleanup(server.shutdown)

    def setUp(self):
        super().setUp()
        self.calls.clear()
        self.gate.clear()

    def model(self,name):
        return dict(enabled=True,baseUrl=self.url,model=name,apiKey=SECRET,timeoutSec=3)

    def providers(self,*names):
        self.store.save(dict(providers=[dict(self.model(n),id=n,name=n) for n in names]))

    def test_fallback(self):
        self.providers('broken','invalid','backup')
        result = decide(self.store.config,PROMPT,False)
        self.assertEqual(result['provider'],'backup')
        self.assertEqual([r[1] for r in self.calls],['broken','invalid','backup'])
        self.assertEqual(self.calls[-1][3],'Bearer '+SECRET)

    def test_judge_and_joint(self):
        self.providers('plain')
        self.store.save(dict(judge=self.model('no')))
        self.assertFalse(decide(self.store.config,PROMPT,False)['should_reply'])
        self.assertEqual(len(self.calls),1)
        self.store.save(dict(judge=self.model('yes')))
        self.assertEqual(decide(self.store.config,PROMPT,False)['reply'],'已回答')
        self.assertEqual([r[1] for r in self.calls],['no','yes','plain'])
        self.store.save(dict(judge=dict(enabled=False)))
        self.providers('joint')
        self.store.save(dict(providers=[dict(id='joint',baseUrl=self.url+'chat/completions',apiKey=SECRET)]))
        self.assertEqual(decide(self.store.config,PROMPT,False)['reply'],'回答')
        self.assertEqual(len(self.calls),4)

    def test_nonblocking_receive(self):
        self.providers('slow')
        self.store.save(dict(group=dict(enabled=True),delayMinSec=0,delayMaxSec=0))
        try:
            start = time.monotonic()
            self.app.receive(event(text='[CQ:at,qq=123] 你好'))
            self.assertEqual(self.history()[-1]['content'],'@你 你好')
            self.plugin.send_group_message.assert_not_called()
            self.assertLess(time.monotonic()-start,1)
        finally:
            self.gate.set()
        self.app.jobs.pool.shutdown()
        self.plugin.send_group_message.assert_called_once_with('123','9','回答')
        self.assertEqual(self.history()[-1]['role'],'assistant')
        self.assertEqual(self.query('logs',{})['logs'][0]['provider'],'slow')

    def test_async_pipeline(self):
        self.providers('slow')
        self.store.save(dict(embeddings=dict(self.model('vec'),topK=1,baseUrl=self.url+'embeddings')))
        for title in ['香蕉','苹果']:
            job = self.query('kb_save',dict(title=title,content=title+'说明'))
            self.poll('kb_reindex_status',job)
        job = self.query('kb_reindex_start',{})
        self.assertEqual(self.poll('kb_reindex_status',job)['indexed'],2)
        try:
            start = time.monotonic()
            job = self.query('test_chat_start',dict(scene='group',message='秋天'))
            self.assertEqual(self.query('test_chat_poll',job)['status'],'running')
            self.assertLess(time.monotonic()-start,1)
        finally:
            self.gate.set()
        result = self.poll('test_chat_poll',job)
        self.assertEqual(result['hits'][0]['title'],'苹果')
        self.assertEqual(result['reply'],'回答')
        self.assertIn('参考知识库',self.calls[-1][2]['messages'][0]['content'])
        self.plugin.send_group_message.assert_not_called()
        self.assertFalse(self.store.rows('SELECT * FROM messages'))
        self.providers('echo')
        job = self.query('test_chat_start',dict(scene='private',message='测试'))
        self.assertNotIn(SECRET,json.dumps(self.poll('test_chat_poll',job)))
        self.query('kb_delete',dict(id=1))
        self.assertEqual(len(self.query('kb_list',{})['docs']),1)


class SplitTests(Fixture):
    def test_contracts(self):
        model = dict(enabled=True, baseUrl='mock', model='main', name='测试')
        for body in ('"messages":[" 好 "," ","再见"]', '"reply":"好"'):
            expected = ['好','再见'] if 'messages' in body else ['好']
            for direct, judge in ((False, False), (False, True), (True, False)):
                answers = ['{"should_reply":true,"reason":"相关"}'] if judge else []
                answers.append('{' + ('' if direct or judge else '"should_reply":true,') + body + '}')
                config = dict(DEFAULTS, providers=[model], judge=dict(model, enabled=judge))
                with patch('llm_client.chat', side_effect=answers) as chat:
                    result = decide(config, PROMPT, direct, DEFAULTS['group'])
                    self.assertEqual(result['messages'], expected)
                    self.assertIn('最多 3 条', chat.call_args.args[2])
                    if judge:
                        self.assertNotIn('messages', chat.call_args_list[0].args[2])
        for bad in ('{"messages":["坏"', '前言 “messages”：', '{"messages":[1]}', '{"messages":"坏"}'):
            self.assertFalse(parse_ai_json(bad, True)['should_reply'])

    def test_normalization_and_delay(self):
        opts = dict(DEFAULTS['private'], maxSegments=2)
        self.assertEqual(segments([' ', ' abcde ', 'b','c','d'], opts, 4), ['abcd','b\nc'])
        opts.update(splitEnabled=False)
        self.assertEqual(segments(['a','','b'],opts,10), ['a\nb'])
        self.assertEqual(segments(['🌞'*3000],opts,4000), ['🌞'*2000])
        with patch('engine.random.uniform', return_value=100):
            self.assertEqual(segment_delay('字',opts),0.8)
            self.assertEqual(segment_delay('字'*20,opts),1.3)
            self.assertEqual(segment_delay('字'*100,opts),4)
        for patch_data in [dict(maxSegments=0),dict(maxSegments=11),dict(segmentDelayMinSec=5)]:
            with self.assertRaises(ValueError):
                self.store.save(dict(group=patch_data))

    def deliver(self, parts):
        result = dict(should_reply=True, reason='测试', messages=parts)
        with patch('llm_client.decide',return_value=result), patch('engine.time.sleep') as sleep:
            self.app.engine.receive(event('private'),lambda fn,*args: (fn(*args),True)[1])
        self.assertFalse(self.app.engine.limits.pending)
        self.assertFalse(self.app.engine.limits.inflight)
        return self.query('logs',{})['logs'][0], sleep

    def test_minute_and_memory(self):
        self.store.save(dict(private=dict(maxPerMinute=2,typingJitterMs=0)))
        parts = ['甲'*200,'乙'*20,'丙']
        log, sleep = self.deliver(parts)
        self.assertEqual(sleep.call_count,2)
        self.assertEqual(sleep.call_args_list[1].args,(1.2,))
        self.assertEqual(log['reason'],'每分钟上限')
        self.assertEqual([s['sent'] for s in log['segments']],[True,True,False])
        self.assertEqual(log['segments'][0]['text'],parts[0])
        self.assertEqual(self.plugin.send_private_message.call_count,2)
        self.assertEqual(self.store.rows("SELECT content FROM messages WHERE role='assistant'"),
                         [dict(content='\n'.join(parts[:2]))])

    def test_large_logs(self):
        parts = [dict(text='好'*4000, sent=True)]*8
        for i in range(4):
            self.store.log(self.store.config,'1','private','2','2','用户','历史','replied',str(i),'回复','模型',1,parts)
        first = self.query('logs',{})
        self.assertTrue(first['more'])
        second = self.query('logs',dict(offset=len(first['logs'])))
        self.assertFalse(second['more'])
        rows = first['logs'] + second['logs']
        self.assertEqual([r['reason'] for r in rows],['3','2','1','0'])
        self.assertTrue(all(r['segments']==parts for r in rows))

    def test_partial_failure(self):
        self.plugin.send_private_message.side_effect = [None,RuntimeError('429 '+SECRET)]
        log, _ = self.deliver(['甲','乙','丙'])
        self.assertIn('429',log['reason'])
        self.assertNotIn(SECRET,str(log))
        self.assertEqual(self.plugin.send_private_message.call_count,2)
        self.assertEqual([s['sent'] for s in log['segments']],[True,False,False])
        self.assertEqual(self.store.rows("SELECT content FROM messages WHERE role='assistant'"),[dict(content='甲')])

    def test_reload_during_delivery(self):
        def disable(*args):
            self.assertTrue(self.app.engine.limits.pending)
            self.store.save(dict(private=dict(splitEnabled=False)))
        self.plugin.send_private_message.side_effect = disable
        log, _ = self.deliver(['甲','乙'])
        self.plugin.send_private_message.assert_called_once_with('123','7','甲')
        self.assertFalse(log['segments'][1]['sent'])

    def test_concurrent_reservation(self):
        limits = self.app.engine.limits
        opts = dict(DEFAULTS['private'],maxPerMinute=2)
        a,b = [Message.read(event('private',user),DEFAULTS) for user in ('7','8')]
        self.assertFalse(limits.check(a,opts,True))
        self.assertFalse(limits.check(b,opts,True))
        limits.finish(a,True,release=False)
        self.assertEqual(limits.check(a,opts,True,continuing=True),'每分钟上限')

    def test_migration(self):
        self.store.save(dict(private=dict(enabled=False),judge=dict(apiKey=SECRET)))
        saved = json.loads(self.store.rows('SELECT value FROM settings')[0]['value'])
        for scene in ('private','group'):
            for key in ('splitEnabled','maxSegments','typingMsPerChar','typingJitterMs','segmentDelayMinSec','segmentDelayMaxSec'):
                del saved[scene][key]
        self.store.remember('1','private','2','2','用户','user','历史')
        self.kb.save('文档','知识')
        self.store.log(self.store.config,'1','private','2','2','用户','历史','replied','原因','回复','模型',1)
        with self.store.db:
            self.store.db.execute('ALTER TABLE decision_logs DROP COLUMN segments_json')
            self.store.db.execute('UPDATE settings SET value=?',(json.dumps(saved),))
        self.store.db.close()
        self.store = self.app.store = Store(self.plugin.state_dir)
        self.assertEqual(self.store.config['judge']['apiKey'],SECRET)
        self.assertFalse(self.store.config['private']['enabled'])
        self.assertEqual(self.store.config['private']['maxSegments'],4)
        self.assertEqual(self.store.config['group']['maxSegments'],3)
        self.assertEqual(self.store.rows('SELECT content FROM messages')[0]['content'],'历史')
        self.assertEqual(self.store.rows('SELECT content FROM kb_docs')[0]['content'],'知识')
        log = self.query('logs',{})['logs'][0]
        self.assertEqual(log['segments'],[])
        self.assertEqual(log['reply_preview'],'回复')


class DebounceTests(Fixture):
    def setUp(self):
        super().setUp()
        self.store.save(dict(delayMinSec=0, delayMaxSec=0, spamMaxMsgs=50,
                             private=dict(debounceSec=0.15, debounceMaxSec=1),
                             group=dict(enabled=True, defaultTriggerMode='mention_only',
                                        debounceSec=0.15, debounceMaxSec=1)))
        self.engine = self.app.engine
        self.addCleanup(self.engine.close)
        self.calls = []
        self.lock = threading.Lock()

    def submit(self, fn, *args):
        threading.Thread(target=fn, args=args, daemon=True).start()
        return True

    def send(self, text, scene='private', user='7', group='9'):
        self.engine.receive(event(scene, user, text, group), self.submit)

    def wait(self, condition, timeout=4):
        end = time.monotonic() + timeout
        while time.monotonic() < end:
            if condition():
                return
            time.sleep(.01)
        self.fail('等待超时')

    def idle(self):
        with self.engine.dlock:
            return not self.engine.convs

    def decision(self, config, messages, must_reply, opts):
        with self.lock:
            self.calls.append((messages, must_reply))
        return dict(should_reply=True, reason='测试', messages=['回复：' + messages[-1]['content'].split('\n')[0]])

    def test_defaults_and_validation(self):
        self.assertEqual((DEFAULTS['private']['debounceSec'], DEFAULTS['group']['debounceSec']), (6, 8))
        self.assertEqual(DEFAULTS['private']['debounceMaxSec'], 20)
        self.assertEqual(DEFAULTS['group']['debounceMaxSec'], 20)
        for bad in (-1, 2):
            with self.assertRaises(ValueError):
                self.store.save(dict(private=dict(debounceSec=bad)))
        self.store.save(dict(private=dict(debounceSec=0)))
        self.assertEqual(self.store.config['private']['debounceSec'], 0)

    def test_merge_private_and_separate_users(self):
        with patch('llm_client.decide', side_effect=self.decision):
            self.send('没用完的余额可以退款吗')
            time.sleep(.06)
            self.send('还是说要什么证明')
            self.send('另一个人', user='8')
            self.wait(lambda: self.plugin.send_private_message.call_count == 2 and self.idle())
            time.sleep(.2)
        self.assertEqual(len(self.calls), 2)
        merged = [m for m, _ in self.calls if '没用完的余额' in m[-1]['content']][0]
        self.assertIn('还是说要什么证明', merged[-1]['content'])
        self.assertEqual(sum(m['content'].count('没用完的余额') for m in merged[1:]), 1)
        self.assertEqual(self.plugin.send_private_message.call_count, 2)

    def test_quiet_window_resets_and_max_wait(self):
        self.store.save(dict(private=dict(debounceSec=0.2, debounceMaxSec=0.35)))
        with patch('llm_client.decide', side_effect=self.decision):
            start = time.monotonic()
            self.send('一')
            time.sleep(.12)
            self.send('二')
            time.sleep(.12)
            self.assertEqual(self.calls, [])
            self.send('三')
            self.wait(lambda: len(self.calls) == 1)
            self.assertLess(time.monotonic() - start, .8)
            self.assertIn('三', self.calls[0][0][-1]['content'])
            self.wait(self.idle)

    def test_group_separate_senders_and_groups(self):
        with patch('llm_client.decide', side_effect=self.decision):
            self.send('@123 香港多少钱', 'group', '7', '9')
            self.send('要实名吗', 'group', '7', '9')
            self.send('@123 挂机宝', 'group', '8', '9')
            self.send('@123 另一个群', 'group', '7', '10')
            self.send('普通闲聊', 'group', '11', '9')
            self.wait(lambda: len(self.calls) == 3)
            time.sleep(.25)
        self.assertEqual(len(self.calls), 3)
        self.assertTrue(any('香港多少钱' in m[-1]['content'] and '要实名吗' in m[-1]['content'] and must
                            for m, must in self.calls))
        self.assertFalse(any('普通闲聊' in m[-1]['content'] for m, _ in self.calls))

    def test_cancel_inflight_generation(self):
        entered, release = threading.Event(), threading.Event()

        def decide(config, messages, must_reply, opts):
            result = self.decision(config, messages, must_reply, opts)
            if len(self.calls) == 1:
                entered.set()
                release.wait(3)
                return dict(should_reply=True, reason='旧', messages=['过期回复'])
            return result

        with patch('llm_client.decide', side_effect=decide):
            self.send('第一条')
            self.assertTrue(entered.wait(3))
            self.send('第二条')
            self.wait(lambda: self.plugin.send_private_message.call_count == 1)
            release.set()
            self.wait(self.idle)
            time.sleep(.2)
        self.assertEqual(len(self.calls), 2)
        self.plugin.send_private_message.assert_called_once()
        text = self.plugin.send_private_message.call_args.args[2]
        self.assertNotEqual(text, '过期回复')
        self.assertIn('第一条\n第二条', self.calls[1][0][-1]['content'])

    def test_cancel_unsent_segments(self):
        first_sent = threading.Event()
        self.store.save(dict(private=dict(segmentDelayMinSec=2, segmentDelayMaxSec=2, cooldownSec=5)))

        def decide(config, messages, must_reply, opts):
            self.decision(config, messages, must_reply, opts)
            if len(self.calls) == 1:
                return dict(should_reply=True, reason='旧', messages=['已发第一段', '不应发送', '也不应发送'])
            return dict(should_reply=True, reason='新', messages=['新的回复'])

        self.plugin.send_private_message.side_effect = lambda *a: first_sent.set()
        self.store.save(dict(private=dict(cooldownSec=0)))
        with patch('llm_client.decide', side_effect=decide):
            self.send('第一条')
            self.assertTrue(first_sent.wait(3))
            self.store.save(dict(private=dict(cooldownSec=5)))
            self.send('补充')
            self.wait(lambda: self.plugin.send_private_message.call_count == 2)
            self.wait(self.idle)
            time.sleep(.2)
        sent = [c.args[2] for c in self.plugin.send_private_message.call_args_list]
        self.assertEqual(sent, ['已发第一段', '新的回复'])
        context = str(self.calls[1][0])
        self.assertIn('已发第一段', context)
        self.assertIn('补充', self.calls[1][0][-1]['content'])

    def test_disabled_and_online_test_unchanged(self):
        self.store.save(dict(private=dict(debounceSec=0)))
        with patch('llm_client.decide', side_effect=self.decision):
            self.engine.receive(event('private'), lambda fn,*a:(fn(*a),True)[1])
            self.plugin.send_private_message.assert_called_once()
            self.store.save(dict(private=dict(debounceSec=1)))
            start = time.monotonic()
            self.app.test(dict(scene='private', message='测试'), self.store.config)
            self.assertLess(time.monotonic()-start, .5)

    def test_group_disabled_while_waiting(self):
        with patch('llm_client.decide', side_effect=self.decision):
            self.send('@123 你好', 'group')
            self.store.save(dict(group=dict(enabled=False)))
            self.wait(self.idle)
            time.sleep(.05)
        self.assertEqual(self.calls, [])
        self.plugin.send_group_message.assert_not_called()


if __name__ == '__main__':

    unittest.main()


class PromptTokenFallback(OpenAI):
    def setUp(self):
        super().setUp()
        self.systems.clear()

    def test_default_threshold(self):
        self.assertEqual(self.store.config['fallbackPromptTokens'], 3000)

    def test_injected_main_falls_back(self):
        self.providers('injected', 'backup')
        result = decide(self.store.config, PROMPT, True)
        self.assertEqual(result['provider'], 'backup')
        self.assertTrue(result['fallback'])
        self.assertEqual([r[1] for r in self.calls], ['injected', 'backup'])

    def test_normal_usage_keeps_main(self):
        self.providers('counted', 'backup')
        result = decide(self.store.config, PROMPT, True)
        self.assertEqual(result['provider'], 'counted')
        self.assertEqual(result['promptTokens'], 1200)
        self.assertFalse(result['fallback'])
        self.assertEqual(len(self.calls), 1)

    def test_missing_usage_keeps_main(self):
        self.providers('plain', 'backup')
        result = decide(self.store.config, PROMPT, True)
        self.assertEqual(result['provider'], 'plain')
        self.assertIsNone(result['promptTokens'])

    def test_threshold_configurable_and_disabled(self):
        self.providers('counted', 'backup')
        self.store.save(dict(fallbackPromptTokens=1000))
        self.assertEqual(decide(self.store.config, PROMPT, True)['provider'], 'backup')
        self.store.save(dict(fallbackPromptTokens=0))
        self.providers('injected', 'backup')
        self.assertEqual(decide(self.store.config, PROMPT, True)['provider'], 'injected')
        for bad in (-1, 1.5, '3000', True):
            with self.assertRaises(ValueError):
                self.store.save(dict(fallbackPromptTokens=bad))

    def test_last_provider_is_kept(self):
        self.providers('injected')
        result = decide(self.store.config, PROMPT, True)
        self.assertEqual(result['provider'], 'injected')
        self.assertEqual(result['promptTokens'], 4800)

    def test_alt_domain_then_backup(self):
        self.providers('injected', 'injected-alt', 'backup')
        self.assertEqual(decide(self.store.config, PROMPT, True)['provider'], 'backup')
        self.assertEqual([r[1] for r in self.calls], ['injected', 'injected-alt', 'backup'])

    def test_system_prompt_sent_every_request(self):
        self.providers('injected', 'plain')
        config = dict(self.store.config, systemPrompt='人设：示例商店客服小助手')
        for _ in range(2):
            decide(config, [dict(role='system', content=config['systemPrompt']), PROMPT[1]], True)
        self.assertEqual(len(self.systems), 4)
        for m in self.systems:
            self.assertEqual(m['role'], 'system')
            self.assertTrue(m['content'].startswith('人设：示例商店客服小助手'))

    def test_old_config_gets_default(self):
        import json as _json
        with self.store.lock, self.store.db:
            saved = _json.loads(self.store.db.execute('SELECT value FROM settings WHERE id=1').fetchone()[0])
            saved.pop('fallbackPromptTokens', None)
            self.store.db.execute('UPDATE settings SET value=? WHERE id=1', (_json.dumps(saved),))
        store = Store(self.plugin.state_dir)
        try:
            self.assertEqual(store.config['fallbackPromptTokens'], 3000)
        finally:
            store.db.close()
