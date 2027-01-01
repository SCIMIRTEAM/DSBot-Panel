import { request } from '../api.js'
import { selected, people } from './contacts.js'
import { $, avatar, btn, picker, esc, toast } from '../ui.js'
const key = (x) => x.type + '-' + x.id
const kind = (x) => (x.type === 'group' ? '群聊' : '私聊')
const time = (x) => new Date(x.time).toTimeString().slice(0, 5)
export default async function messages(view, p, live) {
  const a = selected(p),
    base = '#/messages?account=' + a.id,
    path = '/accounts/' + a.id + '/messages'
  const id = p.get('chat')
  view(
    '查看群聊和私聊消息',
    picker(a.id),
    a.online
      ? `<article class="messenger ${id ? 'detail' : ''}">
 <div class="chats stack"><input type="search" placeholder="搜索会话"><div class="flex">${['全部', '群聊', '私聊'].map((t) => btn(t, t)).join('')}</div><div id="list"></div></div>
 <div class="thread"><h2><a href="${base}">‹ 返回</a><span></span><small></small></h2><div id="history"></div><form class="flex"><input required placeholder="输入消息…" maxlength="2000"><button class="primary" disabled>发送</button></form></div></article>`
      : '<article>该账号尚未登录</article>',
  )
  $('#account').onchange = (e) =>
    (location.hash = '/messages?account=' + e.target.value)
  if (!a.online) return
  const contacts = await people(a).catch(() => [])
  if (!live()) return
  let filter = '全部',
    chosen = id,
    previous
  async function draw() {
    const { messages } = await request(path)
    if (!live()) return
    const latest = new Map(messages.map((m) => [key(m), m]))
    const all = new Map(contacts.map((x) => [key(x), x]))
    for (const [k, m] of latest)
      if (!all.has(k)) all.set(k, { ...m, name: m.id })
    const chats = [...all.values()].sort(
      (x, y) =>
        (latest.get(key(y))?.time || 0) - (latest.get(key(x))?.time || 0),
    )
    const x = all.get(chosen) || chats[0]
    document
      .querySelectorAll('.chats button')
      .forEach((b) => (b.className = b.textContent === filter ? 'soft' : ''))
    $('#list').innerHTML =
      chats
        .filter(
          (t) =>
            (filter === '全部' || kind(t) === filter) &&
            (t.name + t.id).includes($('input').value.trim()),
        )
        .map((t, i) => {
          const m = latest.get(key(t))
          return `<a class="chat flex ${t === x ? 'active' : ''}" href="${base}&chat=${key(t)}">${avatar(t.name, i)}<div><div class="row">${esc(t.name)}<small>${m ? time(m) : ''}</small></div><div class="row"><small>${esc(m?.text || t.id)}</small></div></div></a>`
        })
        .join('') || '暂无会话'
    if (!x) {
      $('#history').textContent = '暂无消息，请先启用 OneBot 11 并选择联系人'
      return
    }
    chosen = key(x)
    $('.thread h2 span').textContent = x.name
    $('.thread h2 small').textContent = kind(x)
    $('form button').disabled = false
    const history = $('#history')
    const html =
      messages
        .filter((m) => key(m) === chosen)
        .map(
          (m) =>
            `<div class="${m.from ? '' : 'mine'}"><small>${esc(m.from || '我')}　${time(m)}</small><div>${esc(m.text)}</div></div>`,
        )
        .join('') || '暂无消息'
    if (html !== previous) {
      previous = html
      history.innerHTML = html
      history.scrollTop = history.scrollHeight
    }
    $('form').onsubmit = async (e) => {
      e.preventDefault()
      const input = e.target.querySelector('input'),
        text = input.value
      if (!text.trim()) return toast('请输入消息内容')
      await request(path + '/send', 'POST', { type: x.type, id: x.id, text })
      if (input.value === text) input.value = ''
      if (live()) draw()
    }
  }
  $('input').oninput = draw
  $('.chats').onclick = (e) => {
    if (e.target.tagName === 'BUTTON') {
      filter = e.target.textContent
      draw()
    }
  }
  await draw()
  const t = setInterval(draw, 2500)
  return () => clearInterval(t)
}
