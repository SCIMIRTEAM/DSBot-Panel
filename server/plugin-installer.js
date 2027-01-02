import fs from 'node:fs'
import { resolve, join, sep } from 'node:path'
import { inflateRawSync, crc32 } from 'node:zlib'
import { randomBytes, createHash } from 'node:crypto'
import dns from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import https from 'node:https'
import { dir, pluginIdPattern, fail } from './config.js'
import { settings } from './store.js'
import { run } from './helper-client.js'
import { getPlugin, registerInstalled, accountList, stopPlugin, startPlugin } from './plugin-manager.js'
import { validateManifest, validateConfig, PERMISSIONS, compareSemver } from './plugin-manifest.js'

const MB = 1024 ** 2
function check(value, message = 'ZIP 文件无效') {
  if (!value) fail(400, message)
}

export function extractZipSafe(buffer, destDir, options = {}) {
  const b = buffer
  check(Buffer.isBuffer(b) && b.length >= 22 && b.length <= 10 * MB)
  const u16 = i => b.readUInt16LE(i)
  const u32 = i => b.readUInt32LE(i)
  let end = b.length - 22
  const min = Math.max(0, end - 65535)
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== b.length)) end--
  check(end >= min && !u32(end + 4))
  const count = u16(end + 10)
  let pos = u32(end + 16), total = 0
  const central = pos
  check(count && count <= 300 && count === u16(end + 8) && pos + u32(end + 12) === end)
  const entries = [], names = new Set()
  for (let i = 0; i < count; i++) {
    check(pos + 46 <= end && u32(pos) === 0x02014b50)
    const method = u16(pos + 10), size = u32(pos + 24), compressed = u32(pos + 20)
    const len = u16(pos + 28), local = u32(pos + 42)
    const mode = u16(pos + 40) & 0o170000
    total += size
    check(total <= Math.min(20 * MB, options.maxUncompressedSize ?? Infinity))
    check([0, 8].includes(method) && !(u16(pos + 8) & 0x41) && !u16(pos + 34))
    check([0, 0o040000, 0o100000].includes(mode))
    check(local + 30 <= central && u32(local) === 0x04034b50 &&
      u16(local + 6) === u16(pos + 8) && u16(local + 8) === method && u16(local + 26) === len)
    const start = local + 30 + len + u16(local + 28)
    check(start + compressed <= central && pos + 46 + len <= end)
    const raw = b.subarray(pos + 46, pos + 46 + len)
    check(raw.equals(b.subarray(local + 30, local + 30 + len)))
    const name = raw.toString()
    check(!/[\\\0\uFFFD]/.test(name) && !name.startsWith('/'))
    const parts = name.split('/').filter(x => x && x !== '.')
    check(raw.length <= 4095 && parts.length && parts.every(x => Buffer.byteLength(x) <= 255 && x !== '..' && !/^[a-z]:/i.test(x)))
    const path = parts.join('/')
    check(!names.has(path))
    names.add(path)
    const directory = name.endsWith('/')
    check(!directory || !size)
    entries.push({ path, directory, start, compressed, method, size, crc: u32(pos + 16) })
    pos += 46 + len + u16(pos + 30) + u16(pos + 32)
  }
  check(pos === end)
  const prefix = entries[0].path.split('/')[0] + '/'
  const strip = names.has(prefix + 'manifest.json') &&
    entries.every(e => e.path.startsWith(prefix) || (e.directory && e.path + '/' === prefix))
  // Reject file/directory conflicts before writing any entries.
  const files = new Set(entries.filter(e => !e.directory).map(e => e.path))
  for (const { path } of entries) {
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1))
      check(!files.has(path.slice(0, i)))
  }
  const root = resolve(destDir)
  fs.mkdirSync(root, { recursive: true })
  check(fs.lstatSync(root).isDirectory())
  for (const e of entries) {
    const path = strip ? e.path.slice(prefix.length) : e.path
    if (!path) continue
    const file = resolve(root, path)
    check(file.startsWith(root + sep))
    let parent = root
    for (const part of path.split('/').slice(0, e.directory ? undefined : -1)) {
      parent = join(parent, part)
      if (!fs.existsSync(parent)) fs.mkdirSync(parent)
      check(fs.lstatSync(parent).isDirectory())
    }
    if (e.directory) continue
    let bytes = b.subarray(e.start, e.start + e.compressed)
    if (e.method === 8) {
      try { bytes = inflateRawSync(bytes, { maxOutputLength: Math.max(1, e.size) }) }
      catch { fail(400, 'ZIP 解压失败') }
    }
    check(bytes.length === e.size && crc32(bytes) === e.crc)
    check(!fs.existsSync(file))
    fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 })
  }
}

