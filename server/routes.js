import os from 'node:os'
import { statfsSync } from 'node:fs'
import { auth, token } from './auth.js'
import { accounts, settings, commit, save, history, clear, append } from './store.js'
import { version, dir, fail, qqPattern } from './config.js'
import { run } from './helper-client.js'
import { generateToml, reserved, allocate } from './toml.js'
import { call, inspect, subscribe } from './napuketto-api.js'
import { pluginText } from './plugin-pages.js'
import { validateConfig } from './plugin-manifest.js'
import { listPlugins, pluginStatus, getPlugin, setPluginEnabled, setPluginAccounts, updatePluginConfig,
  restartPlugin, uninstallPlugin, queryPluginPage } from './plugin-manager.js'
import { validateMarketUrl, testMarketUrl, market, emptyIndex, inspectZipBuffer,
  inspectGitHub, inspectMarket, commitInstall, installProgress, permissionsFor } from './plugin-installer.js'
import { streamPlugin, tailPluginLogs, stream } from './logs.js'

const jobs = new Map(),
  cooldown = new Map()
let writing = false
const activeJob = () => [...jobs.values()].find((x) => x.status === 'running')
function upgrade(panel = false) {
  if (activeJob()) fail(409, '正在升级')
  const job = { jobId: token(), steps: [], status: 'running', panel }
  if (jobs.size >= 20) jobs.delete(jobs.keys().next().value)
  jobs.set(job.jobId, job)
  run([panel ? 'panel-upgrade-run' : 'upgrade-run'], '', (step) => job.steps.push(step)).then(
    () => (job.status = 'success'),
    (error) => {
      if (!job.steps.some((x) => x.status === 'failed'))
        job.steps.push({ step: '升级失败', status: 'failed', detail: error.message })
      job.status = 'failed'
    },
  )
  return { jobId: job.jobId }
}
function cpu() {
  return os
    .cpus()
    .reduce(
      ([idle, total], c) => [
        idle + c.times.idle,
        total + Object.values(c.times).reduce((a, b) => a + b, 0),
      ],
      [0, 0],
    )
}
let previous = cpu()
function resources() {
  const [idle, total] = cpu(),
    fs = statfsSync(dir)
  const usage = 1 - (idle - previous[0]) / Math.max(1, total - previous[1])
  previous = [idle, total]
  return [
    usage,
    1 - os.freemem() / os.totalmem(),
    1 - fs.bavail / fs.blocks,
  ].map((n) => Math.round(n * 100))
}
export async function routes(req, res, url, b) {
  const path = url.pathname.slice(4),
    key = req.method + ' ' + path
  if (key === 'GET /health') return { ok: true, version }
  const result = auth(req, res, key, b)
  if (result) return result
  if (key === 'GET /settings') return settings()
  if (key === 'PUT /settings') {
    validateMarketUrl(b.marketUrl)
    save('settings', { marketUrl: b.marketUrl })
    return settings()
  }
  if (key === 'POST /settings/test-market') return testMarketUrl(b.marketUrl)
  if (key === 'GET /plugins/market') return market()
  if (key === 'GET /plugins/market-index.json') return emptyIndex()
  if (key === 'POST /plugins/inspect-upload')
    return inspectZipBuffer(b, req.headers['x-filename'] || url.searchParams.get('filename') || 'plugin.zip')
  if (key === 'POST /plugins/inspect') {
    if (b.source === 'github') return inspectGitHub(b.url)
    if (b.source === 'market') return inspectMarket(b.id)
    fail(400, '插件来源无效')
  }
  if (key === 'POST /plugins/install') return commitInstall(b)
  if (key === 'GET /plugins') return (await listPlugins()).map(pluginView)
  const progress = key.match(/^GET \/plugins\/install-progress\/([a-zA-Z0-9_-]+)$/)
  if (progress) return installProgress(progress[1])
  const pluginPath = path.match(/^\/plugins\/([a-z0-9][a-z0-9-]{1,39})(\/.*)?$/)
  if (pluginPath) {
    const [, id, action = ''] = pluginPath
    const current = getPlugin(id)
    switch (req.method + action) {
      case 'GET': {
        let readme = ''
        try { readme = pluginText(id, 'README.md') }
        catch (e) { if (e.status !== 404) throw e }
        return { ...pluginView(await pluginStatus(id)), readme }
      }
      case 'PATCH':
        if ('enabled' in b && typeof b.enabled !== 'boolean') fail(400, '启用状态无效')
        if ('config' in b) validateConfig(current.manifest.configSchema, b.config)
        if ('accounts' in b) setPluginAccounts(id, b.accounts)
        if ('config' in b) updatePluginConfig(id, b.config)
        if ('enabled' in b) await setPluginEnabled(id, b.enabled)
        return pluginView(getPlugin(id))
      case 'POST/restart':
        if (!current.enabled) fail(409, '插件未启用')
        await restartPlugin(id)
        return { ok: true }
      case 'DELETE':
        await uninstallPlugin(id)
        return { ok: true }
      case 'GET/logs':
        if (req.headers.accept?.includes('text/event-stream') || url.searchParams.get('stream') === '1')
          return streamPlugin(req, res, id)
        return tailPluginLogs(id)
      case 'POST/page-query':
        return queryPluginPage(id, b.action, b.params)
    }
  }

  if (key === 'GET /logs/stream') return stream(req, res, url.searchParams)
  if (key === 'GET /versions')
    return { ...(await run(['check-stub'])), jobId: activeJob()?.jobId, panelJob: !!activeJob()?.panel }
  if (key === 'POST /versions/check') return run(['upgrade-check'])
  if (key === 'POST /versions/panel-check') return run(['panel-upgrade-check'])
  if (key.startsWith('GET /versions/upgrade/'))
    return (
      jobs.get(path.slice('/versions/upgrade/'.length)) ||
      fail(404, '任务不存在')
    )
  if (key === 'GET /accounts') {
    const summary = {
      total: accounts.length,
      online: 0,
      offline: 0,
      error: 0,
      waiting: 0,
    }
    const list = await Promise.all(
      accounts.map(async (a) => {
        try {
          return (await inspect(a)).account
        } catch {
          return { qq: a.qq, remark: a.remark, status: 'error', online: false }
        }
      }),
    )
    for (const a of list) summary[a.status]++
    return { accounts: list, summary, resources: resources() }
  }
  const match = path.match(/^\/accounts\/([1-9]\d{4,10})(\/.*)?$/)
  const qq = match?.[1],
    action = req.method + (match?.[2] || '')
  const a = accounts.find((x) => x.qq === qq)
  const empty = { online: false, groups: [], friends: [] }
  if (action === 'GET/contacts') {
    if (!a || !(await inspect(a)).account.online) return empty
    const [groups, friends] = await Promise.all(
      ['get_group_list', 'get_friend_list'].map((m) => call(a, m)),
    )
    return { online: true, groups, friends }
  }
  if (!a && !['POST /accounts', 'POST /versions/upgrade', 'POST /versions/panel-upgrade'].includes(key))
    fail(404, '账号或接口不存在')
  if (action === 'PATCH') {
    if (Object.keys(b).length !== 1 || typeof b.remark !== 'string')
      fail(400, '请仅提交字符串类型的备注名')
    const remark = b.remark.trim()
    if (remark.length > 16 || /[\x00-\x1f\x7f-\x9f]/.test(b.remark))
      fail(400, '备注名不能超过 16 个字符或包含控制字符')
    // Persist first, then update the object held by in-flight operations.
    save('accounts', accounts.map((x) => (x === a ? { ...a, remark } : x)))
    a.remark = remark
    return { ok: true, qq, remark }
  }
  if (action === 'GET/config') return a.config
  if (action === 'GET/qr')
    return {
      ...(await inspect(a)).qr,
      cooldown: Math.max(
        0,
        Math.ceil(((cooldown.get(qq) || 0) - Date.now()) / 1000),
      ),
    }
  if (action === 'GET/messages') {
    const messages = history(qq)
    return {
      messages,
      conversations: [
        ...new Map(
          [...messages]
            .reverse()
            .map((m) => [m.type + m.id, { type: m.type, id: m.id }]),
        ).values(),
      ],
    }
  }
  if (action === 'POST/messages/send') {
    const { type, id, text } = b
    if (
      !['private', 'group'].includes(type) ||
      !['string', 'number'].includes(typeof id) ||
      !/^[1-9]\d{0,15}$/.test(String(id)) ||
      !Number.isSafeInteger(Number(id)) ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.length > 2000
    )
      fail(400, '收件人或消息无效')
    if (!(await inspect(a)).account.online) fail(409, '账号尚未登录')
    await call(a, 'send_' + type + '_msg', {
      [type === 'group' ? 'group_id' : 'user_id']: Number(id),
      message: text,
      auto_escape: true,
    })
    if (accounts.includes(a))
      append(qq, { type, id: String(id), text, from: '', time: Date.now() })
    return { ok: true }
  }
  if (writing || activeJob()) fail(409, '操作进行中，请稍后再试')
  writing = true
  try {
    if (key === 'POST /versions/upgrade') return upgrade()
    if (key === 'POST /versions/panel-upgrade') return upgrade(true)
    if (key === 'POST /accounts') {
      const { qq, remark = '', autoStart = false } = b
      if (
        typeof qq !== 'string' ||
        !qqPattern.test(qq) ||
        typeof remark !== 'string' ||
        remark.length > 64 ||
        typeof autoStart !== 'boolean'
      )
        fail(400, '账号参数无效')
      if (accounts.some((x) => x.qq === qq)) fail(409, '账号已存在')
      const config = await allocate(accounts)
      await run(['write-account-config', qq], generateToml(qq, config))
      commit([...accounts, { qq, remark, config }])
      subscribe()
      if (autoStart) await run(['service', 'start', qq])
      return { ok: true, qq }
    }
    if (action === 'DELETE') {
      await run([
        'delete-account-config',
        qq,
        ...(url.searchParams.get('purgeData') === '1' ? ['--purge-data'] : []),
      ])
      commit(accounts.filter((x) => x !== a))
      subscribe()
      clear(qq)
      cooldown.delete(qq)
      return { ok: true }
    }
    if (
      action === 'POST/action' &&
      ['start', 'stop', 'restart'].includes(b.action)
    )
      return run(['service', b.action, qq])
    if (action === 'POST/qr/refresh') {
      if (cooldown.get(qq) > Date.now())
        fail(429, '请等待 30 秒后再刷新，每小时最多启动 3 次')
      cooldown.set(qq, Date.now() + 30000)
      await run(['service', 'restart', qq])
      return { ok: true, cooldown: 30 }
    }
    if (action === 'PUT/config') {
      const text = generateToml(
        qq,
        b,
        reserved(accounts.filter((x) => x !== a)),
      )
      const { activeState } = await run(['service', 'status', qq])
      await run(['write-account-config', qq], text)
      try {
        commit(accounts.map((x) => (x === a ? { ...a, config: b } : x)))
      } catch (e) {
        await run(['write-account-config', qq], generateToml(qq, a.config))
        throw e
      }
      subscribe()
      const restarted = ['active', 'activating'].includes(activeState)
      if (restarted) await run(['service', 'restart', qq])
      return { ok: true, restarted }
    }
    fail(400, '操作无效')
  } finally {
    writing = false
  }
}

function pluginView(p) {
  return { ...p.manifest, ...p, permissions: permissionsFor(p.manifest) }
}
