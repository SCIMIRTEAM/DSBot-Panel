import { servePluginPage } from './plugin-pages.js'
import { bootPlugins, shutdownPlugins } from './plugin-manager.js'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { root, bind, port, fail } from './config.js'
import { routes } from './routes.js'
import { subscribe } from './napuketto-api.js'
export const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; frame-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  )
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  try {
    const url = new URL(req.url, 'http://localhost')
    if (req.url.startsWith('/plugin-pages/') || url.pathname.startsWith('/plugin-pages/')) {
      if (req.method !== 'GET' || req.url.split('?')[0] !== url.pathname) fail(404, '页面不存在')
      return servePluginPage(res, url.pathname)
    }
    if (url.pathname.startsWith('/api/')) {
      let body = {}
      if (req.method !== 'GET') {
        if (
          req.headers.origin &&
          (!URL.canParse(req.headers.origin) || new URL(req.headers.origin).host !== req.headers.host)
        )
          fail(403, '来源无效')
        if (req.method === 'POST' && url.pathname === '/api/plugins/inspect-upload') {
          if (!/^application\/(zip|octet-stream)(?:;|$)/i.test(req.headers['content-type'] || ''))
            fail(415, '请提交 ZIP')
          const chunks = []
          let size = 0
          for await (const chunk of req) {
            size += chunk.length
            if (size > 10 * 1024 ** 2) fail(413, '请求过大')
            chunks.push(chunk)
          }
          body = Buffer.concat(chunks)
        } else {
          let raw = ''
          req.setEncoding('utf8')
          for await (const part of req) {
            raw += part
            if (raw.length > 65536) fail(413, '请求过大')
          }
          if (raw) {
            if (!/^application\/json\b/i.test(req.headers['content-type'] || ''))
              fail(415, '请提交 JSON')
            try {
              body = JSON.parse(raw)
            } catch {
              fail(400, 'JSON 无效')
            }
            if (!body || typeof body !== 'object' || Array.isArray(body))
              fail(400, '请求无效')
          }
        }
      }
      const value = await routes(req, res, url, body)
      if (value !== undefined) res.end(JSON.stringify(value))
      return
    }
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    const type = {
      '.js': 'text/javascript',
      '.html': 'text/html',
      '.css': 'text/css',
    }[extname(path)]
    if (!type || !/^[\w/-]+\.\w+$/.test(path) || req.method !== 'GET')
      fail(404, '未找到页面')
    const data = await readFile(join(root, path)).catch(() =>
      fail(404, '未找到页面'),
    )
    res.setHeader('Content-Type', type + '; charset=utf-8')
    res.end(data)
  } catch (e) {
    if (res.headersSent) return res.end()
    res.statusCode = e.status || 500
    if (!e.status) console.error('请求处理失败', req.method, req.url, e)
    const message = e.status ? e.message :
      '服务内部错误：' + String(e.name && e.name !== 'Error' ? e.name + ': ' : '') + String(e.message || e).slice(0, 800)
    res.end(JSON.stringify({ error: message }))
  }
})
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (process.getuid?.() === 0) throw Error('禁止以 root 运行面板')
  server.listen(port, bind)
  process.on('exit', shutdownPlugins)
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit(0))
  void bootPlugins()
  subscribe()
  setInterval(subscribe, 10000)
}
