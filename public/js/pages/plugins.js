import {
  accounts, accountLabel, listPlugins, getPlugin, patchPlugin, restartPlugin,
  uninstallPlugin, getPluginLogs, getPluginInstallProgress, queryPluginPage, listMarket, inspectPlugin,
  inspectPluginUpload, installPlugin,
} from '../api.js'
import { $, btn, icon, esc, toast, options } from '../ui.js'

const enc = encodeURIComponent
const pageLink = (id, page) => '#/plugin-page?id=' + enc(id) + '&page=' + enc(page)
const settingsLink = (id) => '#/plugin?id=' + enc(id)
export function navigation(items, page, params) {
  const link = (href, title, ico, active) =>
    `<a href="${href}" class="${active ? 'active' : ''}">${icon(ico)}${esc(title)}</a>`
  return '<small>插件</small>' +
    link('#/plugins', '插件管理', 'plugins', page === 'plugins' || page === 'plugin') +
    link('#/market', '插件市场', 'market', page === 'market') +
    items.filter(x => x.enabled).map(x => (x.manifest.pages || []).map(p =>
      link(pageLink(x.id, p.id), p.title, p.icon === 'pulse' ? 'pulse' : 'plugins',
        page === 'plugin-page' && params.get('id') === x.id && params.get('page') === p.id)
    ).join('')).join('')
}

function subpage(view, x, pageId) {
  const page = x?.manifest.pages?.find(p => p.id === pageId)
  if (!page || !x.enabled)
    return view('', '', '<article>页面不可用，请在<a href="#/plugins">插件管理</a>中检查启用状态。</article>')
  view('', `<a href="${settingsLink(x.id)}">插件设置</a>`,
    `<iframe sandbox="allow-scripts" title="${esc(page.title)}"></iframe>`)
  $('h1').textContent = page.title
  $('#sub').innerHTML = tags([x.manifest.name])
  const frame = $('iframe')
  let port
  function receive(e) {
    if (e.source !== frame.contentWindow || e.data?.type !== 'dsbot:ready') return
    port?.close()
    const { port1, port2 } = new MessageChannel()
    port = port1
    const theme = {}
    const style = getComputedStyle(document.documentElement)
    for (const key of 'bg sidebar card border text muted accent soft on warn danger log mono'.split(' '))
      theme['--' + key] = style.getPropertyValue('--' + key).trim()
    port1.onmessage = async ({ data: msg }) => {
      if (msg?.type === 'resize')
        frame.style.height = Math.max(360, Number(msg.height) || 520) + 'px'
      if (msg?.type !== 'query') return
      const reply = { type: 'reply', id: msg.id }
      try {
        const result = await queryPluginPage(x.id, msg.action, msg.params)
        port1.postMessage({ ...reply, ok: true, result })
      } catch (err) {
        port1.postMessage({ ...reply, ok: false, error: err.message })
      }
    }
    frame.contentWindow.postMessage({ type: 'dsbot:init', theme }, '*', [port2])
  }
  window.addEventListener('message', receive)
  frame.src = '/plugin-pages/' + enc(x.id) + '/' + enc(pageId)
  return () => {
    window.removeEventListener('message', receive)
    port?.close()
  }
}

function followLogs(id, box) {
  let stream, closed = false
  function append({ time, level, msg }) {
    const line = document.createElement('div')
    line.textContent = [time, level, msg].join(' ')
    if (level === 'ERROR') line.className = 'red'
    box.appendChild(line)
    if (box.childElementCount > 500) box.firstChild.remove()
  }
  getPluginLogs(id).then(rows => {
    if (closed) return
    box.textContent = rows.length ? '' : '暂无日志'
    rows.forEach(append)
    box.scrollTop = box.scrollHeight
  }).catch(err => { box.textContent = err.message }).finally(() => {
    if (closed || !window.EventSource) return
    stream = new EventSource('/api/plugins/' + enc(id) + '/logs?stream=1')
    // journalctl replays its own tail on every connection.
    let replay = true
    stream.onopen = () => { replay = true }
    stream.onmessage = e => {
      const bottom = replay || box.scrollHeight - box.scrollTop <= box.clientHeight + 30
      if (replay) box.textContent = ''
      replay = false
      append(JSON.parse(e.data))
      if (bottom) box.scrollTop = box.scrollHeight
    }
  })
  return () => {
    closed = true
    stream?.close()
  }
}

