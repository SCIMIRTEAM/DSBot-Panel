import { accounts, append } from './store.js'
import { run } from './helper-client.js'
import { fail } from './config.js'

const active = (list) => list.find((s) => s.enabled)

function timeoutFor(method) {
  if (method.startsWith('send')) return 30000
  if (['get_record', 'get_image', 'get_msg'].includes(method)) return 15000
  return 2200
}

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
        signal: AbortSignal.timeout(timeoutFor(method)),
      },
    )
    const r = await res.json()
    if (
      !res.ok ||
      r.status === 'failed' ||
      (r.retcode != null && r.retcode !== 0)
    )
      throw Error()
    return r.data ?? { ok: true }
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

function unescapeCq(s) {
  return String(s)
    .replace(/&#91;/g, '[')
    .replace(/&#93;/g, ']')
    .replace(/&#44;/g, ',')
    .replace(/&amp;/g, '&')
}

export function parseCqToSegments(raw) {
  const str = String(raw ?? '')
  const segs = []
  const re = /\[CQ:([a-zA-Z0-9_.-]+)((?:,[^\]]*)?)\]/g
  let last = 0
  let m
  while ((m = re.exec(str)) !== null) {
    if (m.index > last) segs.push({ type: 'text', data: { text: unescapeCq(str.slice(last, m.index)) } })
    const data = {}
    const tail = m[2] || ''
    if (tail) {
      for (const pair of tail.slice(1).split(',')) {
        const eq = pair.indexOf('=')
        if (eq > 0) data[pair.slice(0, eq)] = unescapeCq(pair.slice(eq + 1))
      }
    }
    segs.push({ type: m[1], data })
    last = re.lastIndex
  }
  if (last < str.length) segs.push({ type: 'text', data: { text: unescapeCq(str.slice(last)) } })
  return segs
}

export function normalizeSegments(message, rawMessage) {
  if (Array.isArray(message)) {
    return message
      .filter((x) => x && typeof x.type === 'string')
      .map((x) => ({
        type: x.type,
        data: x.data && typeof x.data === 'object' ? { ...x.data } : {},
      }))
  }
  if (typeof message === 'string' && message.length) return parseCqToSegments(message)
  if (typeof rawMessage === 'string' && rawMessage.length) return parseCqToSegments(rawMessage)
  return []
}

function segmentsToText(segments) {
  return segments
    .map((x) => (x.type === 'text' ? String(x.data?.text ?? '') : '[' + x.type + ']'))
    .join('')
}

// Per-account recent message cache for resolving quoted (reply) messages.
const msgCaches = new Map()
const MSG_CACHE_MAX = 500

function cacheMessage(qq, entry) {
  if (entry.messageId == null) return
  let map = msgCaches.get(qq)
  if (!map) {
    map = new Map()
    msgCaches.set(qq, map)
  }
  const key = String(entry.messageId)
  map.delete(key)
  map.set(key, entry)
  if (map.size > MSG_CACHE_MAX) {
    const oldest = map.keys().next().value
    map.delete(oldest)
  }
}

function buildReplyFromRaw(rawReply, replyId) {
  if (!rawReply || typeof rawReply !== 'object') return null
  const segments = normalizeSegments(rawReply.message, rawReply.raw_message)
  const text = rawReply.raw_message ?? segmentsToText(segments)
  return {
    id: String(rawReply.message_id ?? replyId ?? ''),
    userId: String(rawReply.user_id ?? rawReply.sender?.user_id ?? ''),
    sender: {
      userId: String(rawReply.user_id ?? rawReply.sender?.user_id ?? ''),
      nickname: String(rawReply.sender?.nickname ?? ''),
      card: String(rawReply.sender?.card ?? ''),
    },
    text: String(text ?? ''),
    rawMessage: rawReply.raw_message,
    segments,
  }
}

async function resolveReply(a, r, segments) {
  const replySeg = segments.find((s) => s.type === 'reply' && s.data?.id != null)
  const replyId = replySeg ? String(replySeg.data.id) : (r.reply?.message_id != null ? String(r.reply.message_id) : null)
  if (!replyId) return undefined
  if (r.reply && typeof r.reply === 'object') return buildReplyFromRaw(r.reply, replyId)
  const cached = msgCaches.get(a.qq)?.get(replyId)
  if (cached) {
    return {
      id: replyId,
      userId: cached.userId,
      sender: cached.sender,
      text: cached.text,
      rawMessage: cached.rawMessage,
      segments: cached.segments,
    }
  }
  try {
    const fetched = await call(a, 'get_msg', { message_id: /^d+$/.test(replyId) ? Number(replyId) : replyId })
    if (fetched && typeof fetched === 'object' && !('ok' in fetched && Object.keys(fetched).length === 1)) {
      return buildReplyFromRaw(fetched, replyId)
    }
  } catch {}
  return { id: replyId, userId: '', sender: { userId: '', nickname: '', card: '' }, text: '', segments: [] }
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
      if (r.post_type === 'request') {
        if (r.request_type === 'friend') {
          emit(a.qq, {
            ...common,
            type: 'request.friend',
            flag: String(r.flag ?? ''),
            comment: String(r.comment ?? ''),
          })
        }
        return
      }
      if (r.post_type === 'notice') {
        if (r.notice_type === 'notify' && r.sub_type === 'poke')
          emit(a.qq, { ...common, type: 'notice.poke', targetId: String(r.target_id) })
        else if (r.notice_type === 'friend_add')
          emit(a.qq, { ...common, type: 'notice.friend_add' })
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
      const segments = normalizeSegments(r.message, r.raw_message)
      const text =
        r.raw_message ??
        (Array.isArray(r.message) ? segmentsToText(segments) : r.message)
      const sender = {
        userId: String(r.user_id || ''),
        nickname: String(r.sender?.nickname || ''),
        card: String(r.sender?.card || ''),
      }
      cacheMessage(a.qq, {
        messageId: r.message_id,
        userId: sender.userId,
        sender,
        text: String(text ?? ''),
        rawMessage: r.raw_message,
        segments,
      })
      append(a.qq, {
        type: r.message_type,
        id,
        text: String(text).slice(0, 8000),
        from: String(r.sender?.card || r.sender?.nickname || r.user_id),
        time: Date.now(),
      })
      const baseEvent = {
        ...common,
        type: 'message.' + r.message_type,
        messageId: r.message_id,
        text,
        rawMessage: r.raw_message,
        segments,
        sender,
      }
      const replySeg = segments.find((s) => s.type === 'reply' && s.data?.id != null)
      const replyId = replySeg ? String(replySeg.data.id) : (r.reply?.message_id != null ? String(r.reply.message_id) : null)
      if (!replyId) {
        emit(a.qq, baseEvent)
      } else if (r.reply && typeof r.reply === 'object') {
        emit(a.qq, { ...baseEvent, reply: buildReplyFromRaw(r.reply, replyId) })
      } else if (msgCaches.get(a.qq)?.has(replyId)) {
        const cached = msgCaches.get(a.qq).get(replyId)
        emit(a.qq, {
          ...baseEvent,
          reply: {
            id: replyId,
            userId: cached.userId,
            sender: cached.sender,
            text: cached.text,
            rawMessage: cached.rawMessage,
            segments: cached.segments,
          },
        })
      } else {
        resolveReply(a, r, segments).then((reply) => {
          emit(a.qq, { ...baseEvent, ...(reply ? { reply } : {}) })
        }).catch(() => emit(a.qq, baseEvent))
      }
    } catch {
      console.warn('消息解析或保存失败')
    }
  }
}
