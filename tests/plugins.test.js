import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import { duplexPair } from 'node:stream'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'

const dir = fs.mkdtempSync('/tmp/dsbot-test-')
Object.assign(process.env, {
  DSBOT_DATA_DIR: dir,
  DSBOT_PLUGIN_RUN_DIR: dir + '/run',
  DSBOT_HELPER_BIN: resolve('tests/helper-mock'),
})
const manager = await import('../server/plugin-manager.js')
const { validateManifest, validateConfig } = await import('../server/plugin-manifest.js')
const { RateLimiter } = await import('../server/plugin-ipc.js')
const manifest = {
  id: 'sample', name: '示例', author: 'test', version: '1.0.0',
  runtime: 'javascript', entry: 'src/main.js', types: ['panel'],
  events: ['message.group'], permissions: ['panel.page'],
  configSchema: { type: 'object', properties: {
    rows: { type: 'array', default: [], items: { type: 'object', properties: {
      count: { type: 'integer', minimum: 1 },
    } } },
  } },
}

test('manifest, row validation and rate limits', () => {
  assert.equal(validateManifest(manifest).runtime, 'js')
  for (const patch of [{ entry: '../main' }, { permissions: ['constructor'] },
    { minPanelVersion: '99.1.1' }, { types: ['bot','bot'] }])
    assert.throws(() => validateManifest({ ...manifest, ...patch }), { status: 400 })
  assert.throws(() => validateConfig(manifest.configSchema, { rows: [{ count: 0 }] }), { status: 400 })
  assert.deepEqual(validateConfig(manifest.configSchema, { rows: [{ count: 2, extra: true }] }),
    { rows: [{ count: 2 }] })
  let time = 0
  const limiter = new RateLimiter({ now: () => time })
  assert.deepEqual(['a','a','a','a','b'].map(id => limiter.allow(id)), [true,true,true,false,true])
  time = 2000
  assert.ok(limiter.allow('a'))
})

test('OneBot messages retain history and notices respect unsubscribe', async t => {
  const { accounts, history } = await import('../server/store.js')
  const { onEvent, subscribe } = await import('../server/napuketto-api.js')
  const qq = '12345'
  accounts.push({ qq, config: { onebot11: { wsServers: [{ enabled: true, port: 1234 }] } } })
  fs.writeFileSync(dir + '/' + qq + '.active', '')
  const original = globalThis.WebSocket
  const connected = Promise.withResolvers()
  globalThis.WebSocket = class {
    constructor() { connected.resolve(this) }
    close() {}
  }
  t.after(() => {
    globalThis.WebSocket = original
    accounts.pop()
    subscribe()
  })
  const events = []
  const off = onEvent((account, event) => events.push([account, event]))
  subscribe()
  const ws = await connected.promise
  const emit = data => ws.onmessage({ data: JSON.stringify({ self_id: 12345, user_id: 67890, ...data }) })
  emit({ post_type: 'message', message_type: 'private', raw_message: 'hello' })
  emit({ post_type: 'notice', notice_type: 'notify', sub_type: 'poke', target_id: 12345 })
  off()
  emit({ post_type: 'notice', notice_type: 'group_increase' })
  assert.equal(history(qq)[0].text, 'hello')
  assert.deepEqual(events.map(([, e]) => e.type), ['message.private', 'notice.poke'])
  assert.equal(events[1][1].targetId, qq)
})

test('plugin lifecycle, authenticated RPC and scoped panel events', { timeout: 5000 }, async t => {
  t.after(() => {
    manager.shutdownPlugins()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const id = manifest.id
  await manager.registerInstalled(manifest, { accounts: ['12345'] })
  try {
    await manager.setPluginEnabled(id, true)
  } catch (e) {
    if (e.code !== 'EPERM' || e.syscall !== 'listen') throw e
    t.diagnostic('Unix socket bind denied, using paired streams')
    let server
    t.mock.method(net.Server.prototype, 'listen', function (path) {
      server = this
      fs.writeFileSync(path, '')
      this.close = () => fs.unlinkSync(path)
      process.nextTick(() => this.emit('listening'))
    })
    t.mock.method(net, 'connect', () => {
      const [client, peer] = duplexPair()
      peer.on('close', () => client.destroy())
      server.emit('connection', peer)
      return client
    })
    await manager.setPluginEnabled(id, true)
  }
  const file = dir + '/plugin-tokens/sample.env'
  const path = dir + '/run/sample.sock'
  for (const [name, mode] of [[file, 0o600], [path, 0o666], [dir + '/run', 0o755]])
    assert.equal(fs.statSync(name).mode & 0o777, mode)
  const bad = net.connect(path)
  bad.write('{"type":"hello","token":"bad"}\n')
  await once(bad, 'close')
  const socket = net.connect(path)
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]()
  const read = async () => JSON.parse((await lines.next()).value)
  const send = data => socket.write(JSON.stringify(data) + '\n')
  send({ type: 'hello', token: fs.readFileSync(file, 'utf8').match(/TOKEN=(\w+)/)[1] })
  assert.equal((await read()).type, 'welcome')
  const [info] = await manager.listPlugins()
  assert.equal(info.status, 'running')
  assert.ok(info.ipcConnected)
  const statusFile = dir + '/plugin-sample.status'
  for (const [activeState, subState, expected] of [
    ['activating', 'start', 'running'],
    ['activating', 'auto-restart', 'error'],
    ['failed', 'failed', 'error'],
  ]) {
    fs.writeFileSync(statusFile, JSON.stringify({ activeState, subState }))
    assert.equal((await manager.listPlugins())[0].status, expected)
  }
  fs.unlinkSync(statusFile)
  send({ type: 'call', id: 1, method: 'get_config' })
  assert.deepEqual((await read()).result, { accounts: ['12345'], config: { rows: [] } })
  send({ type: 'call', id: 2, method: 'send_private_msg', params: { qq: '12345' } })
  assert.equal((await read()).ok, false)
  for (const qq of ['54321','12345']) manager.dispatchEvent(qq, { type: 'message.group', selfId: qq })
  assert.equal((await read()).event.selfId, '12345')
  const query = manager.queryPluginPage(id, 'summary', {})
  const request = await read()
  assert.equal(request.method, 'page.query')
  send({ type: 'reply', id: request.id, ok: true, result: 10 })
  assert.equal(await query, 10)
  manager.updatePluginConfig(id, {})
  assert.equal((await read()).event.type, 'config.updated')
  await manager.uninstallPlugin(id)
  assert.ok(!fs.existsSync(path) && !fs.existsSync(file))
  assert.deepEqual(await manager.listPlugins(), [])
})
