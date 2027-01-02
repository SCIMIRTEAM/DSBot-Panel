import fs from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { dir, fail, pluginRunDir } from './config.js'
import { read, save, accounts } from './store.js'
import { call, onEvent } from './napuketto-api.js'
import { run } from './helper-client.js'
import { validateConfig, validateManifest } from './plugin-manifest.js'
import { createPluginIpc, RateLimiter } from './plugin-ipc.js'
import { tailPluginLogs } from './logs.js'

const plugins = new Map(Object.entries(read('plugins', {})))
const ipc = createPluginIpc({ runDir: pluginRunDir, onCall: handleCall })
const limiter = new RateLimiter()
const tokens = join(dir, 'plugin-tokens')
const tokenFile = id => join(tokens, id + '.env')
const service = (action, id) => run(['plugin-service', action, id])

function persist(id, plugin) {
  const next = Object.fromEntries(plugins)
  if (plugin) next[id] = { ...plugin, updatedAt: Date.now() }
  else delete next[id]
  save('plugins', next)
  if (plugin) plugins.set(id, next[id])
  else plugins.delete(id)
  return structuredClone(next[id])
}
export function getPlugin(id) {
  if (!plugins.has(id)) fail(404, '插件不存在')
  return structuredClone(plugins.get(id))
}
function enabled(id) {
  const p = getPlugin(id)
  if (!p.enabled) fail(403, '插件未启用')
  return p
}
function requirePermission(p, permission) {
  if (!p.manifest.permissions.includes(permission)) fail(403, '缺少权限：' + permission)
}
function numericId(value) {
  if (!['string','number'].includes(typeof value) || !/^[0-9]{1,16}$/.test(String(value)))
    fail(400, '号码无效')
  return Number(value)
}

const ALLOWED_SEGMENT_TYPES = new Set(['text', 'image', 'record', 'at', 'reply', 'face'])
const MAX_MEDIA_URI_LEN = 12 * 1024 * 1024

export function validateMessagePayload(message) {
  if (typeof message === 'string') {
    if (!message.length || message.length > 4000) fail(400, '消息长度应为 1 至 4000')
    return message
  }
  if (!Array.isArray(message) || !message.length || message.length > 50)
    fail(400, '消息段应为 1 至 50 个元素的数组')
  let totalText = 0
  const cleaned = []
  for (const seg of message) {
    if (!seg || typeof seg !== 'object' || !ALLOWED_SEGMENT_TYPES.has(seg.type))
      fail(400, '不支持的消息段类型：' + seg?.type)
    const d = seg.data && typeof seg.data === 'object' ? seg.data : {}
    if (seg.type === 'text') {
      if (typeof d.text !== 'string') fail(400, 'text 消息段缺少文本')
      totalText += d.text.length
      if (totalText > 4000) fail(400, '消息文本总长度超过 4000')
      cleaned.push({ type: 'text', data: { text: d.text } })
    } else if (seg.type === 'image') {
      if (typeof d.file !== 'string' || !d.file.length || d.file.length > MAX_MEDIA_URI_LEN)
        fail(400, 'image 消息段 file 无效')
      const out = { file: d.file }
      if (typeof d.summary === 'string') out.summary = d.summary.slice(0, 200)
      if (d.sub_type !== undefined) out.sub_type = d.sub_type
      cleaned.push({ type: 'image', data: out })
    } else if (seg.type === 'record') {
      if (typeof d.file !== 'string' || !d.file.length || d.file.length > MAX_MEDIA_URI_LEN)
        fail(400, 'record 消息段 file 无效')
      cleaned.push({ type: 'record', data: { file: d.file } })
    } else if (seg.type === 'at') {
      const qq = String(d.qq ?? '')
      if (qq !== 'all' && !/^[0-9]{1,16}$/.test(qq)) fail(400, 'at 消息段 qq 无效')
      cleaned.push({ type: 'at', data: { qq } })
    } else if (seg.type === 'reply') {
      const rid = String(d.id ?? '')
      if (!rid.length || rid.length > 64) fail(400, 'reply 消息段 id 无效')
      cleaned.push({ type: 'reply', data: { id: rid } })
    } else if (seg.type === 'face') {
      const fid = String(d.id ?? '')
      if (!/^[0-9]{1,6}$/.test(fid)) fail(400, 'face 消息段 id 无效')
      cleaned.push({ type: 'face', data: { id: fid } })
    }
  }
  return cleaned
}

const permissions = new Map([
  ['send_group_msg', 'message.send'],
  ['send_private_msg', 'message.send'],
  ['set_input_status', 'message.send'],
  ['get_group_list', 'group.read'],
  ['get_group_member_list', 'group.read'],
  ['get_friend_list', 'friend.read'],
  ['get_record', 'media.read'],
  ['get_image', 'media.read'],
  ['get_msg', 'media.read'],
  ['set_friend_add_request', 'friend.manage'],
])