const toggle = (name, on, label) =>
  `<input type="checkbox" name="${esc(name)}" aria-label="${esc(label)}" ${on ? 'checked' : ''}>`
const tags = arr => '<div class="ptags">' +
  arr.map(t => '<span>' + esc(t) + '</span>').join('') + '</div>'
const labels = m => [
  m.runtime === 'python' ? 'Python' : 'JS',
  ...(Array.isArray(m.types) ? m.types : []).map(t => t === 'panel' ? '面板扩展' : '机器人'),
]
const heading = m => `<div class="phead"><b class="tile c${m.runtime === 'python' ? 1 : 0}">${icon(m.types?.[0] === 'panel' ? 'pulse' : 'bot')}</b>
  <div><h2>${esc(m.name || m.id)}</h2><small>v${esc(m.version)}　·　${esc(m.author || '未知作者')}</small></div></div>`
const status = x => {
  const code = !x.enabled ? 2 : x.status === 'running' ? 0 : 3
  return `<span class="pill s${code}"><i></i>${['运行中', '', '已停用', '出错'][code]}</span>`
}
const permissions = {
  'message.send': ['发送消息', '向已启用账号的群聊或私聊发送消息'],
  'group.read': ['读取群成员', '获取群列表、群信息及群成员列表'],
  'friend.read': ['读取好友', '获取好友列表'],
  network: ['网络访问', '允许插件进程访问外部网络'],
  'panel.page': ['注册面板页面', '在侧边栏注册插件子页面'],
  storage: ['本地存储', '读写插件专属目录中的数据'],
}
function rights(list) {
  const rows = (Array.isArray(list) ? list : []).map(p => {
    const id = typeof p === 'string' ? p : p?.id
    const [label, desc] = Object.prototype.hasOwnProperty.call(permissions, id)
      ? permissions[id] : [id, '请向作者核实用途。']
    const sensitive = p?.sensitive || id === 'message.send' || id === 'network'
    return `<li><b class="${sensitive ? 'sensitive' : ''}">${esc(p?.label || label)}</b><span>${esc(p?.desc || desc)}</span></li>`
  })
  return '<h3>申请权限</h3><ul class="permissions">' + rows.join('') + '</ul>' + (rows.length ? '' : '无')
}
function targets(x) {
  return '<h3>目标账号</h3>' + (accounts.map(a =>
    `<label class="row"><span>${esc(accountLabel(a.id))}</span>${toggle(a.id, x?.accounts.includes(a.id), a.id)}</label>`
  ).join('') || '暂无账号')
}
const selected = root => accounts.filter(a =>
  root.querySelector('[name="' + a.id + '"]')?.checked).map(a => a.id)
const actions = x =>
  (x.enabled && x.manifest.pages?.length ? btn('打开页面', 'open') : '') +
  (x.enabled ? btn('重启', 'restart', 'restart') : '') + btn('卸载', 'remove', '', 'red')
const primary = x => x.updateAvailable ? btn('更新', 'inspect', 'versions', 'soft')
  : x.installed ? btn('已安装', 'settings', 'ok') : btn('安装', 'inspect', 'plus', 'primary')

