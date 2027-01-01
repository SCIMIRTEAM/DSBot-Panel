import { accounts, request } from '../api.js'
import { $, picker, btn, avatar, esc } from '../ui.js'
export function selected(p) {
  return (
    accounts.find((a) => a.id === p.get('account')) ||
    accounts.find((a) => a.online)
  )
}
export async function people(a) {
  if (!a.online) return []
  const { groups, friends } = await request('/accounts/' + a.id + '/contacts')
  return [
    ...groups.map((g) => ({
      type: 'group',
      id: String(g.group_id),
      name: String(g.group_name || g.group_id),
      detail: (g.member_count ?? '—') + ' / ' + (g.max_member_count ?? '—'),
      role: g.role,
    })),
    ...friends.map((f) => ({
      type: 'private',
      id: String(f.user_id),
      name: String(f.nickname || f.user_id),
      detail: f.remark,
      role: f.category_name,
    })),
  ].filter((x) => /^\d+$/.test(x.id))
}
export default async function contacts(view, p, live) {
  const a = selected(p)
  view(
    '查看账号加入的群聊与好友资料',
    picker(a.id),
    `<article class="stack"><div class="row"><div class="flex">${btn('群聊', 0) + btn('好友', 1)}</div><input type="search" placeholder="搜索名称、号码或备注"></div><div id="list">正在读取…</div></article>`,
  )
  $('#account').onchange = (e) =>
    (location.hash = '/contacts?account=' + e.target.value)
  const items = await people(a)
  if (!live()) return
  function draw(group) {
    document
      .querySelectorAll('article button')
      .forEach((b, i) => (b.className = group === !i ? 'soft' : ''))
    const labels = group
      ? ['群名', '群号', '成员数 / 上限', '我的角色']
      : ['昵称', 'QQ 号', '备注', '分组']
    $('#list').innerHTML =
      '<div class="record muted">' +
      labels.map((t) => '<span>' + t + '</span>').join('') +
      '</div>' +
      (items
        .filter(
          (x) =>
            (x.type === 'group') === group &&
            (x.name + x.id + x.detail).includes($('input').value.trim()),
        )
        .map(
          (x, i) =>
            `<a class="record" href="#/messages?account=${a.id}&chat=${x.type}-${x.id}"><strong class="flex">${avatar(x.name, i)}${esc(x.name)}</strong><span>${x.id}</span><span>${esc(x.detail || '—')}</span><span>${esc(x.role || '—')}</span></a>`,
        )
        .join('') || (a.online ? '没有匹配的联系人' : '该账号尚未登录'))
    $('input').oninput = () => draw(group)
  }
  $('article').onclick = (e) => {
    if (e.target.tagName === 'BUTTON') draw(e.target.dataset.do === '0')
  }
  draw(true)
}
