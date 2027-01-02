import fs from 'node:fs'
import { resolve, sep } from 'node:path'
import { createHash } from 'node:crypto'
import { pluginsDir, pluginIdPattern, fail } from './config.js'
import { getPlugin } from './plugin-manager.js'

export function pluginText(id, entry) {
  const root = resolve(pluginsDir, id)
  const path = resolve(root, entry)
  if (!pluginIdPattern.test(id) || !path.startsWith(root + sep) ||
      !fs.lstatSync(path, { throwIfNoEntry: false })?.isFile() || fs.realpathSync(path) !== path)
    fail(404, '插件文件不存在')
  return fs.readFileSync(path, 'utf8')
}
function hashes(html, tag) {
  const regex = new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '\\s*>', 'gi')
  const values = new Set()
  for (const [, content] of html.matchAll(regex)) {
    values.add("'sha256-" + createHash('sha256').update(content).digest('base64') + "'")
  }
  return values.size ? [...values].join(' ') : "'none'"
}
export function servePluginPage(res, pathname) {
  const [, , id, pageId, ...rest] = pathname.split('/')
  if (!id || !pluginIdPattern.test(id) || rest.length) fail(404, '页面不存在')
  const plugin = getPlugin(id)
  const page = plugin.manifest.pages.find(p => p.id === pageId)
  if (!plugin.enabled || !page) fail(404, '页面不存在')
  const html = pluginText(id, page.entry).replace(/\r\n?/g, '\n')
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "sandbox allow-scripts; default-src 'none'; script-src " +
      hashes(html, 'script') + '; style-src ' + hashes(html, 'style') +
      "; img-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'",
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
  })
  res.end(html)
}
