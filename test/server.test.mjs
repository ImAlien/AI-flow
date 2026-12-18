import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { json } from 'node:stream/consumers'
import test from 'node:test'
import { startServer } from '../src/server.mjs'

const origin = server => 'http://127.0.0.1:' + server.address().port
const selection = tasks => ({
  ids: tasks.map(task => task.id),
  revisions: Object.fromEntries(tasks.map(task => [task.id, task.revision])),
})

test('工作台通过本地模拟模型合并、拆分和隔离任务', async t => {
  const calls = []
  let badId = false
  let beforeReply
  const model = createServer(async (req, res) => {
    if (req.url !== '/v1/chat/completions' || req.headers.authorization !== 'Bearer fake') {
      return res.writeHead(400).end()
    }
    const { messages } = await json(req)
    const { tasks } = JSON.parse(messages.at(-1).content)
    calls.push(tasks)
    await beforeReply?.()
    const results = tasks.map(({ id, prompt }) => ({ id, result: '回答' + prompt })).reverse()
    if (badId) results.at(-1).id = 'unexpected'
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }))
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  t.after(() => model[Symbol.asyncDispose]())
  const env = process.env
  process.env = {
    ...env, AI_FLOW_DB: ':memory:', AI_FLOW_NO_SEED: '1', AI_FLOW_PROVIDER: 'openai',
    OPENAI_API_KEY: 'fake', OPENAI_BASE_URL: origin(model), OPENAI_MODEL: 'local-test',
    ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_API_KEY: '',
  }
  t.after(() => { process.env = env })
  const app = await startServer({ port: 0 })
  t.after(() => app[Symbol.asyncDispose]())
  const localFetch = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url, options) => {
    assert.ok([origin(model), origin(app)].includes(new URL(url).origin))
    return localFetch(url, options)
  })
  async function api(path, body, status = 200, headers = {}) {
    const response = await fetch(origin(app) + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    assert.equal(response.status, status, data.error)
    return data
  }

  const a = await api('create', { title: '同名', prompt: '甲' })
  const b = await api('create', { title: '同名', prompt: '乙' })
  const unselected = await api('create', { title: '私有', prompt: '不发送' })
  const initial = selection([a, b])
  assert.deepEqual((await api('revisions')).revisions, [a, b, unselected].map(({ id, revision }) => ({ id, revision })))
  const merged = await api('run', { ...initial, mode: 'merged' })
  assert.deepEqual(calls.map(tasks => tasks.map(task => task.id)), [[a.id, b.id]])
  assert.deepEqual(merged.tasks.map(task => task.history[0].result), ['回答甲', '回答乙'])

  await api('run', initial, 409)
  await api('run', selection(merged.tasks), 403, { origin: 'https://example.test' })
  assert.equal(calls.length, 1)

  const isolated = await api('run', { ...selection(merged.tasks), mode: 'isolated' })
  assert.equal(calls.length, 3)
  for (const { id, title, prompt } of [a, b]) {
    const call = calls.slice(1).find(tasks => tasks[0].id === id)
    assert.deepEqual(call, [{ id, title, prompt, history: [{ prompt, result: '回答' + prompt }] }])
  }
  badId = true
  await api('run', { ...selection(isolated.tasks), mode: 'merged' }, 502)
  assert.deepEqual((await api('state')).tasks, [...isolated.tasks, unselected])

  // Simulate a clear from another client while the first request is in flight.
  badId = false
  const [first, second] = isolated.tasks
  beforeReply = () => api('clear', { id: second.id, revision: second.revision })
  const prior = calls.length
  await api('run', { ...selection(isolated.tasks), mode: 'isolated' }, 409)
  assert.equal(calls.length, prior + 1)
  const current = await api('state')
  assert.deepEqual(current.tasks[0], first)
  assert.deepEqual(current.tasks[1].history, [])

  const packet = await api('pack', selection(current.tasks.slice(0, 2)))
  const results = JSON.parse(packet.user).tasks.reverse().map(t => ({ id: t.id, result: t.prompt + '的回答' }))
  const saved = await api('import', { batch: packet.batch, results: JSON.stringify({ results }) })
  assert.deepEqual(saved.tasks.map(t => t.history.at(-1).result), ['甲的回答', '乙的回答'])
  assert.equal(calls.length, prior + 1)
})
