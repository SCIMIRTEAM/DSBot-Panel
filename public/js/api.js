export let csrf = '',
  accounts = [],
  resources = []
export async function request(path, method = 'GET', body, headers = {}) {
  const res = await fetch('/api' + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers, 'X-CSRF-Token': csrf },
    body: headers['Content-Type'] === 'application/zip' ? body : JSON.stringify(body),
  })
  const data = await res.json()
  if (
    res.status === 401 &&
    path !== '/auth/login' &&
    path !== '/settings/password'
  )
    location.hash = '/login'
  if (!res.ok) throw Error(data.error || '请求失败')
  if (data.csrfToken) csrf = data.csrfToken
  return data
}
let remarkRevision = 0
const displayName = (a) => a.remark || a.nickname || 'QQ ' + a.qq
export function accountLabel(qq) {
  const a = accounts.find((x) => x.id === String(qq))
  return a && (a.remark || a.nickname) ? a.name + ' · ' + qq : qq
}
export async function saveRemark(id, value) {
  const { remark } = await request('/accounts/' + id, 'PATCH', { remark: value })
  remarkRevision++
  const a = accounts.find((x) => x.id === id)
  if (a) {
    a.remark = remark
    a.name = displayName(a)
  }
}
export async function load() {
  const revision = remarkRevision
  const result = await request('/accounts')
  if (revision !== remarkRevision) return
  accounts = result.accounts.map((a, i) => ({
    ...a,
    i,
    id: a.qq,
    name: displayName(a),
  }))
  resources = result.resources
}
export function listen(update) {
  const source = new EventSource('/api/logs/stream')
  source.onmessage = (e) => update(JSON.parse(e.data))
  source.onerror = () =>
    request('/auth/me')
      .then((s) => {
        if (!s.authenticated) location.hash = '/login'
      })
      .catch(() => {})
  return () => source.close()
}

const pluginPath = (id) => '/plugins/' + encodeURIComponent(id)
export const listPlugins = () => request('/plugins')
export const getPlugin = (id) => request(pluginPath(id))
export const patchPlugin = (id, body) => request(pluginPath(id), 'PATCH', body)
export const restartPlugin = (id) => request(pluginPath(id) + '/restart', 'POST')
export const uninstallPlugin = (id) => request(pluginPath(id), 'DELETE')
export const getPluginLogs = (id) => request(pluginPath(id) + '/logs')
export const queryPluginPage = (id, action, params) =>
  request(pluginPath(id) + '/page-query', 'POST', { action, params })
export const listMarket = () => request('/plugins/market')
export const inspectPlugin = (body) => request('/plugins/inspect', 'POST', body)
export const inspectPluginUpload = (file) =>
  request('/plugins/inspect-upload', 'POST', file, {
    'Content-Type': 'application/zip',
    'X-Filename': encodeURIComponent(file.name),
  })
export const getPluginInstallProgress = (stageId) =>
  request('/plugins/install-progress/' + encodeURIComponent(stageId))
export const installPlugin = (body) => request('/plugins/install', 'POST', body)
export const getSettings = () => request('/settings')
export const saveSettings = (body) => request('/settings', 'PUT', body)
export const testMarketUrl = (marketUrl) =>
  request('/settings/test-market', 'POST', { marketUrl })
