import test, { after, mock } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { Server } from 'node:net'
import { Readable, Writable } from 'node:stream'
import { once } from 'node:events'
const dir = fs.mkdtempSync(tmpdir() + '/panel-')
process.env.DSBOT_DATA_DIR = dir
process.env.DSBOT_HELPER_BIN = resolve('tests/helper-mock')
process.env.DSBOT_JOURNALCTL = dir + '/journal'
fs.writeFileSync(
  dir + '/journal',
  `#!/bin/sh
echo '{"MESSAGE":"INFO ready","_SYSTEMD_UNIT":"napuketto@12345.service","__REALTIME_TIMESTAMP":1000000}'
`,
  { mode: 0o700 },
)
const { server } = await import('../server/index.js')
const { setPassword, token } = await import('../server/auth.js')
const { defaults, generateToml } = await import('../server/toml.js')
const { accounts, history, append, read } = await import('../server/store.js')
const { parseLog } = await import('../server/logs.js')
function invoke(bin, args, { input = '' }) {
  fs.writeFileSync(dir + '/stdin', input)
  const fd = fs.openSync(dir + '/stdin', 'r')
  try {
    return spawnSync(bin, args, { stdio: [fd, 'pipe', 'pipe'], timeout: 5000 })
  } finally {
    fs.closeSync(fd)
  }
}
const password = token()
setPassword(password, true)
server.listen(0, '127.0.0.1')
const network = await once(server, 'listening').then(
  () => true,
  (e) => {
    if (e.code !== 'EPERM') throw e
    return false
  },
)
// Restricted runners cannot bind sockets. Exercise the same request listeners via streams.
if (!network) {
  console.log('Loopback disabled, using in-process request streams')
  const endpoints = new Map([[8080, server]])
  mock.method(Server.prototype, 'listen', function (port, host, callback) {
    this.address = () => ({ port: 39000 })
    if (!port) endpoints.set(39000, this)
    this.close = (cb) => cb?.()
    queueMicrotask(() => {
      this.emit('listening')
      callback?.()
    })
    return this
  })
  mock.method(globalThis, 'fetch', async (url, opts = {}) => {
    const u = new URL(url),
      endpoint = endpoints.get(Number(u.port))
    if (!endpoint) throw Error('offline')
    const req = Object.assign(
      Readable.from(opts.body ? [Buffer.from(opts.body)] : []),
      {
        method: opts.method || 'GET',
        url: u.pathname + u.search,
        headers: Object.fromEntries(new Headers(opts.headers)),
        socket: { remoteAddress: '127.0.0.1' },
      },
    )
    const headers = new Headers(),
      chunks = []
    const res = Object.assign(
      new Writable({
        write(data, enc, done) {
          chunks.push(data)
          done()
        },
      }),
      {
        statusCode: 200,
        setHeader: (k, v) => headers.set(k, v),
        writeHead(code, h) {
          this.statusCode = code
          for (const [k, v] of Object.entries(h)) headers.set(k, v)
        },
      },
    )
    const finish = once(res, 'finish')
    endpoint.emit('request', req, res)
    await finish
    return new Response(Buffer.concat(chunks), {
      status: res.statusCode,
      headers,
    })
  })
}
after(() => {
  if (network) server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})
const base = 'http://127.0.0.1:' + (network ? server.address().port : 8080)
let cookie = '',
  csrf = ''