function card(x, market) {
  const m = x.manifest
  const badges = labels(m)
  if (market && x.updateAvailable) badges.push('可更新')
  const summary = !market && !m.types.includes('bot') && !x.accounts.length
    ? '全部账号' : `启用范围 ${x.accounts?.length || 0} / ${accounts.length} 个账号`
  return `<article class="pcard stack" data-id="${esc(x.id)}">
    <div class="row">${heading(m)}${market ? '' : toggle('power', x.enabled, '启用' + m.name)}</div>
    ${tags(badges)}<div class="muted">${esc(m.description || '')}</div>
    ${market ? '' : `<div class="row">${status(x)}<small>${summary}</small></div>`}
    <div class="pbuttons">${market ? btn('查看详情', 'detail') + primary(x)
      : btn('设置', 'settings') + btn('日志', 'logs') + actions(x)}</div></article>`
}

// Each editor returns a reader scoped to its own controls, including repeated rows.
function editor(root, fields, values) {
  const readers = Object.entries(fields).map(([key, f]) => {
    const value = values[key] ?? f.default
    const title = esc(f.title || key)
    if (f.type === 'array') {
      const group = document.createElement('div')
      group.className = 'stack'
      group.innerHTML = `<div class="row"><h3>${title}</h3>${btn('添加一行', 'add', 'plus')}</div>
        <div class="rule-scroll"><table><thead><tr></tr></thead><tbody></tbody></table></div>`
      root.appendChild(group)
      const columns = f.items.properties || { value: f.items }
      group.querySelector('tr').innerHTML = Object.entries(columns).map(([k, v]) =>
        '<th>' + esc(v.title || k) + '</th>').join('') + '<th>操作</th>'
      const body = group.querySelector('tbody')
      function add(row) {
        const tr = body.insertRow()
        const read = editor(tr, columns, f.items.properties ? row || {} : { value: row })
        tr.readValue = () => f.items.properties ? read() : read().value
        const cell = tr.insertCell()
        cell.innerHTML = btn('删除行', 'delete', 'trash', 'icon red')
        cell.firstChild.onclick = () => tr.remove()
      }
      group.querySelector('button').onclick = () => add()
      for (const row of value || []) add(row)
      return [key, () => Array.from(body.rows, tr => tr.readValue())]
    }
    const bool = f.type === 'boolean'
    const numeric = f.type === 'integer' || f.type === 'number'
    const cell = root.tagName === 'TR' ? root.insertCell() : root
    if (cell !== root) cell.dataset.title = f.title || key
    const label = document.createElement('label')
    if (bool) label.className = 'row'
    label.innerHTML = (cell === root ? title : '') + (bool
      ? toggle(key, value, f.title || key)
      : f.enum ? `<select>${options(f.enum, value)}</select>`
        : `<input type="${numeric ? 'number' : 'text'}" value="${esc(value ?? '')}">`)
    cell.appendChild(label)
    const control = label.lastElementChild
    control.name = key
    control.setAttribute('aria-label', f.title || key)
    if (numeric && !f.enum) {
      control.required = true
      control.step = f.type === 'integer' ? '1' : 'any'
      if (f.minimum != null) control.min = f.minimum
      if (f.maximum != null) control.max = f.maximum
    }
    return [key, () => bool ? control.checked : numeric ? Number(control.value) : control.value]
  })
  return () => Object.fromEntries(readers.map(([key, read]) => [key, read()]))
}

