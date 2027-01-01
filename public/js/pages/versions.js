import { accountLabel, request } from '../api.js'
import { $, btn, esc, icon, modal } from '../ui.js'
export default async function versions(view, p, live) {
  const info = await request('/versions')
  if (!live()) return
  let timer
  const row = (title, value) =>
    `<div class="row">${esc(title)}<strong>${esc(value || '未检测到')}</strong></div>`
  const status = (ok) => (ok ? '通过' : '未通过')
  view(
    '检查组件兼容性并管理服务版本',
    btn('检查更新', 'check', 'restart', 'primary'),
    `
 <article class="stack"><h2>当前版本</h2>${row('QQ', info.qq) + row('Napuketto', info.cli)}<div id="result"></div></article>
 <div class="grid"><article class="stack"><h2>兼容性检查</h2>${row('自研 stub', status(info.exists)) + row('导出符号', status(info.symbols))}<small>${esc(info.stub)}<br>${esc(info.wrapper || '未检测到 QQ 文件')}</small>${info.missing?.length ? row('缺失符号', info.missing.join('、')) : ''}</article>
 <article class="stack"><h2>运行进程</h2>${info.processes.map((x) => row(accountLabel(x.qq) + ' · PID ' + x.pid, x.loaded ? '自研 stub 已加载' : '未加载')).join('') || (info.processCheck ? '暂无运行中的账号' : '无法读取进程信息')}</article></div>
 <article class="stack"><h2>升级说明</h2><div class="steps muted">${['备份', '安装', '更新 QQ', '加载校验', '切换版本', '完成'].map((t) => '<span>' + icon('clock') + t + '</span>').join('')}</div><hr>请提前备份数据，升级完成后逐个重启账号并确认消息收发正常。</article>`,
  )
  const check = $('[data-do=check]')
  async function poll(id) {
    check.disabled = true
    const job = await request('/versions/upgrade/' + id)
    if (!live()) return
    $('#result').innerHTML =
      '<h2>' +
      { running: '正在升级', success: '升级完成', failed: '升级失败' }[
        job.status
      ] +
      '</h2>' +
      job.steps
        .map((x) =>
          row(
            x.step,
            x.detail ||
              { running: '进行中', failed: '失败', success: '完成' }[x.status],
          ),
        )
        .join('')
    if (job.status === 'running') timer = setTimeout(() => poll(id), 1200)
    else {
      check.disabled = false
      if (job.status === 'success') {
        const updated = await request('/versions')
        if (live()) {
          const values = document.querySelectorAll(
            '#content > article:first-child strong',
          )
          values[0].textContent = updated.qq || '未检测到'
          values[1].textContent = updated.cli || '未检测到'
        }
      }
    }
  }
  check.onclick = async () => {
    check.disabled = true
    try {
      const r = await request('/versions/check', 'POST')
      if (!live()) return
      $('#result').innerHTML =
        row('最新 QQ', r.latestQQ) +
        row('最新 Napuketto', r.latestCli) +
        (r.available
          ? btn('一键升级', 'start', 'versions', 'primary')
          : r.latestCli && r.latestQQ
            ? '已是最新版本'
            : '部分版本信息暂不可用')
      const start = $('[data-do=start]')
      if (start)
        start.onclick = () =>
          modal('升级组件', '确认安装更新并校验新版本？', '升级', async () => {
            const job = await request('/versions/upgrade', 'POST')
            if (live()) poll(job.jobId)
          })
    } finally {
      check.disabled = false
    }
  }
  if (info.jobId) poll(info.jobId)
  return () => clearTimeout(timer)
}
