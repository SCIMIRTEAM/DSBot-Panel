import { accounts } from './api.js'
import { icon } from '../assets/icons.js'
export { icon }
export const $ = (s) => document.querySelector(s)
export const esc = (s) =>
  String(s)
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('"').join('&quot;')
export const btn = (label, action, ico = '', cls = '') =>
  `<button type="button" class="${cls}" data-do="${action}" aria-label="${label}">${icon(ico)}${label}</button>`
export const avatar = (name, i) =>
  `<b class="avatar c${i % 6}">${esc(name[0])}</b>`
export const options = (items, value) =>
  items
    .map((x) => `<option ${x == value ? 'selected' : ''}>${esc(x)}</option>`)
    .join('')
export const picker = (id, all = false) =>
  `<select aria-label="选择账号" id="account">${all ? '<option value="">全部账号</option>' : ''}${accounts.map((a) => `<option value="${a.id}" ${id === a.id ? 'selected' : ''}>${esc(a.name)} · ${a.id}</option>`).join('')}</select>`
let timer
export function toast(msg) {
  const el = $('output')
  el.textContent = msg
  clearTimeout(timer)
  timer = setTimeout(() => (el.textContent = ''), 2400)
}
export function modal(title, body, confirm, submit, danger = false) {
  const d = $('dialog')
  d.innerHTML = `<form class="stack"><div class="row"><h2>${title}</h2>${btn('关闭', 'cancel', 'close', 'icon')}</div>${body}<div class="flex end">${btn('取消', 'cancel')}<button class="${danger ? 'danger' : 'primary'}">${confirm}</button></div></form>`
  d.querySelectorAll('button[type=button]').forEach(
    (b) => (b.onclick = () => d.close()),
  )
  d.querySelector('form').onsubmit = async (e) => {
    e.preventDefault()
    const button = e.submitter
    button.disabled = true
    try {
      if (
        (await submit(new FormData(e.target))) !== false &&
        d.contains(button)
      )
        d.close()
    } catch (err) {
      const error = d.querySelector('small')
      if (error) error.textContent = err.message
      else toast(err.message)
    } finally {
      button.disabled = false
    }
  }
  d.showModal()
}
export const brand = `<strong class="brand">${icon('bot')}<span>DSBot-<em>Panel</em></span></strong>`