function settings(view, x) {
  const m = x.manifest
  view('配置插件与账号范围', '<a href="#/plugins">← 返回插件列表</a>', `
    <div id="config" class="stack" data-id="${esc(x.id)}">
      <div class="stack">
        <article class="stack">${heading(m)}${tags(labels(m))}${esc(m.description)}</article>
        <article><form class="stack plugin-fields"><h2>插件配置</h2>
          <div class="stack" id="fields"></div><div class="flex end"><button class="primary">保存设置</button></div>
        </form></article>
        <article class="stack"><h2>运行日志</h2><div class="plog">正在读取…</div></article>
      </div>
      <div class="stack controls">
        <article class="stack"><div class="row"><h2>启用与账号</h2><div id="state">${status(x)}</div></div>
          <label class="row">启用插件${toggle('power', x.enabled, '启用插件')}</label>
          ${targets(x)}${m.types.includes('bot') ? '' : '<small>不选择账号时对全部账号生效。</small>'}</article>
        <article class="stack">${rights(m.permissions)}</article>
        <article class="stack"><h2>当前版本 v${esc(m.version)}</h2><div class="pbuttons">${actions(x)}</div></article>
      </div>
    </div>`)
  const read = editor($('#fields'), m.configSchema?.properties || {}, x.config)
  $('#config form').onsubmit = async e => {
    e.preventDefault()
    await patchPlugin(x.id, { config: read() })
    toast('插件设置已保存')
  }
  return followLogs(x.id, $('.plog'))
}