const githubMirrors = new Map([
  ['gh-proxy.com', 'https://gh-proxy.com/'],
  ['ghproxy.net', 'https://ghproxy.net/'],
])

// DSBOT_PLUGIN_GITHUB_MIRRORS: comma-separated known mirror hosts, or none.
// "direct" may be included to change the position of the direct GitHub download.
export function githubRoutes(value = process.env.DSBOT_PLUGIN_GITHUB_MIRRORS) {
  if (value === undefined) return ['direct', ...githubMirrors.keys()]
  const text = value.trim()
  if (!text || text === 'none') return ['direct']
  const routes = []
  for (const item of text.split(',').map(x => x.trim())) {
    let name = item === 'direct' ? 'direct' : undefined
    for (const [host, prefix] of githubMirrors) {
      if (item === host || item === prefix || item === prefix.slice(0, -1)) name = host
    }
    check(name, 'DSBOT_PLUGIN_GITHUB_MIRRORS 配置无效：只支持 gh-proxy.com、ghproxy.net、direct 或 none')
    if (!routes.includes(name)) routes.push(name)
  }
  if (!routes.includes('direct')) routes.unshift('direct')
  return routes
}


// Accept common ways of copying a repository address, while keeping the same host restrictions.
function normalizeGitHubUrl(url) {
  check(typeof url === 'string', 'GitHub 地址无效：请填写仓库地址，例如 https://github.com/SCIMIRTEAM/future-bot')
  let s = url.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim()
  check(s, 'GitHub 地址无效：地址不能为空，请填写例如 https://github.com/SCIMIRTEAM/future-bot')
  const md = s.match(/^\[[^\]]*\]\((https?:\/\/[^)\s]+)\)$/)
  if (md) s = md[1]
  s = s.replace(/^[\x60<"'“「]+|[\x60>"'”」]+$/g, '').trim()
  s = s.replace(/^git\s+clone\s+(?:--\S+\s+)*/, '')
  check(!/\s/.test(s), 'GitHub 地址无效：地址中间不能包含空格或换行')

  const ssh = s.match(/^(?:git@github\.com:|ssh:\/\/git@github\.com\/)(.+)$/)
  if (ssh) s = 'https://github.com/' + ssh[1]

  if (/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/[\w.-]{1,100}\/?$/.test(s) &&
      !/^(?:github\.com|www\.github\.com|gh-proxy\.com|ghproxy\.net|cdn\.jsdelivr\.net)\//i.test(s))
    s = 'https://github.com/' + s

  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    if (/^[^/]+\.[^/]+\//.test(s)) s = 'https://' + s
    else fail(400, 'GitHub 地址无效：无法识别地址格式，请填写 https://github.com/用户名/仓库名')
  }

  const scheme = s.match(/^([a-z][a-z0-9+.-]*):\/\//i)
  check(scheme && /^https$/i.test(scheme[1]), 'GitHub 地址无效：只支持 HTTPS 地址，请把地址改为 https:// 开头')
  let rest = s.slice(scheme[0].length)
  const slash = rest.indexOf('/')
  check(slash > 0, 'GitHub 地址无效：缺少用户名和仓库名，请填写 https://github.com/用户名/仓库名')
  let host = rest.slice(0, slash).toLowerCase()
  let path = rest.slice(slash)
  check(!host.includes('@'), 'GitHub 地址无效：地址中不能包含用户名或密码')

  const known = ['github.com', 'www.github.com', 'gh-proxy.com', 'ghproxy.net', 'cdn.jsdelivr.net']
  check(known.includes(host), 'GitHub 地址无效：不支持网站 ' + host.slice(0, 100) + '，只支持 github.com、gh-proxy.com、ghproxy.net 和 cdn.jsdelivr.net')

  // Browser addresses can contain sharing fragments or repository display tabs.
  path = path.replace(/#(?:readme|readme-ov-file)$/i, '')
  path = path.replace(/\?tab=(?:readme|readme-ov-file)$/i, '')
  check(!/[?#]/.test(path), 'GitHub 地址无效：请去掉地址中 ? 或 # 后面的内容，只保留仓库地址')

  const fixInner = value => {
    let v = value
    v = v.replace(/^https:\/\/(?:www\.)?github\.com\//i, 'https://github.com/')
    v = v.replace(/^(?:www\.)?github\.com\//i, 'https://github.com/')
    const repo = v.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)(.*)$/)
    if (!repo) {
      if (/^https:\/\/github\.com\/[^/]+\/?$/.test(v))
        fail(400, 'GitHub 地址无效：缺少仓库名，请填写 https://github.com/用户名/仓库名')
      fail(400, 'GitHub 地址无效：镜像地址后面需要接 github.com 的仓库地址，例如 https://gh-proxy.com/https://github.com/用户名/仓库名')
    }
    let name = repo[2].replace(/\.git$/i, '')
    let suffix = repo[3]
    const blob = suffix.match(/^\/(?:blob|raw)\/([\w.-]{1,128})\/.+$/)
    if (blob) suffix = '/tree/' + blob[1]
    return 'https://github.com/' + repo[1] + '/' + name + suffix
  }

  if (host === 'www.github.com') host = 'github.com'
  if (host === 'github.com') return fixInner('https://github.com' + path)
  if (host === 'gh-proxy.com' || host === 'ghproxy.net')
    return 'https://' + host + '/' + fixInner(path.slice(1))
  return 'https://' + host + path.replace(/^(\/gh\/[^/]+\/[^/@]+)\.git(?=@|\/|$)/i, '$1')
}
function parseStrictGitHubUrl(url) {
  check(typeof url === 'string', 'GitHub 地址无效：仓库名、分支或路径格式不正确，请填写 https://github.com/用户名/仓库名')
  let inner = url
  for (const prefix of githubMirrors.values()) {
    if (url.startsWith(prefix)) {
      inner = url.slice(prefix.length)
      break
    }
  }
  const valid = x => !x || (!x.includes('..') && x !== '.')
  const jsd = inner === url && url.match(/^https:\/\/cdn\.jsdelivr\.net\/gh\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([\w.-]{1,100})(?:@([\w.-]{1,128}))?(?:\/(.*))?$/)
  if (jsd) {
    const [, owner, repo, ref, rest] = jsd
    const parts = rest === undefined || rest === '' ? [] : rest.replace(/\/$/, '').split('/')
    check([owner, repo, ref, ...parts].every(valid) &&
      parts.every(x => /^[\w.-]{1,255}$/.test(x)), 'GitHub 地址无效：仓库名、分支或路径格式不正确，请填写 https://github.com/用户名/仓库名')
    return { owner, repo, ref }
  }
  const match = inner.match(/^https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([\w.-]{1,100})(?:\/(?:tree|releases\/tag)\/([\w.-]{1,128}))?\/?$/)
  if (match) {
    check(match.slice(1).every(valid), 'GitHub 地址无效：仓库名、分支或路径格式不正确，请填写 https://github.com/用户名/仓库名')
    const [, owner, repo, ref] = match
    return { owner, repo, ref }
  }
  const archive = inner.match(/^https:\/\/github\.com\/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([\w.-]{1,100})\/(?:archive\/(?:refs\/(heads|tags)\/)?([\w.-]{1,128}?)\.zip|zipball(?:\/([\w.-]{1,128}))?)\/?$/)
  check(archive && archive.slice(1).every(valid), 'GitHub 地址无效：仓库名、分支或路径格式不正确，请填写 https://github.com/用户名/仓库名')
  const [, owner, repo, kind, name, zipball] = archive
  const ref = kind ? 'refs/' + kind + '/' + name : (name || zipball)
  return { owner, repo, ref }
}

export function parseGitHubUrl(url) {
  return parseStrictGitHubUrl(normalizeGitHubUrl(url))
}

const blocked = new BlockList()
for (const range of ['0.0.0.0/8','10.0.0.0/8','127.0.0.0/8','100.64.0.0/10',
  '169.254.0.0/16','172.16.0.0/12','192.168.0.0/16','224.0.0.0/3',
  '::/96','64:ff9b::/96','fc00::/7','fe80::/10','ff00::/8']) {
  const [ip, bits] = range.split('/')
  blocked.addSubnet(ip, Number(bits), isIP(ip) === 6 ? 'ipv6' : 'ipv4')
}
function publicIP(address) {
  return !blocked.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
}
function secureUrl(value) {
  check(typeof value === 'string' && /^https:\/\//i.test(value) && URL.canParse(value), '需要 HTTPS 地址')
  const url = new URL(value)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  check(!url.username && !url.password && !host.includes('%') && (!isIP(host) || publicIP(host)), '地址无效')
  return url
}
// Pin the connection to a checked DNS answer. HTTPS still verifies the original hostname.
function safeLookup(host, options, callback) {
  dns.lookup(host, { all: true }).then(records => {
    if (!records.length || records.some(r => !publicIP(r.address))) return callback(Error('地址无效'))
    if (options.all) callback(null, records)
    else callback(null, records[0].address, records[0].family)
  }, callback)
}
async function download(value, { github = false, index = false, signal = AbortSignal.timeout(index ? 10000 : 20000) } = {}) {
  const limit = index ? MB : 10 * MB
  for (let redirects = 0; redirects <= 3; redirects++) {
    const url = secureUrl(value)
    if (github) check(['github.com','codeload.github.com','objects.githubusercontent.com','gh-proxy.com','ghproxy.net','cdn.jsdelivr.net'].includes(url.host))
    try {
      const res = await new Promise((resolve, reject) =>
        https.get(url, { agent: false, lookup: safeLookup, signal }, resolve).on('error', reject))
      if (res.statusCode !== 200) {
        res.destroy()
        if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
          value = new URL(res.headers.location, url).href
          continue
        }
        fail(res.statusCode === 404 ? 404 : 502, res.statusCode === 404 ? '下载失败：找不到仓库或分支（HTTP 404），请确认仓库是公开的，并且仓库名和分支名正确' : '下载失败：服务器返回 HTTP ' + res.statusCode)
      }
      const chunks = []
      let length = 0
      for await (const chunk of res) {
        length += chunk.length
        if (length > limit) fail(413, '下载文件过大')
        chunks.push(chunk)
      }
      return Buffer.concat(chunks)
    } catch (err) {
      if (err.status) throw err
      fail(502, '下载失败或地址不可访问')
    }
  }
  fail(400, '重定向过多')
}

function json(bytes) {
  try { return JSON.parse(bytes.toString()) }
  catch { fail(400, 'JSON 无效') }
}
function packageInfo(root) {
  function file(path) {
    const full = resolve(root, path)
    check(fs.lstatSync(full, { throwIfNoEntry: false })?.isFile() &&
      fs.realpathSync(full) === full && full.startsWith(resolve(root) + sep), '插件文件无效：' + path)
    return full
  }
  const manifest = validateManifest(json(fs.readFileSync(file('manifest.json'))))
  file(manifest.entry)
  for (const page of manifest.pages) file(page.entry)
  const readme = fs.existsSync(join(root, 'README.md')) ? fs.readFileSync(file('README.md'), 'utf8') : ''
  return { manifest, readme }
}
function installed(id) {
  try { return getPlugin(id) }
  catch (err) { if (err.status !== 404) throw err }
}
export const permissionsFor = manifest => manifest.permissions.map(id => ({ id, ...PERMISSIONS[id] }))
// Older panels saved 'builtin'; those settings now show an empty market.
export function emptyIndex() {
  return { version: 1, plugins: [] }
}
export function validateMarketUrl(url) {
  check(typeof url === 'string', '市场地址无效')
  if (!url || url === 'builtin' || url.startsWith('builtin:')) return true
  secureUrl(url)
  return false
}
export async function market(marketUrl = settings().marketUrl) {
  const isBuiltin = validateMarketUrl(marketUrl)
  const index = isBuiltin ? emptyIndex() : json(await download(marketUrl, { index: true }))
  check(index?.version && Array.isArray(index.plugins), '市场索引无效')
  const plugins = index.plugins.map(item => {
    const id = item?.id ?? item?.manifest?.id
    const version = item?.version ?? item?.manifest?.version
    check(typeof id === 'string' && pluginIdPattern.test(id) && typeof version === 'string' &&
      /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version), '市场插件无效')
    const installedVersion = installed(id)?.manifest.version ?? null
    return { ...item, id, version, installed: !!installedVersion, installedVersion,
      updateAvailable: !!installedVersion && compareSemver(version, installedVersion) > 0 }
  })
  return { marketUrl, isBuiltin, plugins }
}
export async function testMarketUrl(url) {
  return { ok: true, count: (await market(url)).plugins.length }
}

const staging = join(dir, 'plugin-staging')
const stages = new Map(), installing = new Set()
const lifetime = 15 * 60 * 1000
fs.mkdirSync(staging, { recursive: true, mode: 0o700 })
const remove = path => fs.rmSync(path, { recursive: true, force: true })
// Confirmation metadata is process-local, so orphaned stages cannot be resumed.
for (const name of fs.readdirSync(staging)) {
  if (/^[a-z0-9_-]{8,48}$/.test(name)) remove(join(staging, name))
}
function inspect(source, populate, expected) {
  const stageId = randomBytes(16).toString('hex')
  const root = join(staging, stageId)
  fs.mkdirSync(root, { mode: 0o700 })
  try {
    populate(root)
    const { manifest, readme } = packageInfo(root)
    if (expected) check(manifest.id === expected.id && manifest.version === expected.version, '市场清单不匹配')
    const existingVersion = installed(manifest.id)?.manifest.version ?? null
    const timer = setTimeout(() => {
      stages.delete(stageId)
      remove(root)
    }, lifetime).unref()
    stages.set(stageId, { manifest, source, root, timer, expires: Date.now() + lifetime })
    return { stageId, manifest, source, permissions: permissionsFor(manifest), existingVersion,
      isUpdate: !!existingVersion, readme }
  } catch (err) {
    remove(root)
    throw err
  }
}
export function inspectZipBuffer(buffer, filename = 'plugin.zip') {
  return inspect({ type: 'upload', filename }, root => extractZipSafe(buffer, root))
}
export async function inspectGitHub(url) {
  const { owner, repo, ref } = parseGitHubUrl(url)
  const base = 'https://codeload.github.com/' + owner + '/' + repo + '/zip/'
  let lastError
  for (const route of githubRoutes()) {
    const signal = AbortSignal.timeout(20000)
    const options = { github: true, signal }
    const downloadBranch = async branch => {
      const direct = base + branch
      const urls = [route === 'direct' ? direct : githubMirrors.get(route) + direct]
      // ghproxy.net does not proxy codeload.github.com, but serves the equivalent archive URL.
      if (route === 'ghproxy.net')
        urls.push(githubMirrors.get(route) + 'https://github.com/' + owner + '/' + repo + '/archive/' + branch + '.zip')
      let error
      for (const target of urls) {
        try {
          const bytes = await download(target, options)
          if (bytes.length < 4 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) fail(502, '下载内容不是 ZIP 文件')
          return bytes
        } catch (err) {
          error = err
          if (err.status === 413 || signal.aborted) break
        }
      }
      throw error
    }
    let branch = ref || 'refs/heads/main', buffer
    try {
      try { buffer = await downloadBranch(branch) }
      catch (err) {
        if (ref || err.status !== 404) throw err
        branch = 'refs/heads/master'
        buffer = await downloadBranch(branch)
      }
    } catch (err) {
      lastError = err
      if (err.status === 413) throw err
      continue
    }
    return inspect({ type: 'github', url, ref: branch }, root => extractZipSafe(buffer, root))
  }
  throw lastError
}

export async function inspectMarket(id) {
  const { plugins, isBuiltin, marketUrl } = await market()
  const item = plugins.find(p => p.id === id)
  if (!item) fail(404, '市场插件不存在')
  if (isBuiltin) fail(404, '市场插件不存在')
  check(typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(item.sha256), '市场摘要无效')
  const buffer = await download(item.downloadUrl)
  check(createHash('sha256').update(buffer).digest('hex') === item.sha256.toLowerCase(), '市场摘要不匹配')
  return inspect({ type: 'market', id, marketUrl, sha256: item.sha256 },
    root => extractZipSafe(buffer, root), item)
}
const installJobs = new Map()
export function installProgress(stageId) {
  return installJobs.get(stageId) || { steps: [], status: 'waiting' }
}

export async function commitInstall({ stageId, accounts, enable }) {
  check(enable === undefined || typeof enable === 'boolean', '启用状态无效')
  const stage = stages.get(stageId)
  check(stage && stage.expires > Date.now(), '暂存已过期或不存在')
  const { manifest, source, root, timer } = stage
  const { id, configSchema } = manifest
  if (installing.has(id)) fail(409, '正在安装')
  const old = installed(id)
  const selected = accountList(accounts === undefined ? old?.accounts ?? [] : accounts)
  const config = validateConfig(configSchema, old?.config ?? {})
  installing.add(id)
  stages.delete(stageId)
  clearTimeout(timer)
  try {
    if (old?.enabled) await stopPlugin(id)
    const progress = { steps: [], status: 'running' }
    if (installJobs.size >= 20) installJobs.delete(installJobs.keys().next().value)
    installJobs.set(stageId, progress)
    try {
      await run(['plugin-install', id, stageId], '', step => {
        progress.steps.push(step)
        if (progress.steps.length > 50) progress.steps.shift()
        if (step.detail) console.log('插件 ' + id + '：' + step.detail)
      })
      progress.status = 'success'
    }
    catch (err) {
      progress.status = 'failed'
      progress.steps.push({ step: '安装失败', status: 'failed', detail: err.message })
      if (old?.enabled) await startPlugin(id)
      throw err
    }
    return await registerInstalled(manifest, { source, accounts: selected, config,
      replace: !!old, enable: enable !== false })
  } finally {
    installing.delete(id)
    remove(root)
  }
}
