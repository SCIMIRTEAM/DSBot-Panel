import { pathToFileURL } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import net from 'node:net'
import { duplexPair } from 'node:stream'
import { writeFileSync } from 'node:fs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { createPluginIpc } from '../server/plugin-ipc.js'

test('Python and JavaScript SDK syntax', t => {
  const cache = mkdtempSync('/tmp/dsbot-pyc-')
  t.after(() => rmSync(cache, { recursive: true }))
  execFileSync('python3', ['-m', 'py_compile', 'sdk/python/dsbot_plugin.py'],
    { stdio: 'inherit', env: { ...process.env, PYTHONPYCACHEPREFIX: cache } })
  execFileSync(process.execPath, ['--check', 'sdk/js/index.js'], { stdio: 'inherit' })
})

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for plugin')
}

test('JavaScript SDK events, RPC, config updates and reconnect', async t => {
  const id = 'sample-js'
  const config = {}
  const runDir = mkdtempSync('/tmp/dsbot-sdk-')
  const calls = []
  const ipc = createPluginIpc({ runDir, onCall(_, method, params) {
    calls.push({ method, params })
    if (method === 'get_config') return { config, accounts: ['100'] }
    return {}
  } })
  let server
  t.mock.method(net.Server.prototype, 'listen', function (path) {
    server = this
    writeFileSync(path, '')
    this.close = () => {}
    process.nextTick(() => this.emit('listening'))
  })
  t.mock.method(net, 'createConnection', () => {
    const [client, peer] = duplexPair()
    peer.on('close', () => client.destroy())
    client.on('close', () => peer.destroy())
    server.emit('connection', peer)
    process.nextTick(() => client.emit('connect'))
    return client
  })
  const env = { DSBOT_PLUGIN_ID: id, DSBOT_PLUGIN_SOCK: runDir + '/' + id + '.sock',
    DSBOT_PLUGIN_TOKEN: 'test-token', DSBOT_SDK_DIR: resolve('sdk/js') }
  const previous = { ...process.env }
  const listeners = process.listeners('SIGTERM')
  t.after(() => {
    for (const fn of process.listeners('SIGTERM')) if (!listeners.includes(fn)) fn()
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    ipc.closeAll()
    rmSync(runDir, { recursive: true })
  })
  Object.assign(process.env, env)
  await ipc.open(id, 'test-token')
  const entry = runDir + '/plugin.mjs'
  writeFileSync(entry, `
import { createPlugin } from '${pathToFileURL(resolve('sdk/js/index.js')).href}'
createPlugin({
  onStart: ctx => ctx.getConfig(),
  async onEvent(event, ctx) { await ctx.sendPrivateMessage(event.selfId, event.userId, event.text) }
})
`)
  await import(pathToFileURL(entry).href)
  await until(() => ipc.isConnected(id))
  assert.ok(ipc.sendEvent(id, { type: 'message.private', selfId: '100', userId: '300', text: 'hello' }))
  await until(() => calls.some(c => c.method === 'send_private_msg'))
  assert.deepEqual(calls.find(c => c.method === 'send_private_msg').params,
    { qq: '100', user_id: '300', message: 'hello' })
  await ipc.open(id, 'test-token')
  await until(() => calls.filter(c => c.method === 'get_config').length === 2)
})

test('Python SDK handles events and nested RPC over paired queues', t => {
  const dir = mkdtempSync('/tmp/dsbot-python-')
  t.after(() => rmSync(dir, { recursive: true }))
  execFileSync('python3', ['-B', '-c', `
import json, runpy, queue, threading

def session(name):
    inbound, outbound = queue.Queue(), queue.Queue()

    class Client:
        sendall = outbound.put

    def run():
        from dsbot_plugin import DSBotPlugin
        plugin = DSBotPlugin()
        @plugin.on("message.private")
        def handle(event):
            plugin.send_private_message(event["selfId"], event["userId"], event["text"])
        plugin._session(iter(inbound.get, None), Client())

    thread = threading.Thread(target=run, daemon=True)
    thread.start()

    def send(**msg):
        inbound.put(json.dumps(msg) + chr(10))

    def receive():
        return json.loads(outbound.get(timeout=3))

    def respond(method, result):
        msg = receive()
        assert msg["type"] == "call" and msg["method"] == method, msg
        send(type="reply", id=msg["id"], ok=True, result=result)
        return msg["params"]

    event = dict(type="message.private", selfId="100", userId="300", text="hello")
    send(type="event", event=event)
    assert respond("send_private_msg", {}) == dict(qq="100", user_id="300", message="hello")
    send(type="request", id="bad", method="page.query", params=dict(action="unknown"))
    assert receive()["ok"] is False
    inbound.put(None)
    thread.join(2)
    assert not thread.is_alive()

session("sample-python")
`], { stdio: 'inherit', timeout: 10000, env: { ...process.env,
    PYTHONPATH: resolve('sdk/python'), STATE_DIRECTORY: dir } })
})

