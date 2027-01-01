import net from 'node:net'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'

function log(level, msg) {
  const tag = String(level).toUpperCase()
  const output = ['WARN', 'ERROR'].includes(tag) ? process.stderr : process.stdout
  output.write(`${new Date().toISOString()} [${output === process.stdout ? 'INFO' : tag}] ${String(msg).replace(/[\x00-\x1f\x7f]+/g, ' ')}\n`)
}

export function createPlugin(handlers = {}) {
  const { DSBOT_PLUGIN_SOCK: path, DSBOT_PLUGIN_TOKEN: token } = process.env
  if (!path || !token) throw Error('缺少插件连接参数')
  let delay = 1000, retry, current, stopped = false

  function connect() {
    const socket = current = net.createConnection(path)
    const pending = new Map()
    let ready = false, started
    const send = data => socket.write(JSON.stringify(data) + '\n')
    async function call(method, params = {}, timeoutMs = 15000) {
      if (!ready || !socket.writable) throw Error('插件未连接')
      const id = randomUUID()
      send({ type: 'call', id, method, params })
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish({ error: '调用超时' }), timeoutMs)
        function finish({ ok, result, error }) {
          clearTimeout(timer)
          pending.delete(id)
          if (ok) resolve(result)
          else reject(Error(error || '调用失败'))
        }
        pending.set(id, finish)
      })
    }
    const ctx = {
      pluginId: process.env.DSBOT_PLUGIN_ID,
      stateDir: process.env.STATE_DIRECTORY || '/tmp',
      config: {}, call, log,
      async getConfig() {
        const result = await call('get_config')
        ctx.config = result.config
        return result
      },
      getAccounts: () => call('get_accounts'),
      sendGroupMessage: (qq, group_id, message, timeoutMs) => call('send_group_msg', { qq, group_id, message }, timeoutMs),
      sendPrivateMessage: (qq, user_id, message, timeoutMs) => call('send_private_msg', { qq, user_id, message }, timeoutMs),
      getGroupList: (qq, timeoutMs) => call('get_group_list', { qq }, timeoutMs),
      getGroupMemberList: (qq, group_id, timeoutMs) => call('get_group_member_list', { qq, group_id }, timeoutMs),
      getFriendList: (qq, timeoutMs) => call('get_friend_list', { qq }, timeoutMs),
      getRecord: (qq, file, out_format, timeoutMs) => call('get_record', { qq, file, ...(out_format ? { out_format } : {}) }, timeoutMs),
      getImage: (qq, file, timeoutMs) => call('get_image', { qq, file }, timeoutMs),
      getMsg: (qq, message_id, timeoutMs) => call('get_msg', { qq, message_id }, timeoutMs),
      setInputStatus: (qq, user_id, event_type = 1, timeoutMs) => call('set_input_status', { qq, user_id, event_type }, timeoutMs),
      setFriendAddRequest: (qq, flag, approve = true, remark = '', timeoutMs) =>
        call('set_friend_add_request', { qq, flag, approve, ...(remark ? { remark } : {}) }, timeoutMs),
    }
    async function receive(msg) {
      if (!ready) {
        if (msg.type !== 'welcome') return socket.destroy()
        ready = true
        delay = 1000
        started = Promise.resolve().then(() => handlers.onStart?.(ctx))
        return started.catch(error => {
          socket.destroy()
          log('error', error)
        })
      }
      if (msg.type === 'reply') return pending.get(msg.id)?.(msg)
      await started
      if (!socket.writable) return
      if (msg.type === 'event') {
        const { event } = msg
        if (event.type === 'config.updated') {
          ctx.config = event.config
          return handlers.onConfigChange?.(event.config, ctx)
        }
        return handlers.onEvent?.(event, ctx)
      }
      if (msg.type === 'request') {
        const reply = { type: 'reply', id: msg.id }
        try {
          if (msg.method !== 'page.query' || !handlers.onPageQuery) throw Error('不支持的请求')
          const result = await handlers.onPageQuery(msg.params.action, msg.params.params, ctx)
          if (socket.writable) send({ ...reply, ok: true, result: result ?? null })
        } catch (error) {
          if (socket.writable) send({ ...reply, ok: false, error: error?.message || String(error) })
        }
      }
    }
    socket.on('connect', () => send({ type: 'hello', token }))
    createInterface({ input: socket }).on('error', () => socket.destroy()).on('line', line => {
      try {
        receive(JSON.parse(line)).catch(error => log('error', error))
      } catch {
        socket.destroy()
      }
    })
    socket.on('error', error => log('warn', error.message))
    socket.on('close', () => {
      for (const finish of pending.values()) finish({ error: '插件连接断开' })
      if (!stopped) {
        retry = setTimeout(connect, delay)
        delay = Math.min(10000, delay * 2)
      }
    })
  }
  function stop() {
    stopped = true
    clearTimeout(retry)
    current.destroy()
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  connect()
  return stop
}
