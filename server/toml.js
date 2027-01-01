import { createServer } from 'node:net'
import { fail, qqPattern, dataDir, port } from './config.js'
import { token } from './auth.js'
const listener = (p) => ({ enabled: true, host: '127.0.0.1', port: p })
export function defaults(p) {
  return {
    milky: { ...listener(p + 2), token: token() },
    onebot11: {
      token: token(),
      httpServers: [listener(p)],
      wsServers: [listener(p + 1)],
      wsReverseUrls: [],
      httpPostUrls: [],
    },
  }
}
export const listeners = (c) => [
  c.milky,
  ...c.onebot11.httpServers,
  ...c.onebot11.wsServers,
]
export function reserved(accounts) {
  return new Set([
    port,
    ...accounts.flatMap((a) => listeners(a.config).map((s) => s.port)),
  ])
}
function free(port) {
  return new Promise((resolve, reject) => {
    const socket = createServer()
    socket.once('error', (e) =>
      e.code === 'EADDRINUSE' ? resolve(false) : reject(e),
    )
    socket.listen(port, '127.0.0.1', () => socket.close(() => resolve(true)))
  })
}
export async function allocate(accounts) {
  const used = reserved(accounts)
  for (let p = 3100; p <= 65533; p += 10) {
    const ports = [p, p + 1, p + 2]
    if (
      !ports.some((x) => used.has(x)) &&
      (await Promise.all(ports.map(free))).every(Boolean)
    )
      return defaults(p)
  }
  fail(409, '没有可用端口')
}
export function generateToml(qq, c, used = new Set()) {
  const assert = (ok) => {
    if (!ok) fail(400, '账号或接口配置无效，请检查地址、端口和令牌')
  }
  const secret = (t) => typeof t === 'string' && /^[!-~]{1,256}$/.test(t)
  const q = JSON.stringify
  assert(typeof qq === 'string' && qqPattern.test(qq) && c?.milky && c.onebot11)
  const { milky: m, onebot11: o } = c
  assert(secret(m.token) && secret(o.token))
  function server(s) {
    assert(
      typeof s?.enabled === 'boolean' &&
        ['127.0.0.1', '0.0.0.0'].includes(s.host) &&
        Number.isInteger(s.port) &&
        s.port >= 1024 &&
        s.port <= 65535,
    )
    if (used.has(s.port)) fail(409, '端口重复或已被占用')
    used.add(s.port)
    return `enabled = ${s.enabled}
host = ${q(s.host)}
port = ${s.port}`
  }
  let text = `dataDir = ${q(dataDir)}
autoRestart = false
restartDelayMs = 60000
nativeMediaPatch = false

[log]
format = "single-line"
level = "info"
banner = false

[[accounts]]
qq = ${q(qq)}
enabled = true

[accounts.milky]
${server(m)}
token = ${q(m.token)}

[accounts.onebot11]
token = ${q(o.token)}
`
  for (const key of [
    'httpServers',
    'wsServers',
    'wsReverseUrls',
    'httpPostUrls',
  ]) {
    const local = key.endsWith('Servers')
    assert(
      Array.isArray(o[key]) && o[key].length <= 16 && (!local || o[key].length),
    )
    for (const s of o[key]) {
      text += '\n[[accounts.onebot11.' + key + ']]\n'
      if (local) text += server(s) + '\n'
      else {
        assert(
          typeof s?.enabled === 'boolean' &&
            typeof s.url === 'string' &&
            /^[!-~]{1,2048}$/.test(s.url) &&
            URL.canParse(s.url) &&
            (key === 'wsReverseUrls' ? /^wss?:\/\// : /^https?:\/\//).test(
              s.url,
            ),
        )
        assert(s.token === undefined || s.token === '' || secret(s.token))
        text +=
          'enabled = ' +
          s.enabled +
          '\nurl = ' +
          q(s.url) +
          '\n' +
          (s.token ? 'token = ' + q(s.token) + '\n' : '')
      }
    }
  }
  assert(Buffer.byteLength(text) <= 65536)
  return text
}
