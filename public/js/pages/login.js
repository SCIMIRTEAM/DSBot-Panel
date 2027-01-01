import { request } from '../api.js'
import { $, brand } from '../ui.js'
export default function login() {
  document.title = '管理员登录 · DSBot-Panel'
  $('#app').innerHTML =
    `<div class="center"><form class="stack panel">${brand}<h1>管理员登录</h1><label>管理员密码<input type="password" required placeholder="请输入密码" autocomplete="current-password"></label><button class="primary">登录</button><small></small></form></div>`
  $('form').onsubmit = async (e) => {
    e.preventDefault()
    const form = e.target
    form.querySelector('button').disabled = true
    try {
      const result = await request('/auth/login', 'POST', {
        password: form.querySelector('input').value,
      })
      location.hash = result.mustChangePassword ? '/settings' : '/accounts'
    } catch (err) {
      form.querySelector('small').textContent = err.message
    } finally {
      form.querySelector('button').disabled = false
    }
  }
}
