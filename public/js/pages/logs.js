import { accountLabel, listen } from '../api.js'
import { $, btn, picker, options, toast, esc } from '../ui.js'
export const lines = (logs) =>
  logs
    .map(
      (l) =>
        `<div><time>${l.time}</time> <b class="${l.level}">${l.level.padEnd(5)}</b> ${esc(accountLabel(l.id))} <span>${esc(l.msg)}</span></div>`,
    )
    .join('') || '暂无日志'
export default function logs(view) {
  view(
    '查看服务运行记录与异常信息',
    btn('暂停', 'pause') +
      btn('清空', 'clear') +
      btn('下载', 'download', '', 'primary'),
    `
 <article class="stack"><div class="flex">${picker('', true)}<select id="level">${options(['全部级别', 'DEBUG', 'INFO', 'WARN', 'ERROR'])}</select><input type="search" placeholder="搜索日志"><label class="flex"><input type="checkbox" checked>自动滚动</label></div><div class="console full"></div></article>`,
  )
  let buffer = []
  let frozen = null
  const box = $('.console')
  function draw() {
    const search = $('input').value.toLowerCase()
    box.innerHTML = lines(
      (frozen || buffer).filter(
        (l) =>
          (!$('#account').value || l.id === $('#account').value) &&
          (!$('#level').selectedIndex || l.level === $('#level').value) &&
          Object.values(l).join(' ').toLowerCase().includes(search),
      ),
    )
    if ($('[type=checkbox]').checked) box.scrollTop = box.scrollHeight
  }
  const update = () => {
    if (!frozen) draw()
  }
  const close = listen((line) => {
    buffer.push(line)
    if (buffer.length > Number(localStorage.limit || 500)) buffer.shift()
    update()
  })
  $('#content').oninput = draw
  $('[data-do=pause]').onclick = (e) => {
    frozen = frozen ? null : [...buffer]
    e.target.textContent = frozen ? '继续' : '暂停'
    draw()
  }
  $('[data-do=clear]').onclick = () => {
    buffer = []
    if (frozen) frozen = []
    draw()
    toast('日志已清空')
  }
  $('[data-do=download]').onclick = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([box.innerText], { type: 'text/plain' }),
    )
    a.download = '服务日志.txt'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  draw()
  return close
}
