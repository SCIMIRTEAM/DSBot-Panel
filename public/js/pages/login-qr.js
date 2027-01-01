import { accounts, request } from '../api.js'
import { $, picker, btn, icon } from '../ui.js'
export default function qr(view, p, live) {
  const a =
    accounts.find((a) => a.id === p.get('account')) ||
    accounts.find((a) => a.status === 'waiting') ||
    accounts[0]
  const base = '/accounts/' + a.id
  view(
    '使用手机 QQ 扫码登录所选账号',
    picker(a.id),
    `
 <div class="grid"><article class="stack qr">正在读取登录状态…</article>
 <article><h2>登录步骤</h2><ol><li>选择需要登录的 QQ 账号。</li><li>打开手机 QQ，点击右上角的加号，选择「扫一扫」。</li><li>扫描左侧或上方二维码，在手机上确认登录。</li></ol><hr><h2>注意事项</h2><p>刷新会重启服务，每小时最多启动 3 次。</p><p>请勿将登录二维码发送给他人。</p></article></div>`,
  )
  $('#account').onchange = (e) =>
    (location.hash = '/login-qr?account=' + e.target.value)
  let busy = false,
    expiry = 0,
    ready = 0
  function tick() {
    const left = Math.ceil((expiry - Date.now()) / 1000)
    const cool = Math.ceil((ready - Date.now()) / 1000)
    if (left <= 0) $('.code img')?.remove()
    if ($('#left'))
      $('#left').textContent =
        left > 0 ? '二维码将在 ' + left + ' 秒后过期' : '二维码已过期'
    const b = $('[data-do=refreshQR]')
    if (b) {
      b.disabled = cool > 0
      b.textContent = cool > 0 ? '请等待 ' + cool + ' 秒' : '刷新二维码'
    }
  }
  async function poll(action) {
    if (busy) return
    busy = true
    try {
      if (action)
        await request(
          base + (action === 'start' ? '/action' : '/qr/refresh'),
          'POST',
          { action },
        )
      const r = await request(base + '/qr')
      if (!live()) return
      expiry = Date.now() + 1000 * r.remaining
      ready = Date.now() + 1000 * r.cooldown
      $('.qr').innerHTML =
        '<h2>' +
        {
          success: '登录成功',
          waiting: '等待扫码',
          no_qr: r.mtimeMs ? '二维码已过期' : '等待生成二维码',
          stopped: '账号尚未启动',
        }[r.status] +
        '</h2>' +
        (r.status === 'success'
          ? '<div class="code">' + icon('ok') + '</div>账号已上线'
          : r.status === 'stopped'
            ? btn('启动账号', 'start', 'play', 'primary')
            : (r.remaining
                ? `<div class="code"><img alt="登录二维码" src="${r.dataUrl}"></div><span id="left"></span>`
                : '') + btn('刷新二维码', 'refreshQR', '', 'soft'))
      tick()
    } finally {
      busy = false
    }
  }
  $('.qr').onclick = (e) => {
    const b = e.target.closest('button')
    if (b) poll(b.dataset.do)
  }
  poll()
  const timer = setInterval(() => poll(), 3000),
    clock = setInterval(tick, 1000)
  return () => {
    clearInterval(timer)
    clearInterval(clock)
  }
}
