import { fail, pluginIdPattern, version } from './config.js'

export const PERMISSIONS = {
  'message.send': { label: '发送消息', desc: '向已启用账号的群聊或私聊发送消息（含文本、图片、语音、@、引用、表情与输入状态）', sensitive: true },
  'group.read': { label: '读取群成员', desc: '获取群列表、群信息及群成员列表', sensitive: false },
  'friend.read': { label: '读取好友', desc: '获取好友列表', sensitive: false },
  'media.read': { label: '读取媒体', desc: '下载或解析消息中的图片、语音与引用消息（get_image / get_record / get_msg）', sensitive: false },
  'friend.manage': { label: '管理好友请求', desc: '同意或拒绝好友申请（set_friend_add_request）', sensitive: true },
  network: { label: '网络访问', desc: '允许插件进程访问外部网络（含 HTTP/HTTPS 与 SOCKS 代理）', sensitive: true },
  'panel.page': { label: '注册面板页面', desc: '在侧边栏注册插件子页面（沙箱 iframe 展示）', sensitive: false },
  storage: { label: '本地存储', desc: '在插件专属目录读写持久化数据', sensitive: false },
}
export const EVENTS = [
  'message.group', 'message.private',
  'notice.group_increase', 'notice.group_decrease', 'notice.group_recall', 'notice.poke',
  'notice.friend_add', 'request.friend',
]

export function compareSemver(a, b) {
  const parts = s => s.split('-')[0].split('.').map(BigInt)
  const x = parts(a), y = parts(b)
  for (let i = 0; i < 3; i++)
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1
  return 0
}

const plain = v => v !== null && typeof v === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(v))
function check(ok, key) {
  if (!ok) fail(400, '插件字段无效：' + key)
}
function string(v, key, max, pattern) {
  check(typeof v === 'string' && v.trim() && v.length <= max && (!pattern || pattern.test(v)), key)
  return v
}
function path(v) {
  string(v, 'entry', 120)
  check(!v.includes('..') && !/[\\\0\r\n]/.test(v) && !/^[a-z]:/i.test(v) &&
    v.split('/').every(part => part && part !== '.'), '入口路径')
  return v
}
function choices(list, allowed, key) {
  check(Array.isArray(list) && new Set(list).size === list.length &&
    [...list].every(x => allowed.includes(x)), key)
  return [...list]
}

function clean(rule, v, key) {
  if (rule.type === 'object') return cleanObject(rule, v)
  if (rule.type === 'array') {
    check(Array.isArray(v), key)
    return v.map(item => clean(rule.items, item, key))
  }
  check(rule.type === 'integer' ? Number.isInteger(v) :
    rule.type === 'number' ? Number.isFinite(v) : typeof v === rule.type, key)
  if (rule.enum) check(rule.enum.includes(v), key)
  if (typeof v === 'number') check(v >= (rule.minimum ?? -Infinity) && v <= (rule.maximum ?? Infinity), key)
  if (typeof v === 'string') check(v.length <= (rule.maxLength ?? Infinity), key)
  return v
}
function cleanObject(schema, value) {
  check(plain(value), '配置')
  const result = []
  for (const [key, rule] of Object.entries(schema.properties)) {
    if (Object.hasOwn(value, key)) result.push([key, clean(rule, value[key], key)])
    else if (Object.hasOwn(rule, 'default')) result.push([key, clean(rule, rule.default, key)])
  }
  return Object.fromEntries(result)
}
function schemaRule(rule, key, item = false, depth = 0) {
  check(depth < 24 && plain(rule), key)
  const { type, minimum, maximum, maxLength } = rule
  for (const field of ['title', 'description'])
    if (field in rule) check(typeof rule[field] === 'string', key)
  if ('minimum' in rule) check(Number.isFinite(minimum), key)
  if ('maximum' in rule) check(Number.isFinite(maximum), key)
  check(!(minimum > maximum), key)
  if ('maxLength' in rule) check(Number.isInteger(maxLength) && maxLength >= 0, key)
  if (item && type === 'object') {
    check(plain(rule.properties), key)
    for (const [k, r] of Object.entries(rule.properties)) schemaRule(r, k, false, depth + 1)
  } else if (!item && type === 'array') {
    schemaRule(rule.items, key, true, depth + 1)
  } else check(['string', 'number', 'integer', 'boolean'].includes(type), key)
  if ('enum' in rule) {
    check(Array.isArray(rule.enum) && rule.enum.length && !['array','object'].includes(type), key)
    for (const v of rule.enum) clean(rule, v, key)
  }
  if ('default' in rule) clean(rule, rule.default, key)
}
export function validateConfig(schema, value) {
  check(plain(schema) && schema.type === 'object' && plain(schema.properties), 'configSchema')
  for (const [key, rule] of Object.entries(schema.properties)) schemaRule(rule, key)
  return cleanObject(schema, value ?? {})
}
export const defaultConfig = schema => validateConfig(schema, {})

