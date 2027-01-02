import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateRawSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { Server } from 'node:net'
import { Readable, Writable } from 'node:stream'
import { once } from 'node:events'

const dir = fs.mkdtempSync(tmpdir() + '/installer-')
const plugins = dir + '/plugins'
fs.mkdirSync(plugins)
Object.assign(process.env, {
  DSBOT_DATA_DIR: dir, DSBOT_PLUGINS_DIR: plugins, DSBOT_PLUGIN_RUN_DIR: dir + '/run',
  DSBOT_HELPER_BIN: dir + '/helper', DSBOT_JOURNALCTL: dir + '/journal',
})
fs.writeFileSync(dir + '/helper', `#!/bin/sh
set -e
if [ "$1" = plugin-install ]; then
  cp -R "$DSBOT_DATA_DIR/plugin-staging/$3/." "$DSBOT_PLUGINS_DIR/$2"
fi
exec "${resolve('tests/helper-mock')}" "$@"
`, { mode: 0o700 })
fs.writeFileSync(dir + '/journal', `#!/bin/sh
[ "$2" = dsbot-plugin@group-stats.service ] || exit 1
echo '{"MESSAGE":"INFO ready","__REALTIME_TIMESTAMP":1000000}'
`, { mode: 0o700 })
const { extractZipSafe, parseGitHubUrl, validateMarketUrl } = await import('../server/plugin-installer.js')
const { server } = await import('../server/index.js')
const { setPassword } = await import('../server/auth.js')
const { shutdownPlugins } = await import('../server/plugin-manager.js')
after(() => {
  shutdownPlugins()
  fs.rmSync(dir, { recursive: true, force: true })
})

