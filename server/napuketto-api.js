import { accounts, append } from './store.js'
import { run } from './helper-client.js'
import { fail } from './config.js'
const active = (list) => list.find((s) => s.enabled)
export async function call(a, method, body = {}, milky = false) {
  const { onebot11: o, milky: m } = a.config
  const s = milky ? m : active(o.httpServers)
  if (!s?.enabled) fail(503, '请先启用对应的 HTTP 接口')
  try {
    const res = await fetch(
      'http://127.0.0.1:' + s.port + (milky ? '/api/' : '/') + method,
      {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + (milky ? m : o).token,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(method.startsWith('send') ? 15000 : 2200),
      },
    )
    const r = await res.json()
    if (
      !res.ok ||
      r.status === 'failed' ||
      (r.retcode != null && r.retcode !== 0) ||
      !r.data
    )
      throw Error()
    return r.data
  } catch {
    fail(502, '账号接口不可用，请检查登录状态和接口配置')
  }
}
export async function inspect(a) {
  const service = await run(['service', 'status', a.qq])
  const running = ['active', 'activating'].includes(service.activeState)
  let info, qr
  if (running) {
    info = await call(a, 'get_login_info')
      .catch(() => call(a, 'get_login_info', {}, true))
      .catch(() => null)
    if (String(info?.user_id ?? info?.uin) !== a.qq) info = null
    if (!info) qr = await run(['read-qr', a.qq])
  }
  const age = Date.now() - qr?.mtimeMs
  const remaining =
    qr?.exists && age >= 0 ? Math.max(0, 120 - Math.floor(age / 1000)) : 0
  const status = info
    ? 'online'
    : service.activeState === 'failed'
      ? 'error'
      : running
        ? 'waiting'
        : 'offline'
  const start = Date.parse(service.activeEnterTimestamp)
  return {
    account: {
      qq: a.qq,
      remark: a.remark,
      nickname: info?.nickname,
      online: !!info,
      status,
      service,
      uptime:
        running && Number.isFinite(start)
          ? Math.max(0, Math.floor((Date.now() - start) / 1000))
          : 0,
      hasQR: !!remaining,
      milky: a.config.milky.enabled ? a.config.milky.port : null,
      ws: active(a.config.onebot11.wsServers)?.port,
    },
    qr: {
      status: info
        ? 'success'
        : !running
          ? 'stopped'
          : remaining
            ? 'waiting'
            : 'no_qr',
      remaining,
      mtimeMs: qr?.mtimeMs,
      dataUrl: remaining ? 'data:image/png;base64,' + qr.base64 : null,
    },
  }
}
const listeners = new Set()
export function onEvent(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function emit(qq, event) {
  for (const listener of listeners) {
    try {
      listener(qq, event)
    } catch {
      console.warn('插件事件分发失败')
    }
  }
}
const sockets = new Map()
const pending = new Set()
export function subscribe() {
  for (const [a, ws] of sockets)
    if (!accounts.includes(a)) {
      sockets.delete(a)
      ws.close()
    }
  for (const a of accounts) {
    const o = a.config.onebot11,
      s = active(o.wsServers)
    if (!s || sockets.has(a) || pending.has(a) || !globalThis.WebSocket)
      continue
    pending.add(a)
    connect(a, s, o.token)
      .catch(() => {})
      .finally(() => pending.delete(a))
  }
}
async function connect(a, s, token) {
  const status = await run(['service', 'status', a.qq])
  if (!accounts.includes(a) || status.activeState !== 'active') return
  const ws = new WebSocket(
    'ws://127.0.0.1:' + s.port + '/?access_token=' + encodeURIComponent(token),
  )
  sockets.set(a, ws)
  ws.onclose = ws.onerror = () => {
    sockets.delete(a)
  }
  ws.onmessage = (event) => {
    try {
      const r = JSON.parse(event.data)
      if (!accounts.includes(a) || String(r.self_id) !== a.qq) return
      const common = {
        selfId: a.qq,
        time: r.time || Math.floor(Date.now() / 1000),
        groupId: r.group_id ? String(r.group_id) : undefined,
        userId: r.user_id ? String(r.user_id) : undefined,
      }
      if (r.post_type === 'notice') {
        if (r.notice_type === 'notify' && r.sub_type === 'poke')
          emit(a.qq, { ...common, type: 'notice.poke', targetId: String(r.target_id) })
        else if (['group_increase', 'group_decrease', 'group_recall'].includes(r.notice_type))
          emit(a.qq, {
            ...common, type: 'notice.' + r.notice_type, operatorId: String(r.operator_id),
            ...(r.notice_type === 'group_recall' ? { messageId: r.message_id } : { subType: r.sub_type }),
          })
        return
      }
      if (r.post_type !== 'message' || !['group', 'private'].includes(r.message_type)) return
      const id = String(r.message_type === 'group' ? r.group_id : r.user_id)
      if (!/^\d{1,16}$/.test(id)) return
      const text =
        r.raw_message ??
        (Array.isArray(r.message)
          ? r.message
              .map((x) =>
                x.type === 'text' ? x.data.text : '[' + x.type + ']',
              )
              .join('')
          : r.message)
      append(a.qq, {
        type: r.message_type,
        id,
        text: String(text).slice(0, 8000),
        from: String(r.sender?.card || r.sender?.nickname || r.user_id),
        time: Date.now(),
      })
      emit(a.qq, {
        ...common, type: 'message.' + r.message_type, messageId: r.message_id,
        text, rawMessage: r.raw_message,
        sender: {
          userId: String(r.user_id || ''),
          nickname: String(r.sender?.nickname || ''),
          card: String(r.sender?.card || ''),
        },
      })
    } catch {
      console.warn('消息解析或保存失败')
    }
  }
}