export async function handleCall(id, method, params = {}) {
  const p = enabled(id)
  if (method === 'get_config') return { config: p.config, accounts: p.accounts }
  if (method === 'get_accounts') {
    const all = !p.manifest.types.includes('bot') &&
      p.manifest.permissions.some(x => ['group.read','panel.page'].includes(x))
    return accounts.filter(a => all || p.accounts.includes(a.qq)).map(({ qq, remark }) => ({ qq, remark }))
  }
  if (!permissions.has(method)) fail(400, '未知插件方法')
  const permission = permissions.get(method)
  requirePermission(p, permission)
  const account = accounts.find(a => a.qq === String(params?.qq ?? ''))
  if (!account || !p.accounts.includes(account.qq)) fail(403, '账号不存在或未授权')

  if (method === 'send_group_msg' || method === 'send_private_msg') {
    const key = method === 'send_group_msg' ? 'group_id' : 'user_id'
    const target = numericId(params[key])
    const message = validateMessagePayload(params.message)
    const rlOpts = p.rateLimit ?? p.manifest.limits?.rateLimit
    if (!limiter.allow(id + ':' + account.qq, rlOpts))
      fail(429, '发送频率超限，已触发防风控限流')
    return call(account, method, { [key]: target, message })
  }
  if (method === 'set_input_status') {
    const user_id = numericId(params.user_id)
    const event_type = Number.isInteger(params.event_type) ? params.event_type : 1
    try {
      return await call(account, 'set_input_status', { user_id, event_type })
    } catch {
      return { ok: false, unsupported: true }
    }
  }
  if (method === 'get_record') {
    if (typeof params.file !== 'string' || !params.file.length) fail(400, 'file 参数无效')
    const body = { file: params.file }
    if (typeof params.out_format === 'string' && /^[a-z0-9]{1,8}$/i.test(params.out_format))
      body.out_format = params.out_format
    try {
      return await call(account, 'get_record', body)
    } catch {
      return { ok: false, unsupported: true }
    }
  }
  if (method === 'get_image') {
    if (typeof params.file !== 'string' || !params.file.length) fail(400, 'file 参数无效')
    try {
      return await call(account, 'get_image', { file: params.file })
    } catch {
      return { ok: false, unsupported: true }
    }
  }
  if (method === 'get_msg') {
    const mid = params.message_id
    if (mid === undefined || mid === null || !String(mid).length) fail(400, 'message_id 参数无效')
    try {
      return await call(account, 'get_msg', { message_id: /^\d+$/.test(String(mid)) ? Number(mid) : String(mid) })
    } catch {
      return { ok: false, unsupported: true }
    }
  }
  if (method === 'set_friend_add_request') {
    if (typeof params.flag !== 'string' || !params.flag.length) fail(400, 'flag 参数无效')
    const body = { flag: params.flag, approve: params.approve !== false }
    if (typeof params.remark === 'string' && params.remark.length) body.remark = params.remark.slice(0, 100)
    return call(account, 'set_friend_add_request', body)
  }
  if (method === 'get_group_member_list')
    return call(account, method, { group_id: numericId(params.group_id) })
  return call(account, method)
}

export function dispatchEvent(qq, event) {
  for (const p of plugins.values()) {
    if (p.enabled !== true || !p.manifest.events.includes(event.type)) continue
    if ((p.manifest.types.includes('bot') || p.accounts.length) && !p.accounts.includes(qq)) continue
    ipc.sendEvent(p.id, event)
  }
}
onEvent(dispatchEvent)