const fixtureManifest = {
  id: 'group-stats', name: '示例插件', version: '1.0.0', author: 'Test',
  runtime: 'python', entry: 'main.py', types: ['bot', 'panel'],
  events: ['message.group'], permissions: ['panel.page'],
  pages: [{ id: 'stats', title: '统计', entry: 'pages/stats.html' }],
  configSchema: { type: 'object', properties: {
    retentionDays: { type: 'integer', minimum: 1, maximum: 30, default: 7 }
  } }
}
function zip(entries) {
  const local = [], central = []
  let offset = 0
  for (const [path, text = '', method = 0, mode = 0] of entries) {
    const name = Buffer.from(path), data = Buffer.from(text)
    const bytes = method ? deflateRawSync(data) : data
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(method, 8)
    header.writeUInt32LE(crc32(data), 14)
    header.writeUInt32LE(bytes.length, 18)
    header.writeUInt32LE(data.length, 22)
    header.writeUInt16LE(name.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    header.copy(record, 6, 4)
    record.writeUInt16LE(mode, 40)
    record.writeUInt32LE(offset, 42)
    local.push(header, name, bytes)
    central.push(record, name)
    offset += header.length + name.length + bytes.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(Buffer.concat(central).length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, ...central, end])
}
test('stored and deflated ZIPs with and without GitHub wrapper', () => {
  for (const prefix of ['', 'repo-main/']) {
    const dest = fs.mkdtempSync(dir + '/out')
    extractZipSafe(zip([...(prefix ? [[prefix]] : []), [prefix + 'manifest.json', '{}'],
      [prefix + 'lib/main.js', 'hello', 8]]), dest)
    assert.equal(fs.readFileSync(dest + '/lib/main.js', 'utf8'), 'hello')
    assert.equal(fs.readFileSync(dest + '/manifest.json', 'utf8'), '{}')
  }
})
test('ZIP paths, links, duplicates, encryption, limits and malformed archives', () => {
  const dest = dir + '/unsafe'
  for (const name of ['../escape', '/etc/passwd', 'C:/file', 'a\\b', 'a/../b', 'a\0b'])
    assert.throws(() => extractZipSafe(zip([[name]]), dest))
  const encrypted = zip([['encrypted']])
  encrypted.writeUInt16LE(1, 6)
  encrypted.writeUInt16LE(1, 30 + 9 + 8)
  for (const bytes of [encrypted, Buffer.alloc(0), Buffer.alloc(11 * 1024 ** 2),
    zip([['link', 'target', 0, 0o120777]]), zip([['a/b'], ['a/./b']]),
    zip([['bomb', Buffer.alloc(21 * 1024 ** 2), 8]]),
    zip(Array.from({ length: 301 }, (_, i) => [String(i)]))])
    assert.throws(() => extractZipSafe(bytes, dest))
  assert.ok(!fs.existsSync(dir + '/escape'))
})
test('GitHub URL grammar and market private addresses', () => {
  const base = 'https://github.com/example/demo'
  assert.equal(parseGitHubUrl(base).repo, 'demo')
  assert.equal(parseGitHubUrl(base + '/tree/main').ref, 'main')
  assert.equal(parseGitHubUrl(base + '/releases/tag/v1.0').ref, 'v1.0')
  for (const url of ['https://evil.com/example/demo', 'https://a@github.com/example/demo',
    base + '?q', base + '#x', base + '/tree/..', base + '/tree/a%2Fb'])
    assert.throws(() => parseGitHubUrl(url))
  for (const host of ['127.1','10.0.0.1','169.254.169.254','172.20.0.1','192.168.0.1',
    '[::1]','[::ffff:127.0.0.1]','[fe80::1]','[fc00::1]'])
    assert.throws(() => validateMarketUrl('https://' + host))
  assert.equal(validateMarketUrl('https://8.8.8.8'), false)
})

const auth = {}
async function request(url, method = 'GET', body, headers = {}) {
  const binary = Buffer.isBuffer(body)
  const req = Object.assign(Readable.from(body ? [binary ? body : Buffer.from(JSON.stringify(body))] : []), {
    url, method, socket: { remoteAddress: '127.0.0.1' },
    headers: { host: 'localhost', 'content-type': binary ? 'application/zip' : 'application/json', ...auth, ...headers },
  })
  const responseHeaders = new Headers(), chunks = []
  const res = Object.assign(new Writable({
    write(data, enc, done) { chunks.push(data); done() },
  }), {
    statusCode: 200,
    setHeader: (k, v) => responseHeaders.set(k, v),
    writeHead(code, values) {
      this.statusCode = code
      for (const [k, v] of Object.entries(values)) responseHeaders.set(k, v)
    },
  })
  const finish = once(res, 'finish')
  server.emit('request', req, res)
  await finish
  return new Response(Buffer.concat(chunks), { status: res.statusCode, headers: responseHeaders })
}
async function api(path, method, body) {
  const res = await request('/api/' + path, method, body)
  const result = await res.json()
  assert.equal(res.status, 200, JSON.stringify(result))
  return result
}

test('authenticated market, upload, install, logs, sandboxed pages, update and uninstall', async t => {
  t.mock.method(Server.prototype, 'listen', function (path) {
    fs.writeFileSync(path, '')
    this.close = () => fs.unlinkSync(path)
    process.nextTick(() => this.emit('listening'))
  })
  assert.equal((await request('/api/plugins')).status, 401)
  const password = 'testing-123'
  setPassword(password)
  const login = await request('/api/auth/login', 'POST', { password })
  auth.cookie = login.headers.get('set-cookie').split(';')[0]
  auth['x-csrf-token'] = (await login.json()).csrfToken
  assert.equal((await api('settings')).marketUrl, '')
  assert.deepEqual(await api('plugins'), [])
  assert.equal((await api('settings/test-market', 'POST', { marketUrl: '' })).count, 0)
  const catalog = await api('plugins/market')
  assert.ok(catalog.isBuiltin)
  assert.deepEqual(catalog.plugins, [])
  assert.deepEqual((await api('plugins/market-index.json')).plugins, [])
  assert.equal((await request('/api/plugins/inspect', 'POST', { source: 'market', id: 'group-stats' })).status, 404)
  await api('settings', 'PUT', { marketUrl: 'builtin' })
  assert.deepEqual((await api('plugins/market')).plugins, [])

  const id = 'group-stats', path = 'plugins/' + id
  const item = { manifest: fixtureManifest }
  const manifest = ['manifest.json', JSON.stringify(item.manifest)]
  const upload = zip([manifest, ['main.py', 'x'.repeat(70000)], ['pages/stats.html', '<style>.box{color:inherit}</style><script>void 0</script>'], ['README.md', 'Test plugin']])
  const endpoint = '/api/plugins/inspect-upload'
  assert.equal((await request(endpoint, 'POST', upload, { origin: 'https://other' })).status, 403)
  assert.equal((await request(endpoint, 'POST', zip([manifest, ['main.py']]))).status, 400)
  assert.equal((await api('plugins/inspect-upload', 'POST', upload)).manifest.id, id)
  const inspect = () => api('plugins/inspect-upload', 'POST', upload)
  const { stageId, permissions } = await inspect()
  assert.ok(permissions.every(p => p.label && p.desc && typeof p.sensitive === 'boolean'))
  const install = stageId => api('plugins/install', 'POST', { stageId })
  assert.ok((await install(stageId)).enabled)
  assert.ok(!fs.existsSync(dir + '/plugin-staging/' + stageId))
  assert.equal((await request('/api/plugins/install', 'POST', { stageId })).status, 400)
  assert.equal((await api('plugins'))[0].status, 'running')
  assert.ok((await api(path)).readme)
  const config = { retentionDays: 9 }, accounts = ['12345']
  assert.deepEqual((await api(path, 'PATCH', { config, accounts })).accounts, accounts)
  assert.equal((await api(path + '/logs'))[0].msg, 'INFO ready')
  assert.match(await (await request('/api/' + path + '/logs?stream=1')).text(), /data: .*INFO ready/)
  const page = '/plugin-pages/group-stats/stats'
  const response = await request(page, 'GET', null, { cookie: '', authorization: 'ignored' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('set-cookie'), null)
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  const csp = response.headers.get('content-security-policy')
  assert.match(csp, /sandbox allow-scripts;/)
  const html = await response.text()
  for (const tag of ['style', 'script']) {
    const blocks = [...html.matchAll(new RegExp('<' + tag + '[^>]*>(.*?)</' + tag + '>', 'gs'))]
    assert.ok(blocks.length)
    for (const [, block] of blocks)
      assert.ok(csp.includes("'sha256-" + createHash('sha256').update(block).digest('base64') + "'"))
  }
  for (const suffix of ['x', '/../stats', '/%2e%2e/stats'])
    assert.equal((await request(page + suffix)).status, 404)
  const update = await inspect()
  assert.ok(update.isUpdate)
  assert.deepEqual((await install(update.stageId)).config, config)
  const file = plugins + '/group-stats/pages/stats.html'
  fs.renameSync(file, file + '.old')
  fs.symlinkSync(file + '.old', file)
  assert.equal((await request(page)).status, 404)
  fs.renameSync(file + '.old', file)
  await api(path, 'PATCH', { enabled: false })
  assert.equal((await request(page)).status, 404)
  await api(path, 'DELETE')
  assert.deepEqual(await api('plugins'), [])
})

test('remote checksum, DNS filtering, redirect restrictions and GitHub fallback', async t => {
  const { default: https } = await import('node:https')
  const { default: dns } = await import('node:dns/promises')
  const { inspectMarket, inspectGitHub, testMarketUrl } = await import('../server/plugin-installer.js')
  const { save } = await import('../server/store.js')
  const manifest = fixtureManifest
  const archive = zip([['manifest.json', JSON.stringify(manifest)], [manifest.entry, 'code', 8], ['pages/stats.html', '<style></style>']])
  const item = { id: manifest.id, version: manifest.version, downloadUrl: 'https://market.example/plugin',
    sha256: createHash('sha256').update(archive).digest('hex') }
  const marketUrl = 'https://market.example/index'
  save('settings', { marketUrl })
  t.after(() => save('settings', { marketUrl: '' }))
  let redirect, address = '8.8.8.8'
  t.mock.method(dns, 'lookup', async () => [{ address, family: 4 }])
  t.mock.method(https, 'get', (url, options, respond) => {
    const req = new Readable({ read() {} })
    options.lookup(url.hostname, { all: true }, (err, records) => {
      if (err) return req.emit('error', err)
      assert.equal(records[0].address, address)
      const bytes = url.href === marketUrl ?
        Buffer.from(JSON.stringify({ version: 1, plugins: [item] })) : archive
      respond(Object.assign(Readable.from([bytes]), {
        statusCode: redirect ? 302 : url.pathname.endsWith('/main') ? 404 : 200,
        headers: { location: redirect },
      }))
    })
    return req
  })
  assert.equal((await inspectMarket(item.id)).manifest.id, item.id)
  item.sha256 = '0'.repeat(64)
  await assert.rejects(inspectMarket(item.id), /摘要/)
  const repo = 'https://github.com/example/demo'
  assert.equal((await inspectGitHub(repo)).source.ref, 'refs/heads/master')
  redirect = 'https://market.example/other'
  await assert.rejects(inspectGitHub(repo))
  await assert.rejects(testMarketUrl(marketUrl), /重定向/)
  redirect = 'https://127.0.0.1/index'
  await assert.rejects(testMarketUrl(marketUrl), /地址/)
  redirect = undefined
  address = '169.254.169.254'
  await assert.rejects(testMarketUrl(marketUrl), /地址/)
})


test('plugin install accepts only known GitHub mirror URLs', () => {
  const ok = [
    ['https://gh-proxy.com/https://github.com/example/demo', undefined],
    ['https://ghproxy.net/https://github.com/example/demo/', undefined],
    ['https://gh-proxy.com/https://github.com/example/demo/tree/dev', 'dev'],
    ['https://gh-proxy.com/https://github.com/example/demo/archive/refs/heads/main.zip', 'refs/heads/main'],
    ['https://ghproxy.net/https://github.com/example/demo/archive/refs/tags/v1.0.zip', 'refs/tags/v1.0'],
    ['https://ghproxy.net/https://github.com/example/demo/archive/dev.zip', 'dev'],
    ['https://github.com/example/demo/zipball/dev', 'dev'],
    ['https://cdn.jsdelivr.net/gh/example/demo', undefined],
    ['https://cdn.jsdelivr.net/gh/example/demo@v1.2.3/manifest.json', 'v1.2.3'],
    ['https://cdn.jsdelivr.net/gh/example/demo/', undefined],
  ]
  for (const [url, ref] of ok)
    assert.deepEqual(parseGitHubUrl(url), { owner: 'example', repo: 'demo', ref }, url)
  for (const url of [
    'http://gh-proxy.com/https://github.com/example/demo',
    'https://gh-proxy.com.evil.com/https://github.com/example/demo',
    'https://evil.com/https://github.com/example/demo',
    'https://gh-proxy.com:443/https://github.com/example/demo',
    'https://user@gh-proxy.com/https://github.com/example/demo',
    'https://gh-proxy.com/https://evil.com/example/demo',
    'https://gh-proxy.com/https://127.0.0.1/example/demo',
    'https://gh-proxy.com/http://github.com/example/demo',
    'https://gh-proxy.com/https://ghproxy.net/https://github.com/example/demo',
    'https://gh-proxy.com/https://github.com/example/demo/archive/refs/heads/../x.zip',
    'https://ghproxy.net/https://github.com/example/demo?x=1',
    'https://cdn.jsdelivr.net/npm/example/demo',
    'https://cdn.jsdelivr.net/gh/example/../demo',
    'https://cdn.jsdelivr.net/gh/example/demo/../x',
    'https://cdn.jsdelivr.net/gh/example/demo//x',
    'https://cdn.jsdelivr.net.evil.com/gh/example/demo',
  ]) assert.throws(() => parseGitHubUrl(url), /GitHub 地址无效/, url)
});

test('GitHub plugin download falls back through configured mirrors', async t => {
  const https = (await import('node:https')).default
  const dns = (await import('node:dns/promises')).default
  const { inspectGitHub, githubRoutes, inspectZipBuffer } = await import('../server/plugin-installer.js')
  const previous = process.env.DSBOT_PLUGIN_GITHUB_MIRRORS
  delete process.env.DSBOT_PLUGIN_GITHUB_MIRRORS
  t.after(() => {
    if (previous === undefined) delete process.env.DSBOT_PLUGIN_GITHUB_MIRRORS
    else process.env.DSBOT_PLUGIN_GITHUB_MIRRORS = previous
  })
  const prefix = 'demo-main/'
  const archive = zip([
    [prefix],
    [prefix + 'manifest.json', JSON.stringify(fixtureManifest)],
    [prefix + fixtureManifest.entry, 'code', 8],
    [prefix + 'pages/stats.html', '<style></style>'],
  ])
  assert.equal(inspectZipBuffer(archive).manifest.id, fixtureManifest.id)
  const direct = 'https://codeload.github.com/SCIMIRTEAM/demo/zip/refs/heads/main'
  const first = 'https://gh-proxy.com/' + direct
  const second = 'https://ghproxy.net/' + direct
  const secondArchive = 'https://ghproxy.net/https://github.com/SCIMIRTEAM/demo/archive/refs/heads/main.zip'
  let calls = [], behavior = {}
  t.mock.method(dns, 'lookup', async () => [{ address: '8.8.8.8', family: 4 }])
  t.mock.method(https, 'get', (url, options, respond) => {
    calls.push(url.href)
    const req = new Readable({ read() {} })
    options.lookup(url.hostname, { all: true }, err => {
      if (err) return req.emit('error', err)
      const b = behavior[url.href] ?? 502
      if (b === 'error') return req.emit('error', Error('connection failed'))
      if (typeof b === 'object' && b.redirect) {
        respond(Object.assign(Readable.from([]), { statusCode: 302, headers: { location: b.redirect } }))
      } else {
        const bytes = b === 200 ? archive : b === 'html' ? Buffer.from('<html>error</html>') : Buffer.alloc(0)
        respond(Object.assign(Readable.from([bytes]), {
          statusCode: b === 'html' ? 200 : b, headers: {},
        }))
      }
    })
    return req
  })
  const repo = 'https://github.com/SCIMIRTEAM/demo'

  assert.deepEqual(githubRoutes(), ['direct', 'gh-proxy.com', 'ghproxy.net'])
  behavior = { [direct]: 200 }
  assert.equal((await inspectGitHub(repo)).manifest.id, fixtureManifest.id)
  assert.deepEqual(calls, [direct])

  calls = []
  behavior = { [direct]: 'error', [first]: 200 }
  assert.equal((await inspectGitHub('https://gh-proxy.com/' + repo)).manifest.id, fixtureManifest.id)
  assert.deepEqual(calls, [direct, first])

  calls = []
  behavior = { [direct]: 'html', [first]: 502, [second]: 200 }
  await inspectGitHub(repo)
  assert.deepEqual(calls, [direct, first, second])

  calls = []
  behavior = { [second]: 403, [secondArchive]: 200 }
  await inspectGitHub('https://cdn.jsdelivr.net/gh/SCIMIRTEAM/demo')
  assert.deepEqual(calls, [direct, first, second, secondArchive])

  calls = []
  behavior = {
    [direct]: { redirect: 'https://evil.example/plugin.zip' },
    [first]: { redirect: 'https://gh-proxy.com.evil.example/plugin.zip' },
    [second]: { redirect: 'https://127.0.0.1/plugin.zip' },
  }
  await assert.rejects(inspectGitHub(repo))
  assert.deepEqual(calls, [direct, first, second, secondArchive])

  calls = []
  process.env.DSBOT_PLUGIN_GITHUB_MIRRORS = 'none'
  await assert.rejects(inspectGitHub(repo))
  assert.deepEqual(calls, [direct])

  calls = []
  process.env.DSBOT_PLUGIN_GITHUB_MIRRORS = 'gh-proxy.com,direct'
  behavior = { [first]: 200, [direct]: 200 }
  await inspectGitHub(repo)
  assert.deepEqual(calls, [first])

  assert.deepEqual(githubRoutes('https://ghproxy.net/'), ['direct', 'ghproxy.net'])
  process.env.DSBOT_PLUGIN_GITHUB_MIRRORS = 'evil.example'
  calls = []
  await assert.rejects(inspectGitHub(repo), /配置无效/)
  assert.deepEqual(calls, [])
})
