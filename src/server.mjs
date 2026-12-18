import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { getConfig, importResults, openStore, packTasks, runTasks } from './workspace.mjs'

const files = new Map([
  ['/', ['../web/index.html', 'text/html']],
  ['/app.js', ['../dist/app.js', 'text/javascript']],
  ['/app.css', ['../dist/app.css', 'text/css']],
  ['/logo.svg', ['../web/logo.svg', 'image/svg+xml']],
])

const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '请求必须为 JSON')
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 8 * 1024 * 1024) fail(413, '请求过大，请分批处理')
    chunks.push(chunk)
  }
  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    fail(400, '请求内容不是有效的 JSON')
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, '需要 JSON 对象')
  return body
}

async function api(req, res, store) {
  if (req.method === 'GET' && req.url === '/api/revisions') {
    return { ...store.snapshot({ revisionsOnly: true }), config: getConfig() }
  }
  if (req.method === 'GET' && req.url === '/api/state') {
    return { ...store.snapshot(), config: getConfig() }
  }
  if (req.method !== 'POST') fail(405, '不支持此请求方式')
  const body = await readBody(req)
  const { id, revision, ids, revisions } = body
  if (['/api/update', '/api/clear', '/api/delete'].includes(req.url) && !Number.isSafeInteger(revision)) {
    fail(400, '缺少标签版本')
  }
  switch (req.url) {
    case '/api/selection':
      if (!Number.isSafeInteger(body.version) || body.version < 0) fail(400, '缺少有效的勾选版本')
      return store.setSelection(ids, body.version)
    case '/api/create': return store.create(body)
    case '/api/update': {
      const patch = Object.fromEntries(['title', 'color', 'prompt'].filter(key => Object.hasOwn(body, key))
        .map(key => [key, body[key]]))
      if (!Object.keys(patch).length) fail(400, '未提供要更新的字段')
      return store.update(id, patch, revision)
    }
    case '/api/clear': return store.clear(id, revision)
    case '/api/delete': return { ...store.remove(id, revision), selection: store.selection() }
    case '/api/pack': return packTasks(store, ids, revisions ?? {})
    case '/api/import': return importResults(store, body)
    case '/api/run': {
      const controller = new AbortController()
      res.once('close', () => { if (!res.writableEnded) controller.abort() })
      return await runTasks(store, ids, {
        provider: body.provider, mode: body.mode, revisions: revisions ?? {}, signal: controller.signal,
      })
    }
    default: fail(404, '找不到此接口')
  }
}

export async function startServer({ port = Number(process.env.AI_FLOW_PORT ?? 4317) } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('无效端口')
  if (!existsSync(new URL('../dist/app.js', import.meta.url))) await import('../scripts/build.mjs')
  const store = openStore()
  const server = createServer(async (req, res) => {
    const reply = (status, data) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify(data))
    }
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    try {
      const host = req.headers.host
      const port = server.address().port
      const allowed = ['127.0.0.1', 'localhost'].map(name => port === 80 ? name : name + ':' + port)
      if (!allowed.includes(host) || (req.headers.origin && req.headers.origin !== 'http://' + host)) {
        fail(403, '仅允许本地同源请求')
      }
      if (req.url.startsWith('/api/')) {
        const data = await api(req, res, store)
        reply(200, data)
      } else {
        const file = files.get(req.url.split('?')[0])
        if (req.method !== 'GET' || !file) fail(404, '找不到此页面')
        const content = await readFile(new URL(file[0], import.meta.url))
        res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' })
        res.end(content)
      }
    } catch (error) {
      if (!res.destroyed) reply(error.status || 500, { error: error.status ? error.message : '本地服务异常，请检查数据库和服务配置' })
    }
  })
  server.once('close', () => store.close())
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  }).catch(error => {
    store.close()
    throw error
  })
  console.log('AI Flow  http://127.0.0.1:' + server.address().port)
  return server
}
