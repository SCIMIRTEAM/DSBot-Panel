import { accounts, resources, load, saveRemark, request, listen } from '../api.js'
import { $, icon, btn, esc, avatar, modal, toast } from '../ui.js'
import { lines } from './logs.js'
function card(a) {
  const { i, id, name } = a
  const s = ['online', 'waiting', 'offline', 'error'].indexOf(a.status)
  const states = ['在线', '等待扫码', '离线', '异常']
  return `<article data-id="${id}">
 <div class="row"><div class="account-info">${avatar(name, i)}<div><h2>${esc(name)}</h2><small>${id}</small></div><button type="button" class="icon" data-do="edit" aria-label="编辑备注名" title="编辑备注名">${icon('pencil')}</button></div><span class="pill s${s}"><i></i>${states[s]}</span></div>
 <div class="details">
 <div>${icon('clock')}${['运行 ' + Math.floor(a.uptime / 3600) + ' 小时 ' + Math.floor((a.uptime % 3600) / 60) + ' 分钟', '等待扫码登录', '服务已停止', '服务异常'][s]}</div>
 <div>${icon('server')}napuketto@${id}</div>
 <div>${icon('api')}${!a.milky ? 'Milky 已关闭' : 'Milky :' + a.milky}　·　${!a.ws ? 'OneBot 11 已关闭' : 'OneBot 11 :' + a.ws}</div></div>
 <div class="flex bar">${s === 1 || s === 3 ? btn('去扫码', 'scan', 'login-qr', 'soft') : ''}${s >= 2 ? btn('启动', 'start', 'play', 'soft') : btn('停止', 'stop', 'stop')}${btn('重启', 'restart', 'restart')}${btn('删除', 'delete', 'trash', 'icon red')}</div></article>`
}
function stats() {
  return ['账号总数', '在线', '等待扫码', '离线 / 异常']
    .map(
      (t, i) =>
        `<article class="stat flex c${i ? i + 3 : 1}"><b class="tile">${icon(['contacts', 'ok', 'login-qr', 'alert'][i])}</b><div><span>${t}</span><strong>${[accounts.length, accounts.filter((a) => a.online).length, accounts.filter((a) => a.status === 'waiting').length, accounts.filter((a) => ['offline', 'error'].includes(a.status)).length][i]}</strong></div></article>`,
    )
    .join('')
}
export default function overview(view, p, live) {
  const logs = []
  const update = () => ($('.console').innerHTML = lines(logs))
  const reload = async () => {
    await load()
    if (live()) draw()
  }
  let subtitle = '管理 QQ 账号与 Napuketto 服务'
  function draw() {
    view(
      subtitle,
      btn('添加账号', 'add', 'plus', 'primary'),
      `
 <div class="stats">${stats()}</div><div class="grid">${accounts.map(card).join('') || '<article>暂无账号，请点击「添加账号」开始配置。</article>'}</div>
 <div class="bottom"><article><div class="row"><h2>${icon('logs')}最近日志</h2><a href="#/logs">查看全部 ${icon('arrow')}</a></div><div class="console"></div></article>
 <article><h2>${icon('pulse')}系统资源</h2>${['CPU 使用率', '内存使用率', '磁盘使用率'].map((x, i) => `<div class="meter c${i}"><div class="row">${x}<span>${resources[i]}%</span></div><progress max="100" value="${resources[i]}"></progress></div>`).join('')}</article></div>`,
    )
    update()
    $('[data-do=add]').onclick = () =>
      modal(
        '添加账号',
        '<label>QQ 号<input name="id" inputmode="numeric" pattern="[1-9][0-9]{4,10}" required placeholder="输入 5 至 11 位 QQ 号"></label><label>备注名<input name="name" maxlength="16" placeholder="选填"></label><label class="row">立即启动<input type="checkbox" name="start"></label><small id="error"></small>',
        '确认添加',
        async (f) => {
          const id = f.get('id')
          if (accounts.some((a) => a.id === id)) {
            $('#error').textContent = '该账号已存在'
            return false
          }
          await request('/accounts', 'POST', {
            qq: id,
            remark: f.get('name').trim(),
            autoStart: f.has('start'),
          })
          await reload()
          toast('账号已添加')
        },
      )
    $('#content').onclick = (e) => {
      const action = e.target.closest('button')?.dataset.do
      if (!action) return
      const a = accounts.find(
        (a) => a.id === e.target.closest('article').dataset.id,
      )
      if (action === 'edit')
        return modal(
          '编辑备注名',
          `<label>备注名<input name="remark" maxlength="16" value="${esc(a.remark || '')}" placeholder="留空使用默认名称"></label><small></small>`,
          '保存',
          async (f) => {
            await saveRemark(a.id, f.get('remark'))
            if (live()) draw()
            toast('备注名已保存')
          },
        )
      if (action === 'scan')
        return (location.hash = '/login-qr?account=' + a.id)
      const title = {
        delete: '删除',
        start: '启动',
        restart: '重启',
        stop: '停止',
      }[action]
      const remove = action === 'delete'
      modal(
        title + '账号',
        `确认${title} ${esc(a.name)}（${a.id}）？${remove ? '<label class="row">同时永久删除登录数据<input type="checkbox" name="purge"></label>' : ''}<small></small>`,
        title,
        async (f) => {
          const path = '/accounts/' + a.id
          if (remove)
            await request(
              path + (f.has('purge') ? '?purgeData=1' : ''),
              'DELETE',
            )
          else await request(path + '/action', 'POST', { action })
          await reload()
          toast('操作完成')
        },
        remove,
      )
    }
  }
  draw()
  request('/versions')
    .then((v) => {
      if (live() && v.qq && v.cli) {
        $('#sub').textContent = subtitle =
          'QQ ' +
          v.qq +
          '　·　Napuketto ' +
          v.cli +
          '　·　' +
          (v.processes.length && v.processCheck
            ? '自研 stub 已加载'
            : v.symbols
              ? '自研 stub 符号正常'
              : '请检查自研 stub')
      }
    })
    .catch(() => {})
  const close = listen((l) => {
    if (live()) {
      logs.push(l)
      if (logs.length > 5) logs.shift()
      update()
    }
  })
  const timer = setInterval(() => {
    if (!$('dialog').open && !document.hidden) reload()
  }, 15000)
  return () => {
    close()
    clearInterval(timer)
  }
}
