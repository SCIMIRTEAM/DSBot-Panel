import fs from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { dir, fail, pluginRunDir } from './config.js'
import { read, save, accounts } from './store.js'
import { call, onEvent } from './napuketto-api.js'
import { run } from './helper-client.js'
import { validateConfig, validateManifest } from './plugin-manifest.js'
import { createPluginIpc, RateLimiter } from './plugin-ipc.js'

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
  if (!['string','number'].includes(typeof value) || !/^[0-9]{1,16}$/.test(value))
    fail(400, '号码无效')
  return Number(value)
}
const permissions = new Map([
  ['send_group_msg', 'message.send'], ['send_private_msg', 'message.send'],
  ['get_group_list', 'group.read'], ['get_group_member_list', 'group.read'],
  ['get_friend_list', 'friend.read'],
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
  const account = accounts.find(a => a.qq === params?.qq)
  if (!account || !p.accounts.includes(account.qq)) fail(403, '账号不存在或未授权')
  if (permission === 'message.send') {
    const key = method === 'send_group_msg' ? 'group_id' : 'user_id'
    const target = numericId(params[key])
    const { message } = params
    if (typeof message !== 'string' || !message.length || message.length > 4000)
      fail(400, '消息长度应为 1 至 4000')
    if (!limiter.allow(id)) fail(429, '发送频率超限，已触发防风控限流')
    return call(account, method, { [key]: target, message })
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
export async function queryPluginPage(id, action, params) {
  requirePermission(enabled(id), 'panel.page')
  const result = await ipc.request(id, 'page.query', { action, params })
  // Mirror only the two public switches after the plugin has validated and saved them.
  if (id === 'ai-chat' && action === 'save_config') {
    const flags = { privateEnabled: result.private.enabled, groupEnabled: result.group.enabled }
    const current = getPlugin(id).config
    if (Object.keys(flags).some(key => flags[key] !== current[key])) updatePluginConfig(id, flags)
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