function cleanLimits(raw) {
  if (raw === undefined) return undefined
  check(plain(raw), 'limits')
  const out = {}
  if ('memoryMB' in raw) {
    check(Number.isInteger(raw.memoryMB) && raw.memoryMB >= 64 && raw.memoryMB <= 2048, 'limits.memoryMB')
    out.memoryMB = raw.memoryMB
  }
  if ('cpuQuota' in raw) {
    check(Number.isInteger(raw.cpuQuota) && raw.cpuQuota >= 10 && raw.cpuQuota <= 400, 'limits.cpuQuota')
    out.cpuQuota = raw.cpuQuota
  }
  if ('tasksMax' in raw) {
    check(Number.isInteger(raw.tasksMax) && raw.tasksMax >= 16 && raw.tasksMax <= 512, 'limits.tasksMax')
    out.tasksMax = raw.tasksMax
  }
  if ('rateLimit' in raw) {
    check(plain(raw.rateLimit), 'limits.rateLimit')
    const rl = {}
    if ('burst' in raw.rateLimit) {
      check(Number.isInteger(raw.rateLimit.burst) && raw.rateLimit.burst >= 1 && raw.rateLimit.burst <= 60, 'limits.rateLimit.burst')
      rl.burst = raw.rateLimit.burst
    }
    if ('refillMs' in raw.rateLimit) {
      check(Number.isInteger(raw.rateLimit.refillMs) && raw.rateLimit.refillMs >= 100 && raw.rateLimit.refillMs <= 60000, 'limits.rateLimit.refillMs')
      rl.refillMs = raw.rateLimit.refillMs
    }
    out.rateLimit = rl
  }
  return out
}

const semver = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
export function validateManifest(raw, panelVersion = version) {
  check(plain(raw), '清单')
  const { id, name, author, description = '', entry, pages = [], configSchema, minPanelVersion, syncPanelConfig } = raw
  string(id, 'id', 40, pluginIdPattern)
  string(name, 'name', 60)
  string(author, 'author', 60)
  string(raw.version, 'version', Infinity, semver)
  check(typeof description === 'string' && description.length <= 300, 'description')
  const runtime = raw.runtime === 'javascript' ? 'js' : raw.runtime
  check(['js','python'].includes(runtime), 'runtime')
  path(entry)
  const types = choices(raw.types, ['bot','panel'], 'types')
  check(types.length, 'types')
  const { events = [], permissions = [] } = raw
  choices(events, EVENTS, 'events')
  choices(permissions, Object.keys(PERMISSIONS), 'permissions')
  check(Array.isArray(pages) && (!pages.length || types.includes('panel') &&
    permissions.includes('panel.page')), '页面需要 panel 类型及 panel.page 权限')
  const normalized = pages.map(p => {
    check(plain(p), '页面')
    string(p.id, '页面 id', 40, pluginIdPattern)
    string(p.title, '页面标题', 40)
    check(path(p.entry).endsWith('.html'), '页面入口')
    check(!('icon' in p) || typeof p.icon === 'string', '页面图标')
    return { id: p.id, title: p.title, entry: p.entry, ...('icon' in p && { icon: p.icon }) }
  })
  check(new Set(normalized.map(p => p.id)).size === pages.length, '页面 id 重复')
  if (minPanelVersion !== undefined) {
    string(minPanelVersion, 'minPanelVersion', Infinity, semver)
    if (compareSemver(panelVersion, minPanelVersion) < 0) fail(400, '需要面板版本 ' + minPanelVersion)
  }
  const pythonDependencies = raw.pythonDependencies
  if (pythonDependencies !== undefined)
    check(Array.isArray(pythonDependencies) && pythonDependencies.length <= 100 &&
      pythonDependencies.every(x => typeof x === 'string' && x.trim() && x.length <= 200), 'pythonDependencies')
  const limits = cleanLimits(raw.limits)
  defaultConfig(configSchema)
  let sync
  if (syncPanelConfig !== undefined) {
    check(plain(syncPanelConfig), 'syncPanelConfig')
    string(syncPanelConfig.action, 'syncPanelConfig.action', 100)
    check(plain(syncPanelConfig.fields) && Object.keys(syncPanelConfig.fields).length <= 50, 'syncPanelConfig.fields')
    const fields = []
    for (const [key, source] of Object.entries(syncPanelConfig.fields)) {
      check(Object.hasOwn(configSchema.properties, key), 'syncPanelConfig.fields.' + key)
      string(source, 'syncPanelConfig.fields.' + key, 120)
      const parts = source.split('.')
      check(parts.every(x => /^[A-Za-z0-9_-]+$/.test(x) && !['__proto__','constructor','prototype'].includes(x)),
        'syncPanelConfig.fields.' + key)
      fields.push([key, source])
    }
    sync = { action: syncPanelConfig.action, fields: Object.fromEntries(fields) }
  }
  return structuredClone({ id, name, version: raw.version, author, description, runtime,
    entry, types, events, permissions, pages: normalized, configSchema, minPanelVersion,
    ...(limits !== undefined && { limits }),
    ...(pythonDependencies !== undefined && { pythonDependencies }),
    ...(sync !== undefined && { syncPanelConfig: sync }) })
}
