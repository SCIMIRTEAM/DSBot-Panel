import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { read, save } from './store.js'
import { fail } from './config.js'
const sessions = new Map(),
  failures = new Map()
export const token = () => randomBytes(16).toString('hex')
export function setPassword(password, mustChangePassword = false) {
  if (
    typeof password !== 'string' ||
    password.length < 8 ||
    password.length > 1024
  )
    fail(400, '密码长度应为 8 至 1024 位')
  const salt = token()
  save('admin', {
    salt,
    hash: scryptSync(password, salt, 64).toString('hex'),
    mustChangePassword,
  })
  sessions.clear()
}
function check(req, password) {
  const ip = req.socket.remoteAddress,
    now = Date.now()
  const attempts = (failures.get(ip) || []).filter((t) => now - t < 900000)
  if (attempts.length >= 5)
    fail(429, '尝试次数过多，请稍后再试（15 分钟内限 5 次）')
  const admin = read('admin')
  if (!admin) fail(503, '尚未初始化管理员密码')
  if (
    typeof password !== 'string' ||
    password.length > 1024 ||
    !timingSafeEqual(
      Buffer.from(admin.hash, 'hex'),
      scryptSync(password, admin.salt, 64),
    )
  ) {
    failures.set(ip, [...attempts, now])
    fail(401, '管理员密码错误')
  }
  failures.delete(ip)
  return admin.mustChangePassword
}
setInterval(() => {
  for (const [key, value] of sessions)
    if (value.expires <= Date.now()) sessions.delete(key)
  for (const [ip, list] of failures)
    if (Date.now() - list.at(-1) >= 900000) failures.delete(ip)
}, 60000).unref()
const sid = (req) =>
  req.headers.cookie?.match(/(?:^|;\s*)dsbot=([a-f0-9]{32})(?:;|$)/)?.[1]
export function session(req) {
  const s = sessions.get(sid(req))
  return s?.expires > Date.now() ? s : null
}
export function auth(req, res, path, body) {
  const s = session(req)
  const cookie = (id) =>
    res.setHeader(
      'Set-Cookie',
      'dsbot=' +
        id +
        '; HttpOnly; SameSite=Lax; Path=/' +
        (!id ? '; Max-Age=0' : '') +
        (req.socket.encrypted || process.env.DSBOT_SECURE_COOKIE === '1'
          ? '; Secure'
          : ''),
    )
  if (path === 'GET /auth/me')
    return s
      ? {
          authenticated: true,
          csrfToken: s.csrfToken,
          mustChangePassword: s.mustChangePassword,
        }
      : { authenticated: false }
  if (path === 'POST /auth/login') {
    const mustChangePassword = check(req, body.password),
      id = token(),
      csrfToken = token()
    sessions.delete(sid(req))
    sessions.set(id, {
      csrfToken,
      mustChangePassword,
      expires: Date.now() + 43200000,
    })
    cookie(id)
    return { authenticated: true, csrfToken, mustChangePassword }
  }
  if (!s) fail(401, '请先登录')
  if (req.method !== 'GET' && req.headers['x-csrf-token'] !== s.csrfToken)
    fail(403, '安全令牌无效，请刷新页面')
  if (path === 'PUT /settings/password') {
    check(req, body.currentPassword)
    if (body.currentPassword === body.newPassword)
      fail(400, '请使用不同的新密码')
    setPassword(body.newPassword)
    cookie('')
    return { ok: true }
  }
  if (path === 'POST /auth/logout') {
    sessions.delete(sid(req))
    cookie('')
    return { ok: true }
  }
}
