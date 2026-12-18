import assert from 'node:assert/strict'
import test from 'node:test'
import { buildPacket, examples, invoke, parseResults, providers } from '../src/ai.mjs'

const tasks = [
  { id: 'a', title: '标签', prompt: '续写', history: [{ prompt: '苹果', result: '红色' }] },
  { id: 'b', title: '标签', prompt: '翻译 "A"\nB', history: [] },
]
const first = { id: 'a', result: '  保留缩进\n第二行' }
const second = { id: 'b', result: 'B' }
const answer = JSON.stringify({ results: [second, first] })

function mockProvider(t, env, handler) {
  const keys = [
    'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'ANTHROPIC_MODEL',
    'OPENAI_BASE_URL', 'OPENAI_API_KEY', 'OPENAI_MODEL',
  ]
  for (const key of keys) {
    const saved = process.env[key]
    t.after(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
    if (env[key]) process.env[key] = env[key]
    else delete process.env[key]
  }
  return t.mock.method(globalThis, 'fetch', handler || (() => assert.fail('不应调用网络')))
}

test('任务仅包含各自的对话和允许发送的字段', () => {
  const [a, b] = structuredClone(tasks)
  a.history[0].batchId = 'local metadata'
  const packet = buildPacket([{ ...a, revision: 4, otherTabs: [b] }, b])
  assert.deepEqual(JSON.parse(packet.user), { tasks })
  assert.match(packet.system, /每个 id 恰好出现一次/)
  assert.throws(() => buildPacket([]), /至少/)
  assert.throws(() => buildPacket([a, a]), /重复/)
  assert.throws(() => buildPacket([{ ...a, prompt: ' ' }]), /提示词/)
})

test('按 ID 将乱序响应还原，接受围栏并保留结果原文', () => {
  const ids = tasks.map(({ id }) => ({ id }))
  for (const content of [answer, '```JSON\r\n' + answer + '\r\n```', '  ```\n' + answer + '\n```  ']) {
    assert.deepEqual(parseResults(content, ids), [first, second])
  }
})

test('拒绝缺失、重复、未知或格式错误的结果，不能部分回填', () => {
  const parse = results => parseResults(JSON.stringify({ results }), tasks)
  assert.throws(() => parse([first]), /缺少/)
  assert.throws(() => parse([first, first]), /重复/)
  assert.throws(() => parse([first, { id: 'c', result: 'C' }]), /未知/)
  for (const result of [null, {}, 1, '   ', 'a\0b']) {
    assert.throws(() => parse([first, { id: 'b', result }]), /字符串/)
  }
  assert.throws(() => parseResults('说明' + answer, tasks), /JSON/)
  assert.throws(() => parseResults('{}', tasks), /results/)
  assert.throws(() => parseResults(' ', tasks), /为空/)
})

test('演示仅使用本标签的提示词与历史，无配置时不访问网络', async t => {
  const fetch = mockProvider(t, {})
  assert.deepEqual(providers().filter(p => p.available).map(p => p.id), ['demo'])
  const [a, b] = await invoke(tasks, 'demo')
  assert.match(a.result, /苹果/)
  assert.doesNotMatch(a.result, /翻译/)
  assert.doesNotMatch(b.result, /苹果/)
  const samples = await invoke(examples.map((sample, i) => ({ ...sample, id: String(i) })), 'demo')
  assert.match(samples[0].result, /核心结论/)
  assert.ok(samples.every(item => !item.result.includes('回显')))
  await assert.rejects(invoke(tasks, 'openai'), /配置/)
  await assert.rejects(invoke(tasks, 'unknown'), /未知/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('OpenAI 合并请求一次，支持路径前缀、环境变量模型和鉴权', async t => {
  const fetch = mockProvider(t, {
    OPENAI_BASE_URL: 'https://example.test/proxy/v1/',
    OPENAI_API_KEY: 'mock-key',
    OPENAI_MODEL: 'test-model',
  }, () => Response.json({ choices: [{ message: { content: answer } }] }))
  assert.equal(providers()[0].id, 'openai')
  assert.doesNotMatch(JSON.stringify(providers()), /mock-key|example.test/)
  assert.deepEqual(await invoke(tasks, 'openai'), [first, second])
  assert.equal(fetch.mock.callCount(), 1)
  const [url, opts] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://example.test/proxy/v1/chat/completions')
  assert.equal(opts.headers.Authorization, 'Bearer mock-key')
  const { model, messages } = JSON.parse(opts.body)
  assert.equal(model, 'test-model')
  assert.deepEqual(messages.map(item => item.role), ['system', 'user'])
  assert.deepEqual(JSON.parse(messages[1].content).tasks, tasks)
})

test('本地兼容接口可免密，任务取消时不发送请求', async t => {
  const fetch = mockProvider(t, { OPENAI_BASE_URL: 'http://127.0.0.1:1234' },
    () => Response.json({ choices: [{ message: { content: answer } }] }))
  await assert.rejects(invoke(tasks, 'openai', { signal: AbortSignal.abort() }), { name: 'AbortError' })
  await invoke(tasks, 'openai')
  assert.equal(fetch.mock.callCount(), 1)
  const [url, opts] = fetch.mock.calls[0].arguments
  assert.equal(url, 'http://127.0.0.1:1234/v1/chat/completions')
  assert.equal(opts.headers.Authorization, undefined)
})

test('Anthropic 合并请求一次，支持两种鉴权，只读取文本块', async t => {
  const fetch = mockProvider(t, {
    ANTHROPIC_AUTH_TOKEN: 'mock-token',
    ANTHROPIC_API_KEY: 'mock-key',
    ANTHROPIC_BASE_URL: 'https://example.test/anthropic/',
    ANTHROPIC_MODEL: 'my-model',
  }, () => Response.json({ content: [{ type: 'thinking' }, { type: 'text', text: answer }] }))
  assert.deepEqual(await invoke(tasks, 'anthropic'), [first, second])
  assert.equal(fetch.mock.callCount(), 1)
  const [url, opts] = fetch.mock.calls[0].arguments
  assert.equal(url, 'https://example.test/anthropic/v1/messages')
  assert.equal(opts.headers.Authorization, 'Bearer mock-token')
  assert.equal(opts.headers['x-api-key'], undefined)
  const { model, system, messages } = JSON.parse(opts.body)
  assert.equal(model, 'my-model')
  assert.equal(system, buildPacket(tasks).system)
  assert.deepEqual(JSON.parse(messages[0].content).tasks, tasks)
  delete process.env.ANTHROPIC_AUTH_TOKEN
  process.env.ANTHROPIC_BASE_URL = 'https://example.test/v1/messages'
  await invoke(tasks, 'anthropic')
  const [url2, opts2] = fetch.mock.calls[1].arguments
  assert.equal(url2, 'https://example.test/v1/messages')
  assert.equal(opts2.headers['x-api-key'], 'mock-key')
})

test('不泄露服务端错误、原始返回值、凭据和 URL，不自动重试', async t => {
  const fetch = mockProvider(t, { OPENAI_API_KEY: 'mock-key' }, () => new Response('mock-key', { status: 401 }))
  await assert.rejects(invoke(tasks, 'openai'), /^Error: OpenAI 兼容 请求失败（HTTP 401），请检查 API 凭据$/)
  fetch.mock.mockImplementation(() => { throw new Error('mock-key') })
  await assert.rejects(invoke(tasks, 'openai'), /^Error: 无法连接 OpenAI 兼容，请检查网络和服务地址$/)
  fetch.mock.mockImplementation(() => Response.json({ choices: [{ finish_reason: 'length' }] }))
  await assert.rejects(invoke(tasks, 'openai'), /长度限制/)
  assert.equal(fetch.mock.callCount(), 3)
})
