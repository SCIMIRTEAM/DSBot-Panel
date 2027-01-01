import { $, btn, picker, toast, esc } from '../ui.js'
import { accounts, request } from '../api.js'
const token = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
export default async function api(view, p, live) {
  const a = accounts.find((a) => a.id === p.get('account')) || accounts[0]
  const path = '/accounts/' + a.id + '/config'
  const { milky, onebot11: o } = await request(path)
  if (!live()) return
  const cfg = { mt: milky.token, access: o.token }
  const secret = (k) =>
    `<div>访问令牌<div class="flex secret"><input aria-label="访问令牌" type="password" name="${k}" value="${esc(cfg[k])}">${btn('显示', 'show') + btn('复制', 'copy') + btn('重新生成', 'new')}</div></div>`
  const toggle = (s, t) =>
    `<label class="row"><strong>${t}</strong><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''}></label>`
  const server = (s, key, label) =>
    `<div class="stack" data-server="${key}">${toggle(s, label)}<div class="fields"><label>监听地址<select name="host">${['127.0.0.1', '0.0.0.0'].map((h) => '<option ' + (s.host === h ? 'selected' : '') + '>' + h + '</option>').join('')}</select></label><label>端口<input name="port" type="number" value="${s.port}" min="1024" max="65535" required></label></div></div>`
  const entry = (k, v = { enabled: true }) =>
    `<div class="flex" data-entry="${k}"><input aria-label="启用" type="checkbox" ${v.enabled ? 'checked' : ''}><input type="url" pattern="${k === 'wsReverseUrls' ? 'wss?' : 'https?'}://.+" placeholder="${k === 'wsReverseUrls' ? 'ws' : 'http'}://…" required value="${esc(v.url || '')}"><input type="password" placeholder="令牌（选填）" value="${esc(v.token || '')}">${btn('删除', 'remove', '', 'red')}</div>`
  const list = (k, t) =>
    `<div class="stack" data-list="${k}"><div class="row">${t}${btn('添加', 'add', 'plus')}</div>${o[k].map((v) => entry(k, v)).join('')}</div>`
  view(
    '保存后自动重启运行中的账号，建议仅监听本机',
    picker(a.id),
    `<form class="stack" autocomplete="off"><article class="stack">${server(milky, 'milky', 'Milky') + secret('mt')}</article><article class="stack"><h2>OneBot 11</h2>${secret('access') + o.httpServers.map((s) => server(s, 'httpServers', 'HTTP 服务器')).join('')}<hr>${o.wsServers.map((s) => server(s, 'wsServers', '正向 WebSocket 服务器')).join('')}<hr>${list('wsReverseUrls', '反向 WebSocket') + list('httpPostUrls', 'HTTP POST 上报')}</article><div class="flex end"><button class="primary">保存配置</button></div></form>`,
  )
  $('#account').onchange = (e) =>
    (location.hash = '/api?account=' + e.target.value)
  $('form').onclick = async (e) => {
    const b = e.target.closest('[data-do]')
    if (!b) return
    const group = b.parentElement,
      input = group.querySelector('input')
    switch (b.dataset.do) {
      case 'show':
        input.type = input.type === 'password' ? 'text' : 'password'
        b.textContent = input.type === 'text' ? '隐藏' : '显示'
        break
      case 'new':
        input.value = token()
        toast('已重新生成，请保存配置')
        break
      case 'copy':
        try {
          await navigator.clipboard.writeText(input.value)
          toast('已复制')
        } catch {
          input.type = 'text'
          input.select()
          toast('请手动复制已选内容')
        }
        break
      case 'remove':
        group.remove()
        break
      case 'add':
        group.parentElement.insertAdjacentHTML(
          'beforeend',
          entry(group.parentElement.dataset.list),
        )
        group.parentElement.lastChild.firstChild.focus()
    }
  }
  $('form').onsubmit = async (e) => {
    e.preventDefault()
    const form = e.target
    const servers = (k) =>
      Array.from(form.querySelectorAll('[data-server=' + k + ']'), (row) => ({
        enabled: row.querySelector('input').checked,
        host: row.querySelector('select').value,
        port: Number(row.querySelector('[type=number]').value),
      }))
    const entries = (k) =>
      Array.from(form.querySelectorAll('[data-entry=' + k + ']'), (row) => {
        const [enabled, url, token] = row.querySelectorAll('input')
        return { enabled: enabled.checked, url: url.value, token: token.value }
      })
    const result = await request(path, 'PUT', {
      milky: { ...servers('milky')[0], token: form.elements.mt.value },
      onebot11: {
        token: form.elements.access.value,
        httpServers: servers('httpServers'),
        wsServers: servers('wsServers'),
        wsReverseUrls: entries('wsReverseUrls'),
        httpPostUrls: entries('httpPostUrls'),
      },
    })
    toast(result.restarted ? '配置已保存，服务已重启' : '配置已保存')
  }
}