async function api(path, method = 'GET', body, status = 200) {
  const r = await fetch(base + '/api' + path, {
    method,
    headers: {
      cookie,
      'X-CSRF-Token': csrf,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const data = await r.json()
  assert.equal(r.status, status, path)
  if (path === '/auth/login' && r.ok) {
    assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Lax; Path=\//)
    cookie = r.headers.get('set-cookie').split(';')[0]
    csrf = data.csrfToken
  }
  return data
}
test('TOML schema, unique tokens, input and port validation', () => {
  const c = defaults(3100)
  assert.notEqual(c.milky.token, c.onebot11.token)
  assert.match(c.milky.token, /^[a-f0-9]{32}$/)
  c.onebot11.wsReverseUrls = [
    { enabled: true, url: 'wss://localhost/ws', token: token() },
  ]
  const text = generateToml('12345', c)
  assert.match(text, /\[\[accounts.onebot11.wsReverseUrls\]\]/)
  const run = invoke(
    'python3',
    [
      '-c',
      `import runpy,sys
m=runpy.run_path('helper/dsbot-panel-helper')
m['validate'](sys.stdin.buffer.read(),'12345')`,
    ],
    { input: text },
  )
  assert.equal(run.status, 0, run.stderr.toString())
  assert.throws(() => generateToml('01234', c))
  assert.throws(() => generateToml('12345', c, new Set([3101])))
  c.onebot11.wsReverseUrls[0].url = 'file:///tmp'
  assert.throws(() => generateToml('12345', c))
})
test('helper rejects invalid parameters, schema and oversized input', () => {
  for (const [args, input] of [
    [['service', 'reload', '12345']],
    [['service', 'start', '../12345']],
    [['delete-account-config', '12345', '--force']],
    [['check-stub', '0']],
    [['upgrade-run', 'extra']],
    [['read-qr', '12345', 'x']],
    [['write-account-config', '12345'], generateToml('23456', defaults(3100))],
    [['write-account-config', '12345'], 'x'.repeat(65537)],
  ]) {
    const r = invoke('./helper/dsbot-panel-helper', args, { input })
    assert.equal(r.status, 1)
    assert.ok(JSON.parse(r.stdout).error)
    assert.equal(r.stderr.length, 0)
  }
})
test('per-account ring buffer and log filtering', () => {
  for (let i = 0; i < 502; i++) append('23456', { i })
  assert.equal(history('23456').length, 500)
  assert.equal(history('23456')[0].i, 2)
  assert.deepEqual(history('12345'), [])
  assert.equal(parseLog({ MESSAGE: '█' }), undefined)
  assert.equal(parseLog({ MESSAGE: '\x1b[31mWARN\x1b[0m' }).msg, 'WARN')
})
test('HTTP sessions and account lifecycle', async (t) => {
  assert.equal((await api('/health')).ok, true)
  assert.equal((await api('/auth/me')).authenticated, false)
  await api('/accounts', 'GET', undefined, 401)
  await api('/accounts/12345', 'PATCH', { remark: '测试' }, 401)
  await api('/auth/login', 'POST', { password })
  assert.equal((await api('/auth/me')).mustChangePassword, true)
  const good = csrf
  csrf = ''
  await api('/accounts', 'POST', {}, 403)
  csrf = good
  const r = await api('/accounts')
  assert.deepEqual(r.summary, {
    total: 0,
    online: 0,
    waiting: 0,
    offline: 0,
    error: 0,
  })
  const path = '/accounts/12345'
  await api('/accounts', 'POST', { qq: '12345' })
  assert.doesNotMatch(fs.readFileSync(dir + '/calls', 'utf8'), /start/)
  await api('/accounts', 'POST', { qq: '12345' }, 409)
  await t.test('PATCH only changes the panel remark in place', async () => {
    const calls = () => fs.readFileSync(dir + '/calls', 'utf8')
    const before = calls()
    const account = accounts[0]
    csrf = ''
    await api(path, 'PATCH', { remark: '测试' }, 403)
    csrf = good
    await api('/accounts/99999', 'PATCH', { remark: '测试' }, 404)
    for (const body of [
      {}, { remark: 1 }, { remark: null }, { remark: 'a'.repeat(17) },
      { remark: 'a\nb' }, { remark: 'a\x7f' }, { remark: '测试', config: {} },
    ]) await api(path, 'PATCH', body, 400)
    const remark = '测试'.repeat(8)
    assert.deepEqual(await api(path, 'PATCH', { remark: '  ' + remark + ' ' }), {
      ok: true, qq: '12345', remark,
    })
    assert.equal(accounts[0], account)
    assert.equal(account.remark, remark)
    assert.equal(read('accounts')[0].remark, remark)
    const writes = log => log.split('\n').filter(line => line && line !== 'service status 12345').join('\n')
    assert.equal(writes(calls()), writes(before))
    assert.equal((await api('/accounts')).accounts[0].remark, remark)
  })
  const cfg = await api(path + '/config')
  assert.equal((await api(path + '/qr')).status, 'stopped')
  assert.equal((await api(path + '/contacts')).online, false)
  await api(path + '/action', 'POST', { action: 'start' })
  assert.equal((await api(path + '/qr')).status, 'waiting')
  await api(path + '/qr/refresh', 'POST')
  await api(path + '/qr/refresh', 'POST', {}, 429)
  const ob = createServer((req, res) => {
    const data =
      req.url === '/get_login_info'
        ? { user_id: 12345, nickname: '昵称' }
        : req.url === '/get_friend_list'
          ? [{ user_id: 23456 }]
          : []
    res.end(JSON.stringify({ retcode: 0, data }))
  })
  ob.listen(0, '127.0.0.1')
  await once(ob, 'listening')
  t.after(() => ob.close())
  cfg.onebot11.httpServers[0].port = ob.address().port
  assert.ok((await api(path + '/config', 'PUT', cfg)).restarted)
  assert.equal(read('accounts')[0].remark, '测试'.repeat(8))
  assert.equal((await api(path, 'PATCH', { remark: '' })).remark, '')
  assert.equal(read('accounts')[0].remark, '')
  const cleared = (await api('/accounts')).accounts[0]
  assert.equal(cleared.remark, '')
  assert.equal(cleared.nickname, '昵称')
  assert.equal((await api(path + '/qr')).status, 'success')
  assert.equal((await api(path + '/contacts')).friends.length, 1)
  await api(path + '/messages/send', 'POST', {
    type: 'private',
    id: '23456',
    text: '你好',
  })
  assert.equal((await api(path + '/messages')).messages[0].text, '你好')
  assert.equal(read('accounts').length, 1)
  await api(path + '?purgeData=1', 'DELETE')
  assert.equal(history('12345').length, 0)
  assert.match(
    fs.readFileSync(dir + '/calls', 'utf8'),
    /delete-account-config 12345 --purge-data/,
  )
  const stream = await fetch(base + '/api/logs/stream?q=ready', {
    headers: { cookie },
  })
  assert.match(await stream.text(), /INFO ready/)
  const { jobId } = await api('/versions/upgrade', 'POST')
  let job
  for (let i = 0; i < 50; i++) {
    job = await api('/versions/upgrade/' + jobId)
    if (job.status !== 'running') break
    await new Promise((r) => setTimeout(r, 20))
  }
  assert.equal(job.status, 'success')
  assert.equal(job.steps.length, 2)
  const next = token()
  await api('/settings/password', 'PUT', {
    currentPassword: password,
    newPassword: next,
  })
  await api('/settings', 'GET', undefined, 401)
  await api('/auth/login', 'POST', { password: next })
  await api('/auth/logout', 'POST')
  assert.equal((await api('/auth/me')).authenticated, false)
})
test('limit after five failures', async () => {
  for (let i = 0; i < 5; i++)
    await api('/auth/login', 'POST', { password: token() }, 401)
  await api('/auth/login', 'POST', { password: token() }, 429)
})
test('atomic config, QR symlink protection and rollback after partial activation', () => {
  const result = invoke('python3', ['tests/helper_checks.py'], {})
  assert.equal(result.status, 0, result.stderr.toString())
  assert.match(result.stdout.toString(), /回滚/)
})
test('WS subscriptions ignore foreign accounts and stop after removal', async (t) => {
  const { accounts, commit } = await import('../server/store.js')
  const { subscribe } = await import('../server/napuketto-api.js')
  const original = globalThis.WebSocket
  let socket
  globalThis.WebSocket = class {
    constructor() {
      socket = this
    }
    close() {
      this.closed = true
    }
  }
  t.after(() => {
    globalThis.WebSocket = original
  })
  const qq = '34567'
  fs.writeFileSync(dir + '/' + qq + '.active', '')
  commit([{ qq, config: defaults(3100) }])
  subscribe()
  for (let n = 0; n < 50 && !socket; n++)
    await new Promise((r) => setTimeout(r, 20))
  const message = {
    post_type: 'message',
    message_type: 'group',
    group_id: 45678,
    user_id: 56789,
    raw_message: '你好',
  }
  socket.onmessage({ data: JSON.stringify(message) })
  assert.deepEqual(history(qq), [])
  socket.onmessage({ data: JSON.stringify({ ...message, self_id: qq }) })
  assert.equal(history(qq)[0].text, '你好')
  commit(accounts.filter((a) => a.qq !== qq))
  subscribe()
  assert.equal(socket.closed, true)
})
