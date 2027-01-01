import fs from 'node:fs'
import net from 'node:net'
import { once } from 'node:events'
import { randomUUID, timingSafeEqual } from 'node:crypto'
import { join } from 'node:path'
import { pluginIdPattern } from './config.js'

export class RateLimiter {
  constructor({ capacity = 3, refillMs = 2000, now = Date.now } = {}) {
    this.capacity = capacity
    this.refillMs = refillMs
    this.now = now
    this.buckets = new Map()
  }
  allow(id, opts) {
    const cap = opts?.capacity ?? opts?.burst ?? this.capacity
    const refill = opts?.refillMs ?? this.refillMs
    const time = this.now()
    const bucket = this.buckets.get(id) ?? { time, tokens: cap }
    const tokens = Math.min(cap, bucket.tokens + Math.max(0, time - bucket.time) / refill)
    if (tokens < 1) return false
    this.buckets.set(id, { time, tokens: tokens - 1 })
    return true
  }
}

const limit = 16 * 1024 * 1024
function write(socket, data) {
  if (!socket?.writable || socket.writableLength > limit) return false
  socket.write(JSON.stringify(data) + '\n')
  return true
}

export function createPluginIpc({ runDir, onCall }) {
  const servers = new Map()
  function ensureRunDir() {
    fs.mkdirSync(runDir, { recursive: true, mode: 0o755 })
    fs.chmodSync(runDir, 0o755)
  }
  function close(id) {
    const state = servers.get(id)
    if (!state) return
    servers.delete(id)
    for (const socket of state.clients) socket.destroy()
    state.server.close() // Node unlinks the Unix socket on close
  }
  async function open(id, token) {
    if (typeof id !== 'string' || !pluginIdPattern.test(id) || !token) throw Error('插件参数无效')
    close(id)
    ensureRunDir()
    const path = join(runDir, id + '.sock')
    fs.rmSync(path, { force: true })
    const secret = Buffer.from(token)
    const state = { clients: new Set(), server: net.createServer(connect) }
    servers.set(id, state)
    try {
      state.server.listen(path)
      await once(state.server, 'listening')
      fs.chmodSync(path, 0o666)
    } catch (e) {
      if (servers.get(id) === state) close(id)
      throw e
    }

    function connect(socket) {
      state.clients.add(socket)
      const pending = new Map()
      const timer = setTimeout(() => socket.destroy(), 5000)
      socket.on('error', () => socket.destroy())
      socket.on('close', () => {
        clearTimeout(timer)
        state.clients.delete(socket)
        if (state.socket === socket) state.socket = null
        for (const finish of pending.values()) finish({ error: '插件连接断开' })
      })
      let buffer = Buffer.alloc(0)
      socket.on('data', chunk => {
        buffer = Buffer.concat([buffer, chunk])
        try {
          let end
          while ((end = buffer.indexOf(10)) !== -1) {
            if (end > limit) return socket.destroy()
            const msg = JSON.parse(buffer.toString('utf8', 0, end))
            buffer = buffer.subarray(end + 1)
            if (state.socket !== socket) {
              const input = typeof msg.token === 'string' && Buffer.from(msg.token)
              if (msg.type !== 'hello' || input.length !== secret.length ||
                  !timingSafeEqual(input, secret)) return socket.destroy()
              clearTimeout(timer)
              state.socket?.destroy()
              state.socket = socket
              state.pending = pending
              write(socket, { type: 'welcome', pluginId: id })
            } else if (msg.type === 'reply') pending.get(msg.id)?.(msg)
            else if (msg.type === 'call') respond(msg)
          }
          if (buffer.length > limit) socket.destroy()
        } catch {
          socket.destroy()
        }
      })
      async function respond({ id: callId, method, params }) {
        const reply = { type: 'reply', id: callId }
        try {
          const result = await onCall(id, method, params)
          write(socket, { ...reply, ok: true, result })
        } catch (e) {
          write(socket, { ...reply, ok: false, error: e.message || String(e) })
        }
      }
    }
  }
  function request(pluginId, method, params, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const state = servers.get(pluginId)
      const id = randomUUID()
      if (!write(state?.socket, { type: 'request', id, method, params }))
        return reject(Error('插件未连接或繁忙'))
      const pending = state.pending
      const timer = setTimeout(() => finish({ error: '插件请求超时' }), timeoutMs)
      function finish({ ok, result, error }) {
        clearTimeout(timer)
        pending.delete(id)
        if (ok === true) resolve(result)
        else reject(Error(error || '插件请求失败'))
      }
      pending.set(id, finish)
    })
  }
  return {
    ensureRunDir, open, close, request,
    closeAll() { for (const id of servers.keys()) close(id) },
    isConnected: id => !!servers.get(id)?.socket?.writable,
    sendEvent: (id, event) => write(servers.get(id)?.socket, { type: 'event', event }),
  }
}