export async function pluginStatus(id) {
  const p = getPlugin(id)
  let status = 'error'
  try {
    const { activeState, subState } = await service('status', id)
    if (subState === 'auto-restart' || activeState === 'failed') status = 'error'
    else if (['active', 'activating'].includes(activeState)) status = 'running'
    else if (['inactive', 'deactivating'].includes(activeState)) status = 'stopped'
  } catch {}
  return { ...p, status, ipcConnected: ipc.isConnected(id) }
}
export function listPlugins() {
  return Promise.all([...plugins.keys()].map(pluginStatus))
}
export function accountList(list) {
  if (!Array.isArray(list) || !list.every(x => typeof x === 'string' && /^\d+$/.test(x)))
    fail(400, '账号列表无效')
  return [...new Set(list)]
}
export async function registerInstalled(raw, {
  accounts = [], config = {}, source = { type: 'local' }, enable = false, replace = false,
} = {}) {
  const manifest = validateManifest(raw)
  const { id } = manifest
  if (!replace && plugins.has(id)) fail(409, '插件已安装')
  const p = persist(id, { id, manifest, enabled: false, accounts: accountList(accounts),
    config: validateConfig(manifest.configSchema, config), source: structuredClone(source),
    installedAt: plugins.get(id)?.installedAt ?? Date.now() })
  return enable ? setPluginEnabled(id, true) : p
}
export async function startPlugin(id) {
  getPlugin(id)
  fs.mkdirSync(tokens, { recursive: true, mode: 0o700 })
  fs.chmodSync(tokens, 0o700)
  const token = randomBytes(32).toString('hex')
  const env = ['DSBOT_PLUGIN_ID=' + id, 'DSBOT_PLUGIN_SOCK=' + join(pluginRunDir, id + '.sock'),
    'DSBOT_PLUGIN_TOKEN=' + token, ''].join('\n')
  fs.rmSync(tokenFile(id), { force: true })
  fs.writeFileSync(tokenFile(id), env, { flag: 'wx', mode: 0o600 })
  try {
    await ipc.open(id, token)
    await service('start', id)
  } catch (e) {
    ipc.close(id)
    throw e
  }
}
export async function stopPlugin(id) {
  getPlugin(id)
  try {
    await service('stop', id)
  } finally {
    ipc.close(id)
  }
}
export async function restartPlugin(id) {
  await stopPlugin(id)
  await startPlugin(id)
}
export async function setPluginEnabled(id, value) {
  if (typeof value !== 'boolean') fail(400, '启用状态无效')
  const p = getPlugin(id)
  if (p.enabled === value) return p
  persist(id, { ...p, enabled: value })
  if (value) {
    try {
      await startPlugin(id)
    } catch (e) {
      persist(id, { ...getPlugin(id), enabled: false })
      throw e
    }
  } else await stopPlugin(id)
  return getPlugin(id)
}
export function setPluginAccounts(id, list) {
  return persist(id, { ...getPlugin(id), accounts: accountList(list) })
}
export function updatePluginConfig(id, value) {
  const p = getPlugin(id)
  const config = validateConfig(p.manifest.configSchema, value)
  const result = persist(id, { ...p, config })
  ipc.sendEvent(id, { type: 'config.updated', config })
  return result
}
export async function uninstallPlugin(id) {
  await stopPlugin(id)
  await run(['plugin-uninstall', id])
  fs.rmSync(tokenFile(id), { force: true })
  persist(id, null)
}
async function pluginFailure(id, error) {
  if (error.status) return error
  let detail = error?.message || String(error)
  const connected = ipc.isConnected(id)
  if (!connected || /未连接|连接断开/.test(detail)) {
    try {
      const logs = await tailPluginLogs(id, 60)
      const start = logs.map(l => /Traceback \(most recent call last\)/.test(l.msg)).lastIndexOf(true)
      const relevant = start >= 0 ? logs.slice(start) : logs
      const errors = relevant.map(l => l.msg).filter(m =>
        /(?:ModuleNotFoundError|ImportError|[A-Za-z]+Error|Exception|Traceback|失败|错误)/.test(m))
      const last = [...errors].reverse().find(m => !/Traceback|apport|getpwuid|\/var\/crash/.test(m))
      if (last) detail += '。插件日志：' + last
    } catch {}
    if (!connected) detail += '。插件可能未启动或启动时崩溃，请在插件管理中查看日志'
  }
  return Object.assign(new Error('插件 ' + id + ' 页面请求失败：' + detail.slice(0, 1200)), { status: 502 })
}
export async function queryPluginPage(id, action, params) {
  requirePermission(enabled(id), 'panel.page')
  let result
  try {
    result = await ipc.request(id, 'page.query', { action, params })
  } catch (e) {
    throw await pluginFailure(id, e)
  }
  // Mirror declared plugin-page settings into the panel's plugin configuration.
  const current = getPlugin(id)
  const sync = current.manifest.syncPanelConfig
  if (sync && action === sync.action) {
    const changes = []
    for (const [key, source] of Object.entries(sync.fields)) {
      let value = result
      for (const part of source.split('.')) {
        value = value !== null && typeof value === 'object' && Object.hasOwn(value, part) ? value[part] : undefined
      }
      if (value !== undefined && current.config[key] !== value) changes.push([key, value])
    }
    if (changes.length) {
      const config = validateConfig(current.manifest.configSchema,
        Object.fromEntries([...Object.entries(current.config), ...changes]))
      updatePluginConfig(id, config)
    }
  }
  return result
}
export async function bootPlugins() {
  for (const p of plugins.values()) {
    if (p.enabled !== true) continue
    try {
      await startPlugin(p.id)
    } catch (e) {
      console.warn('插件启动失败', p.id, e.message)
    }
  }
}
export function shutdownPlugins() {
  ipc.closeAll()
}
