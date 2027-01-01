import { route } from './router.js'
import { toast, brand, btn, icon, $ } from './ui.js'
import { accounts, load, request, listPlugins } from './api.js'
import overview from './pages/accounts.js'
import qr from './pages/login-qr.js'
import logs from './pages/logs.js'
import api from './pages/api.js'
import contacts from './pages/contacts.js'
import messages from './pages/messages.js'
import versions from './pages/versions.js'
import settings from './pages/settings.js'
import login from './pages/login.js'
import plugins, { navigation } from './pages/plugins.js'
const pluginRoutes = {
  plugins: ['插件管理', plugins],
  market: ['插件市场', plugins],
  plugin: ['插件详情与设置', plugins],
  'plugin-page': ['插件子页面', plugins],
}
const pages = {
  accounts: ['账号总览', overview],
  'login-qr': ['扫码登录', qr],
  logs: ['实时日志', logs],
  api: ['接口配置', api],
  contacts: ['群和好友', contacts],
  messages: ['消息', messages],
  versions: ['版本升级', versions],
  settings: ['设置', settings],
}
const routes = { ...pages, ...pluginRoutes }
let cleanup
let generation = 0
document.body.classList.toggle('compact', localStorage.compact === 'true')
window.onunhandledrejection = (e) => toast(e.reason?.message || '操作失败')
async function render() {
  const currentId = ++generation
  const live = () => generation === currentId
  $('#app').classList.remove('open')
  document.body.classList.remove('menu-open')
  cleanup?.()
  cleanup = null
  $('dialog').close()
  const current = route()
  if (!current) return
  const { page, params } = current
  const me = await request('/auth/me')
  if (!live()) return
  if (!me.authenticated) {
    if (page !== 'login') return location.replace('#/login')
    return login()
  }
  if (page === 'login') return location.replace('#/accounts')
  if (!Object.prototype.hasOwnProperty.call(routes, page)) return location.replace('#/accounts')
  const [title, init] = routes[page]
  document.title = title + ' · DSBot-Panel'
  $('#app').innerHTML =
    `<div class="mobile row">${btn('菜单', 'menu', 'menu', 'icon')}${brand}${btn('刷新', 'refresh', 'restart', 'icon')}</div>
 <div id="mask"></div><aside><div class="drawer-head">${brand}${btn('关闭菜单', 'close-menu', 'close', 'icon')}</div><nav>${Object.entries(
   pages,
 )
   .map(
     ([k, [name]]) =>
       `<a href="#/${k}" class="${page === k ? 'active' : ''}">${icon(k)}${name}</a>`,
   )
   .join('')}<div id="plugin-nav"></div></nav>
 <footer class="row"><div class="flex"><b class="avatar c0">管</b><div>管理员<small><i></i>已登录</small></div></div>${btn('退出登录', 'exit', 'exit', 'icon')}</footer></aside>
 <main><header class="row"><div><h1>${title}</h1><small id="sub"></small></div><div class="flex" id="actions"></div></header><section id="content" class="stack"></section></main>`
  $('header').classList.toggle('overview', page === 'accounts')
  $('header').classList.toggle('plugin-header', init === plugins)
  const nav = $('#plugin-nav')
  const refreshPluginNav = (items) => {
    if (live()) nav.innerHTML = navigation(items, page, params)
  }
  refreshPluginNav([])
  const installed = listPlugins()
  installed.then(refreshPluginNav).catch(() => {})
  const toggle = (open) => {
    $('#app').classList.toggle('open', open)
    document.body.classList.toggle('menu-open', open)
  }

  $('[data-do=close-menu]').onclick =
    $('#mask').onclick =
    $('nav').onclick =
      () => toggle(false)
  const menuBtn = $('[data-do=menu]')
  menuBtn.type = 'button'
  menuBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    toggle(!$('#app').classList.contains('open'))
  })
  $('[data-do=refresh]').onclick = render
  $('[data-do=exit]').onclick = async () => {
    await request('/auth/logout', 'POST')
    location.replace('#/login')
  }
  const view = (sub, actions, html) => {
    $('#sub').textContent = sub
    $('#actions').innerHTML = actions
    $('#content').innerHTML = html
  }
  view('', '', '<article>正在读取…</article>')
  try {
    if (page === 'versions') await load().catch(() => {}) // 账号仅用于显示进程备注
    else if (page !== 'settings') await load()
    if (!live()) return
    if (
      ['contacts', 'messages'].includes(page) &&
      !accounts.some((a) => a.online)
    )
      return view(
        '',
        '',
        '<article>当前无在线账号，请先<a href="#/accounts">启动</a>并<a href="#/login-qr">扫码登录</a></article>',
      )
    if (!accounts.length && ['login-qr', 'api'].includes(page))
      return view(
        '',
        '',
        '<article>暂无账号，请先<a href="#/accounts">添加账号</a></article>',
      )
    const close = await init(view, params, live, { page, installed, refreshPluginNav })
    if (live()) cleanup = close
    else close?.()
    if (me.mustChangePassword && page === 'accounts')
      toast('请尽快前往设置修改初始密码')
  } catch (err) {
    if (live())
      view(
        err.message,
        '',
        '<article><a href="#/accounts">返回账号总览</a></article>',
      )
  }
}
window.onhashchange = () => {
  window.scrollTo(0, 0)
  render()
}
document.onkeydown = (e) => {
  if (e.key === 'Escape') $('[data-do=close-menu]')?.click()
}
render()
