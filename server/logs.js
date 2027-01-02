import { spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import { createInterface } from 'node:readline'
import { journal, pluginIdPattern, qqPattern, fail } from './config.js'
import { session } from './auth.js'
import { run } from './helper-client.js'
export function parseLog(r) {
  const raw = Array.isArray(r.MESSAGE) ? Buffer.from(r.MESSAGE).toString('utf8') : String(r.MESSAGE || '')
  const msg = stripVTControlCharacters(raw)
  if (!msg || /[█▄▀]/.test(msg)) return
  const level =
    msg.match(/\b(DEBUG|INFO|WARN|ERROR)(?:ING)?\b/i)?.[1].toUpperCase() ||
    ['ERROR', 'ERROR', 'ERROR', 'ERROR', 'WARN', 'INFO', 'INFO', 'DEBUG'][
      r.PRIORITY
    ] ||
    'INFO'
  return {
    msg,
    level,
    id: r._SYSTEMD_UNIT?.match(/@(\d+)/)?.[1] || '',
    time: new Date(Number(r.__REALTIME_TIMESTAMP) / 1000)
      .toTimeString()
      .slice(0, 8),
  }
}
export function stream(req, res, p) {
  const account = p.get('account'),
    level = p.get('level'),
    q = (p.get('q') || '').toLowerCase()
  if (account && !qqPattern.test(account)) fail(400, '账号无效')
  return follow(req, res, 'napuketto@' + (account || '*') + '.service', level, q)
}
function pluginUnit(id) {
  if (typeof id !== 'string' || !pluginIdPattern.test(id)) fail(400, '插件无效')
  return 'dsbot-plugin@' + id + '.service'
}
export function streamPlugin(req, res, id) {
  return follow(req, res, pluginUnit(id))
}
export async function tailPluginLogs(id, limit = 100) {
  const unit = pluginUnit(id)
  if (!Number.isInteger(limit) || limit < 1 || limit > 1000) fail(400, '日志数量无效')
  const child = spawn(journal, ['-u', unit, '-n', String(limit), '-o', 'json', '--no-pager'],
    { stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 })
  const logs = []
  child.on('error', () => {})
  for await (const line of createInterface({ input: child.stdout })) {
    try {
      const log = parseLog(JSON.parse(line))
      if (log) logs.push(pluginLog(log))
    } catch {}
  }
  // Some systems restrict journal files to root despite journal group membership.
  if (!logs.length && !process.env.DSBOT_JOURNALCTL) {
    try {
      const result = await run(['plugin-logs', id, String(limit)])
      for (const entry of result.entries || []) {
        const log = parseLog(entry)
        if (log) logs.push(pluginLog(log))
      }
    } catch {}
  }
  return logs
}
const pluginLog = ({ time, level, msg }) => ({ time, level, msg })
function follow(req, res, unit, level, q = '') {
  const child = spawn(
    journal,
    [
      '-u',
      unit,
      '-n',
      '200',
      '-f',
      '-o',
      'json',
      '--no-pager',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  )
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'X-Accel-Buffering': 'no',
  })
  res.write(': connected\n\n')
  const timer = setInterval(
    () => (session(req) ? res.write(': ping\n\n') : res.end()),
    15000,
  )
  res.on('close', () => {
    clearInterval(timer)
    child.kill()
  })
  child.on('error', () => res.end())
  child.on('close', () => res.end())
  createInterface({ input: child.stdout }).on('line', (line) => {
    try {
      const l = parseLog(JSON.parse(line))
      if (
        l &&
        (!level || l.level === level) &&
        l.msg.toLowerCase().includes(q) &&
        session(req)
      ) {
        if (!res.write('data: ' + JSON.stringify(unit.startsWith('dsbot-plugin@') ? pluginLog(l) : l) + '\n\n')) res.end()
      }
    } catch {}
  })
}
