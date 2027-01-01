import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import { once } from 'node:events'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'

const dir = fs.mkdtempSync('/tmp/dsbot-v2-')
Object.assign(process.env, {
  DSBOT_DATA_DIR: dir,
  DSBOT_PLUGIN_RUN_DIR: dir + '/run',
  DSBOT_HELPER_BIN: resolve('tests/helper-mock'),
})

const manager = await import('../server/plugin-manager.js')
const { validateManifest, PERMISSIONS, EVENTS } = await import('../server/plugin-manifest.js')
const { RateLimiter } = await import('../server/plugin-ipc.js')
const { normalizeSegments, parseCqToSegments, onEvent, subscribe } = await import('../server/napuketto-api.js')
const { accounts } = await import('../server/store.js')

test('manifest limits, new permissions and events', () => {
  assert.ok(PERMISSIONS['media.read'])
  assert.ok(PERMISSIONS['friend.manage'])
  assert.ok(EVENTS.includes('request.friend'))
  assert.ok(EVENTS.includes('notice.friend_add'))

  const base = {
    id: 'rich-bot', name: '富媒体测试', author: 'test', version: '1.0.0',
    runtime: 'python', entry: 'main.py', types: ['bot'],
    events: ['message.group', 'message.private', 'request.friend', 'notice.friend_add'],
    permissions: ['message.send', 'media.read', 'friend.manage', 'network', 'storage'],
    limits: { memoryMB: 512, cpuQuota: 80, tasksMax: 64, rateLimit: { burst: 10, refillMs: 500 } },
    configSchema: { type: 'object', properties: {} },
  }
  const m = validateManifest(base)
  assert.deepEqual(m.limits, base.limits)

  for (const bad of [
    { memoryMB: 32 }, { memoryMB: 4096 }, { cpuQuota: 5 },
    { tasksMax: 8 }, { rateLimit: { burst: 0 } }, { rateLimit: { refillMs: 50 } },
  ]) {
    assert.throws(() => validateManifest({ ...base, limits: bad }), { status: 400 })
  }
})

test('validateMessagePayload accepts string and rich segments', () => {
  const { validateMessagePayload } = manager
  assert.equal(validateMessagePayload('hello'), 'hello')
  assert.throws(() => validateMessagePayload(''), { status: 400 })
  const segs = [
    { type: 'reply', data: { id: '9988' } },
    { type: 'at', data: { qq: '123456' } },
    { type: 'text', data: { text: ' 你好' } },
    { type: 'face', data: { id: '178' } },
    { type: 'image', data: { file: 'base64://iVBORw0KGgo=' } },
    { type: 'record', data: { file: 'base64://UklGRg==' } },
  ]
  const cleaned = validateMessagePayload(segs)
  assert.equal(cleaned.length, 6)
  assert.equal(cleaned[0].type, 'reply')
  assert.equal(cleaned[5].type, 'record')
  assert.throws(() => validateMessagePayload([{ type: 'unknown', data: {} }]), { status: 400 })
  assert.throws(() => validateMessagePayload([{ type: 'at', data: { qq: 'bad' } }]), { status: 400 })
  assert.throws(() => validateMessagePayload([{ type: 'image', data: { file: '' } }]), { status: 400 })
})

test('configurable per-key rate limiter', () => {
  let now = 0
  const rl = new RateLimiter({ now: () => now })
  assert.equal(rl.allow('p:1', { burst: 2, refillMs: 1000 }), true)
  assert.equal(rl.allow('p:1', { burst: 2, refillMs: 1000 }), true)
  assert.equal(rl.allow('p:1', { burst: 2, refillMs: 1000 }), false)
  // Another account has its own bucket
  assert.equal(rl.allow('p:2', { burst: 2, refillMs: 1000 }), true)
  now = 1000
  assert.equal(rl.allow('p:1', { burst: 2, refillMs: 1000 }), true)
})