export default async function plugins(view, params, live, { page, installed, refreshPluginNav }) {
  const market = page === 'market'
  const detail = page === 'plugin'
  const id = params.get('id')
  const [initial, data] = await Promise.all([installed,
    market ? listMarket() : detail ? getPlugin(id) : null])
  if (!live()) return
  let items = initial
  const find = id => items.find(x => x.id === id)
  if (page === 'plugin-page') return subpage(view, find(id), params.get('page'))
  const catalog = market ? data.plugins.map(x => ({
    ...x, manifest: { ...x, ...x.manifest, id: x.id, version: x.version },
  })) : []
  let category = '全部', stopLogs, stopModal, revision = 0

  function draw() {
    const q = $('#query')?.value.trim().toLowerCase() || ''
    const list = market ? catalog.filter(({ manifest: m }) =>
      (category === '全部' || labels(m).includes(category)) &&
      [m.name, m.author, m.description, ...labels(m)].join(' ').toLowerCase().includes(q)
    ) : items
    $('#cards').innerHTML = list.map(x => card(x, market)).join('') ||
      (market ? (catalog.length ? '<article>没有匹配的插件</article>' :
          '<article class="stack"><h2>' + (data.isBuiltin ? '尚未配置插件市场源' : '市场中暂无插件') +
          '</h2><p class="muted">可以在<a href="#/settings">设置</a>中填写市场索引地址，也可以直接安装插件。</p><div class="flex">' +
          btn('安装插件', 'zip', 'plus', 'primary') + '</div></article>') :
        `<article class="stack"><h2>暂无已安装插件</h2><p class="muted">可以上传 ZIP 插件包，或通过 GitHub 仓库地址安装插件。</p><div class="flex">${btn('插件市场', 'market') + btn('安装插件', 'zip', 'plus', 'primary')}</div></article>`)
    if (!market) $('#sub').textContent =
      `已安装 ${items.length} 个 · ${items.filter(x => x.enabled && x.status === 'running').length} 个运行中`
  }
  if (detail) {
    stopLogs = settings(view, data)
  } else if (market) {
    view('浏览市场中的 ' + catalog.length + ' 个插件', '<a href="#/plugins">插件管理</a>', `
      <div class="flex"><input id="query" type="search" placeholder="搜索插件、作者或语言">
      <div class="flex" id="category">${['全部','机器人','面板扩展','JS','Python'].map(t =>
        btn(t, 'filter', '', t === category ? 'soft' : '')).join('')}</div></div><div id="cards"></div>`)
    $('#query').oninput = draw
    draw()
  } else {
    view('', btn('安装插件', 'zip', 'plus', 'primary') + btn('插件市场', 'market', 'market'), '<div id="cards"></div>')
    draw()
  }

  let syncRevision = 0
  async function sync() {
    const token = ++syncRevision
    const next = await listPlugins()
    if (!live() || token !== syncRevision) return
    items = next
    refreshPluginNav(items)
    if (detail) {
      const x = find(id)
      if (!x) return location.hash = '/plugins'
      $('#state').innerHTML = status(x)
      $('.controls .pbuttons').innerHTML = actions(x)
    } else draw()
  }

  const d = $('dialog')
  function close() {
    revision++
    stopModal?.()
    stopModal = null
    d.close()
  }
  function show(title, html, footer = '', pluginId = '') {
    revision++
    d.className = 'pdialog'
    d.dataset.id = pluginId
    d.innerHTML = `<div class="row ptitle"><h2>${esc(title)}</h2>${btn('关闭', 'close', 'close', 'icon')}</div>
      <div class="stack pbody confirmation">${html}<small class="red" role="alert"></small></div>
      ${footer ? '<div class="flex end pfooter">' + footer + '</div>' : ''}`
    if (!d.open) d.showModal()
  }
  function source(zip) {
    show('安装插件', `<div class="flex">${btn('上传 zip', 'zip', '', zip ? 'soft' : '') +
      btn('GitHub 地址', 'github', '', zip ? '' : 'soft')}</div>` +
      (zip ? `<button id="drop" class="preview">${icon('versions')}拖放 zip 到这里，或点击选择文件</button>
        <input type="file" hidden accept=".zip" id="file">`
        : '<label>GitHub 仓库地址<input type="text" id="repo" placeholder="https://github.com/example/weather"></label>'),
      zip ? '' : btn('下一步', 'repo', '', 'primary'))
    if (!zip) return
    const file = $('#file')
    function accept(f) {
      if (!f) return
      if (!/\.zip$/i.test(f.name)) return d.querySelector('[role=alert]').textContent = '请选择 zip 文件'
      inspect(inspectPluginUpload(f), f.name)
    }
    $('#drop').onclick = () => file.click()
    file.onchange = () => accept(file.files[0])
    $('#drop').ondragover = e => e.preventDefault()
    $('#drop').ondrop = e => {
      e.preventDefault()
      accept(e.dataTransfer.files[0])
    }
  }
  async function inspect(promise, origin) {
    show('正在检查插件', '<progress></progress>')
    const token = revision
    try {
      const { manifest: m, stageId, permissions: requested } = await promise
      if (!live() || token !== revision) return
      const old = find(m.id)
      const title = old ? '确认更新' : '确认安装'
      show(title, `${heading(m)}${tags(labels(m))}
        <small>来源 · ${esc(origin)}<br>标识 · ${esc(m.id)}　入口 · ${esc(m.entry)}</small>
        ${rights(requested || m.permissions)}<small>请确认信任插件来源及以上权限。</small><hr>
        ${targets(old)}${m.types.includes('bot') ? '' : '<small>不选择账号时对全部账号生效。</small>'}
        <label class="row">安装后立即启用${toggle('enable', old?.enabled ?? true, '安装后立即启用')}</label>`,
        btn('取消', 'close') + btn(title, 'install', '', 'primary'), m.id)
      d.querySelector('[data-do=install]').onclick = () => install(m, stageId)
    } catch (err) {
      if (live() && token === revision) show('检查失败', esc(err.message))
    }
  }
  async function install(m, stageId) {
    const body = { stageId, accounts: selected(d), enable: d.querySelector('[name=enable]').checked }
    const python = m.runtime === 'python'
    show('正在安装', heading(m) + '<progress></progress><p id="install-progress">' +
      (python ? '正在安装插件和所需的 Python 依赖，首次安装可能需要几分钟……' : '正在安装插件……') + '</p>')
    const token = revision
    let polling = false
    const progressTimer = setInterval(async () => {
      if (polling) return
      polling = true
      try {
        const progress = await getPluginInstallProgress(stageId)
        const target = document.getElementById('install-progress')
        if (live() && token === revision && target && progress.steps?.length) {
          target.textContent = progress.steps.map(x => x.detail || x.step).join('；')
        }
      } catch {} finally {
        polling = false
      }
    }, 1000)
    try {
      await installPlugin(body)
    } catch (err) {
      if (live() && token === revision) show('安装失败', esc(err.message))
      return
    } finally {
      clearInterval(progressTimer)
    }
    if (!live()) return
    const entry = catalog.find(x => x.id === m.id)
    if (entry) Object.assign(entry, { installed: true, installedVersion: m.version, updateAvailable: false })
    if (token === revision) show('安装成功', heading(m),
      btn('打开设置', 'settings') + btn('完成', 'close', '', 'primary'), m.id)
    await sync()
  }

  async function click(e) {
    const button = e.target.closest('button[data-do]')
    if (!button) return
    const target = button.closest('[data-id]')?.dataset.id
    const x = market ? catalog.find(item => item.id === target) : find(target)
    switch (button.dataset.do) {
      case 'market':
        location.hash = '/market'
        return
      case 'filter':
        category = button.getAttribute('aria-label')
        $('#category .soft').classList.remove('soft')
        button.classList.add('soft')
        return draw()
      case 'settings':
        close()
        location.hash = settingsLink(target)
        return
      case 'open':
        location.hash = pageLink(target, x.manifest.pages[0].id)
        return
      case 'logs':
        show(x.manifest.name + ' · 日志', '<div class="plog">正在读取…</div>')
        stopModal = followLogs(target, d.querySelector('.plog'))
        return
      case 'restart':
        button.disabled = true
        try {
          await restartPlugin(target)
          toast('插件已重启')
          await sync()
        } finally {
          button.disabled = false
        }
        return
      case 'remove':
        return show('卸载插件', '确认停止并卸载「' + esc(x.manifest.name) + '」？配置将一并移除。',
          btn('取消', 'close') + btn('确认卸载', 'uninstall', '', 'danger'), target)
      case 'uninstall': {
        button.disabled = true
        const token = revision
        try {
          await uninstallPlugin(target)
        } catch (err) {
          if (live() && token === revision) d.querySelector('[role=alert]').textContent = err.message
          button.disabled = false
          return
        }
        if (!live()) return
        if (token === revision) close()
        toast('已卸载插件')
        return sync()
      }
      case 'detail': {
        const m = x.manifest
        return show('插件详情', `${heading(m)}${tags(labels(m))}<div>${esc(m.description || '')}</div>
          <h3>使用说明（README）</h3><div class="readme">${esc(x.readme || '暂无说明')}</div>
          ${rights(m.permissions)}<h3>市场版本 v${esc(x.version)}</h3>
          ${x.installedVersion ? '已安装 v' + esc(x.installedVersion) : ''}`, primary(x), target)
      }
      case 'zip':
      case 'github':
        return source(button.dataset.do === 'zip')
      case 'repo': {
        const url = $('#repo').value.trim()
        return inspect(inspectPlugin({ source: 'github', url }), url)
      }
      case 'inspect':
        return inspect(inspectPlugin({ source: 'market', id: target }), '插件市场 · ' + (data.isBuiltin ? '未配置市场源' : data.marketUrl))
      case 'close':
        return close()
    }
  }

  $('main').onclick = d.onclick = click
  d.oncancel = e => {
    e.preventDefault()
    close()
  }
  const controls = detail ? $('.controls') : $('#cards')
  controls.onchange = async e => {
    const input = e.target
    const power = input.name === 'power'
    const root = input.closest('[data-id]')
    const inputs = controls.querySelectorAll('input')
    let saved = false
    inputs.forEach(el => { el.disabled = true })
    try {
      await patchPlugin(root.dataset.id, power ? { enabled: input.checked } : { accounts: selected(controls) })
      saved = true
      if (power) await sync()
      else toast('启用账号已保存')
    } finally {
      if (!saved) input.checked = !input.checked
      inputs.forEach(el => { el.disabled = false })
    }
  }
  return () => {
    stopLogs?.()
    close()
    d.onclick = d.oncancel = null
    d.className = ''
    delete d.dataset.id
    d.textContent = ''
  }
}
