import { $, toast } from '../ui.js'
import { request, getSettings, saveSettings, testMarketUrl } from '../api.js'
export default async function settings(view, p, live) {
  const { marketUrl, port, version } = await getSettings()
  const info = version ? { version } : await request('/health').catch(() => ({}))
  if (!live()) return
  view(
    '管理面板偏好与管理员密码',
    '',
    `
 <div class="grid"><article><form class="stack"><h2>基础设置</h2><label>主题<select><option>石墨绿 · 深色</option></select></label><label class="row">紧凑模式<input type="checkbox" ${localStorage.compact === 'true' ? 'checked' : ''}></label><label>日志保留行数<input type="number" min="10" max="10000" required value="${Number(localStorage.limit || 500)}"></label><label>面板监听端口<input readonly id="panel-port"></label><button class="primary">保存设置</button></form></article>
 <article><form class="stack" autocomplete="off"><h2>修改管理员密码</h2>${['当前密码', '新密码', '确认新密码'].map((t) => `<label>${t}<input required type="password" placeholder="请输入${t}"></label>`).join('')}<small>新密码至少 8 位，修改后需重新登录。</small><button>修改密码</button></form></article></div>
 <article class="stack"><h2>插件市场源</h2>
   <form id="source" class="stack">
     <label>市场索引 JSON 地址<input placeholder="留空则不使用市场源，或填写 https://...json"></label>
     <div class="flex"><button type="button" id="test-market">测试连接</button><button class="primary">保存</button></div>
     <small role="status"></small>
   </form>
 </article>
 <article class="stack"><h2>关于 DSBot-Panel</h2><div>面板版本　<span id="version"></span></div><div>开源协议　MIT</div></article>`,
  )
  $('#panel-port').value = port ?? '未提供'
  $('#version').textContent = info.version ? 'v' + info.version : '未提供'
  const input = $('#source input')
  const feedback = $('#source small')
  input.value = marketUrl && marketUrl !== 'builtin' && !marketUrl.startsWith('builtin:') ? marketUrl : ''
  input.oninput = () => { feedback.textContent = '' }
  $('#test-market').onclick = async () => {
    const url = input.value.trim()
    feedback.textContent = '正在测试…'
    try {
      const { count } = await testMarketUrl(url)
      if (url === input.value.trim()) feedback.textContent = '连接成功，共 ' + count + ' 个插件'
    } catch (err) {
      if (url === input.value.trim()) feedback.textContent = err.message
    }
  }
  $('#source').onsubmit = async (e) => {
    e.preventDefault()
    await saveSettings({ marketUrl: input.value.trim() })
    if (live()) toast('插件市场源已保存')
  }
  $('form').onsubmit = (e) => {
    e.preventDefault()
    localStorage.limit = Number($('[type=number]').value)
    localStorage.compact = $('[type=checkbox]').checked
    document.body.classList.toggle('compact', localStorage.compact === 'true')
    toast('已保存设置')
  }
  $('form[autocomplete]').onsubmit = async (e) => {
    e.preventDefault()
    const [old, next, confirm] = e.target.elements
    if (next.value !== confirm.value) return toast('两次新密码输入不一致')
    if (next.value === old.value) return toast('新密码与当前密码相同')
    await request('/settings/password', 'PUT', {
      currentPassword: old.value,
      newPassword: next.value,
    })
    toast('密码已修改，请重新登录')
    location.hash = '/login'
  }
}
