import { runInNewContext } from 'node:vm'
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
import { defaultConfig, validateManifest } from '../server/plugin-manifest.js'

const manifest = id => validateManifest(JSON.parse(readFileSync(`bundled-plugins/${id}/manifest.json`)))
for (const id of ['keyword-reply', 'group-welcome', 'group-stats']) {
  test(`bundled manifest: ${id}`, () => assert.equal(manifest(id).id, id))
}

test('Python SDK and plugin syntax', t => {
  const cache = mkdtempSync('/tmp/dsbot-pyc-')
  t.after(() => rmSync(cache, { recursive: true }))
  execFileSync('python3', ['-m', 'py_compile', 'sdk/python/dsbot_plugin.py',
    'bundled-plugins/group-welcome/main.py', 'bundled-plugins/group-stats/main.py'],
  { stdio: 'inherit', env: { ...process.env, PYTHONPYCACHEPREFIX: cache } })
})

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await sleep(10)
  }
  assert.fail('Timed out waiting for plugin')
}

test('keyword matching, cooldown, config updates and reconnect', async t => {
  const id = 'keyword-reply'
  const config = defaultConfig(manifest(id).configSchema)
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
  await import('../bundled-plugins/keyword-reply/index.js')
  await until(() => ipc.isConnected(id))
  const send = event => assert.ok(ipc.sendEvent(id, { selfId: '100', userId: '300', groupId: '200', ...event }))
  const match = { type: 'message.group', text: ' dsbot测试ping ' }
  send({ ...match, groupId: '201', text: 'no match' })
  send(match)
  send(match)
  send({ ...match, userId: '100', groupId: '202' })
  send({ type: 'config.updated', config: { rules: [{ keyword: 'hi', matchType: 'contains', reply: 'hello' }] } })
  send({ type: 'message.private', text: 'hi!' })
  await until(() => calls.some(c => c.method === 'send_private_msg'))
  assert.deepEqual(calls.slice(1), [
    { method: 'send_group_msg', params: { qq: '100', group_id: '200', message: 'pong' } },
    { method: 'send_private_msg', params: { qq: '100', user_id: '300', message: 'hello' } },
  ])
  await ipc.open(id, 'test-token')
  await until(() => calls.filter(c => c.method === 'get_config').length === 2)
})

test('Python plugins handle events and nested RPC over paired queues', t => {
  const dir = mkdtempSync('/tmp/dsbot-python-')
  t.after(() => rmSync(dir, { recursive: true }))
  execFileSync('python3', ['-B', '-c', `
import json, runpy, queue, threading

def session(name):
    inbound, outbound = queue.Queue(), queue.Queue()

    class Client:
        sendall = outbound.put

    def run():
        plugin = runpy.run_path("bundled-plugins/" + name + "/main.py")["plugin"]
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

    event = dict(selfId="100", groupId="200", userId="300")
    if name == "group-welcome":
        event["type"] = "notice.group_increase"
        for group in ("201", "200"):
            send(type="event", event=dict(event, groupId=group))
            respond("get_config", {"config": dict(groups="200, 202", delaySec=0, template="{user_id}@{group_id}")})
        assert respond("send_group_msg", {}) == dict(qq="100", group_id="200", message="300@200")
    else:
        event["type"] = "message.group"
        send(type="event", event=event)
        respond("get_config", {"config": {"retentionDays": 7}})
        send(type="event", event=event)
        send(type="event", event=dict(event, groupId="201"))
        send(type="request", id="q", method="page.query", params=dict(action="overview", params={}))
        respond("get_accounts", [dict(qq="100")])
        respond("get_group_list", [dict(group_id=200, group_name="测试群")])
        reply = receive()
        assert reply["ok"] and reply["id"] == "q"
        a = reply["result"]["accounts"][0]
        assert (a["total"], a["activeGroups"], a["speakers"]) == (3, 2, 1)
        assert len(a["daily"]) == 7 and a["daily"][-1]["count"] == 3
        assert [g["name"] for g in a["topGroups"]] == ["测试群", "群 201"]
        send(type="request", id="bad", method="page.query", params=dict(action="unknown"))
        assert receive()["ok"] is False
    inbound.put(None)
    thread.join(2)
    assert not thread.is_alive()

session("group-welcome")
session("group-stats")
`], { stdio: 'inherit', timeout: 10000, env: { ...process.env,
    PYTHONPATH: resolve('sdk/python'), STATE_DIRECTORY: dir } })
})

test('stats page bridge, account switch and empty state', () => {
  const html = readFileSync('bundled-plugins/group-stats/pages/stats.html', 'utf8')
  assert.doesNotMatch(html, /\binset\b|:has\(|Object\.hasOwn|replaceAll|<script[^>]+src=/)
  const listeners = {}, messages = [], theme = {}
  const port = { postMessage: msg => messages.push(msg) }
  function element() {
    return {
      children: [], style: {},
      appendChild(node) { this.children.push(node) },
      set textContent(value) { this.value = value; this.children = [] },
      get textContent() { return this.value },
    }
  }
  const select = { selectedIndex: 0, add() {} }
  const cards = [element(), element(), element()]
  const nodes = { select, '#status': element(), '#chart': element(), ol: element() }
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    window: { addEventListener(type, fn) { listeners[type] = fn } },
    parent: port, Option: class {},
    ResizeObserver: class {
      constructor(fn) { this.observe = fn }
    },
    document: {
      body: { offsetHeight: 540 },
      documentElement: { style: { setProperty(k, v) { theme[k] = v } } },
      createElement: element, querySelector: key => nodes[key], querySelectorAll: () => cards,
    },
  })
  listeners.load()
  assert.equal(messages[0].type, 'dsbot:ready')
  listeners.message({ source: port, data: { type: 'dsbot:init', theme: { '--accent': 'green' } }, ports: [port] })
  assert.equal(theme['--accent'], 'green')
  assert.equal(messages.find(m => m.type === 'resize').height, 540)
  const query = messages.find(m => m.type === 'query')
  assert.equal(query.action, 'overview')
  const daily = Array.from({ length: 7 }, (_, i) => ({ label: '12/' + (20 + i), count: i }))
  const accounts = [
    { qq: '100', total: 21, activeGroups: 1, speakers: 2, daily, topGroups: [{ name: '群 200', count: 21 }] },
    { qq: '101', total: 0, activeGroups: 0, speakers: 0, daily: [], topGroups: [] },
  ]
  port.onmessage({ data: { id: query.id, result: { accounts } } })
  assert.deepEqual(cards.map(c => c.textContent), ['21', '1', '2'])
  assert.equal(nodes['#chart'].children.length, 7)
  assert.equal(nodes.ol.children[0].children[1].textContent, '群 200')
  select.selectedIndex = 1
  select.onchange()
  assert.equal(nodes['#status'].hidden, false)
  assert.equal(nodes.ol.children[0].textContent, '暂无排行')
})