test('structured segments, mface, reply resolution and friend request events', async t => {
  const segs = parseCqToSegments('[CQ:reply,id=101][CQ:at,qq=100]hi[CQ:mface,summary=哈哈,emoji_id=abc]')
  assert.deepEqual(segs.map(s => s.type), ['reply', 'at', 'text', 'mface'])
  assert.equal(segs[3].data.summary, '哈哈')

  const qq = '555001'
  accounts.push({ qq, config: { onebot11: { wsServers: [{ enabled: true, port: 1235 }], httpServers: [] } } })
  fs.writeFileSync(dir + '/' + qq + '.active', '')
  const origWs = globalThis.WebSocket
  const connected = Promise.withResolvers()
  globalThis.WebSocket = class {
    constructor() { connected.resolve(this) }
    close() {}
  }
  t.after(() => {
    globalThis.WebSocket = origWs
    const idx = accounts.findIndex(a => a.qq === qq)
    if (idx >= 0) accounts.splice(idx, 1)
    subscribe()
  })
  const events = []
  const off = onEvent((account, ev) => { if (account === qq) events.push(ev) })
  t.after(off)
  subscribe()
  const ws = await connected.promise
  const send = obj => ws.onmessage({ data: JSON.stringify({ self_id: Number(qq), ...obj }) })

  // 1. First message with record segment (cached for later reply)
  send({
    post_type: 'message', message_type: 'group', group_id: 700, user_id: 800, message_id: 9001,
    message: [{ type: 'record', data: { file: 'voice.amr' } }],
    raw_message: '[CQ:record,file=voice.amr]',
    sender: { nickname: 'Alice', card: 'AliceCard' },
  })
  // 2. Second message replying to 9001
  send({
    post_type: 'message', message_type: 'group', group_id: 700, user_id: 801, message_id: 9002,
    message: [{ type: 'reply', data: { id: '9001' } }, { type: 'text', data: { text: '/Copy VC' } }],
    raw_message: '[CQ:reply,id=9001]/Copy VC',
    sender: { nickname: 'Admin' },
  })
  // 3. Friend request
  send({
    post_type: 'request', request_type: 'friend', user_id: 900, flag: 'req_flag_123', comment: '加好友',
  })

  assert.equal(events.length, 3)
  assert.equal(events[0].segments[0].type, 'record')
  assert.equal(events[1].reply.id, '9001')
  assert.equal(events[1].reply.segments[0].type, 'record')
  assert.equal(events[1].reply.sender.card, 'AliceCard')
  assert.equal(events[2].type, 'request.friend')
  assert.equal(events[2].flag, 'req_flag_123')
})

test('new RPCs, graceful degradation, and Python SDK async handlers', { timeout: 8000 }, async t => {
  const calls = []
  const srv = http.createServer(async (req, res) => {
    let body = ''
    for await (const c of req) body += c
    const parsed = JSON.parse(body || '{}')
    calls.push({ url: req.url, body: parsed })
    res.writeHead(200, { 'Content-Type': 'application/json' })
    if (req.url === '/get_record') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { file: '/tmp/a.wav' } }))
    } else if (req.url === '/set_input_status') {
      res.end(JSON.stringify({ status: 'failed', retcode: 1404, data: null }))
    } else if (req.url === '/set_friend_add_request') {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: null }))
    } else {
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 42 } }))
    }
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  const port = srv.address().port
  t.after(() => srv.close())

  const qq = '555002'
  accounts.push({ qq, config: { onebot11: { token: 'tok', httpServers: [{ enabled: true, port }], wsServers: [] }, milky: {} } })
  t.after(() => {
    const idx = accounts.findIndex(a => a.qq === qq)
    if (idx >= 0) accounts.splice(idx, 1)
    manager.shutdownPlugins()
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const manifest = {
    id: 'async-py', name: 'AsyncPy', author: 'test', version: '1.0.0',
    runtime: 'python', entry: 'main.py', types: ['bot', 'panel'],
    events: ['message.group', 'request.friend'],
    permissions: ['message.send', 'media.read', 'friend.manage', 'panel.page'],
    limits: { rateLimit: { burst: 10, refillMs: 500 } },
    pages: [{ id: 'main', title: 'Main', entry: 'p.html' }],
    configSchema: { type: 'object', properties: {} },
  }
  await manager.registerInstalled(manifest, { accounts: [qq], enable: true })

  const envFile = fs.readFileSync(dir + '/plugin-tokens/async-py.env', 'utf8')
  const env = Object.fromEntries(envFile.trim().split('\n').map(l => l.split('=')))
  const pyCode = `
import asyncio
from dsbot_plugin import DSBotPlugin
p = DSBotPlugin(default_timeout=10)

@p.on_page_query
async def handle_query(action, params):
    await asyncio.sleep(0.01)
    rec = await p.aget_record("${qq}", "voice.amr", out_format="wav")
    inp = await p.aset_input_status("${qq}", "999", 1)
    fr = await p.aset_friend_add_request("${qq}", "flag1", True)
    sent = await p.asend_group_message("${qq}", "700", [
        {"type": "at", "data": {"qq": "999"}},
        {"type": "text", "data": {"text": " hello"}},
    ])
    return {"rec": rec, "inp": inp, "fr": fr, "sent": sent}

p.run()
`
  const child = spawn('python3', ['-c', pyCode], {
    env: { ...process.env, ...env, PYTHONPATH: resolve('sdk/python') },
  })
  t.after(() => child.kill('SIGTERM'))

  // Wait for IPC connect
  for (let i = 0; i < 50; i++) {
    if ((await manager.pluginStatus('async-py')).ipcConnected) break
    await new Promise(r => setTimeout(r, 50))
  }
  const out = await manager.queryPluginPage('async-py', 'test', {})
  assert.equal(out.rec.file, '/tmp/a.wav')
  assert.equal(out.inp.unsupported, true)
  assert.equal(out.fr.ok, true)
  assert.equal(out.sent.message_id, 42)
  assert.equal(calls.find(c => c.url === '/send_group_msg').body.message[0].type, 'at')
})
