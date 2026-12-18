import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../bin/ai-flow.mjs', import.meta.url))

function workspace(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'ai-flow-cli-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const env = {
    ...process.env,
    AI_FLOW_DB: join(cwd, 'test.sqlite'),
    AI_FLOW_NO_SEED: '1',
    AI_FLOW_PROVIDER: 'demo',
    OPENAI_API_KEY: '', OPENAI_BASE_URL: '',
    ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_BASE_URL: ''
  }
  function invoke(args, input = '', status = 0) {
    const run = spawnSync(process.execPath, [cli, ...args], { cwd, env, input, encoding: 'utf8', timeout: 10000 })
    assert.ifError(run.error)
    assert.equal(run.status, status, `${args.join(' ')}\n${run.stderr}\n${run.stdout}`)
    return run
  }
  const json = (args, input) => JSON.parse(invoke([...args, '--json'], input).stdout)
  const fails = (args, input) => {
    const { stdout, stderr } = invoke([...args, '--json'], input, 1)
    assert.equal(stdout, '')
    // Some Node 24 builds add SQLite's experimental warning to stderr.
    const { error } = JSON.parse(stderr.split(/\r?\n/).find(line => line.startsWith('{')))
    assert.ok(error)
    return error
  }
  return { cwd, invoke, json, fails }
}

test('CLI 在不同进程间保存标签，支持 UTF-8、标准输入、文件和文本输出', t => {
  const { cwd, invoke, json, fails } = workspace(t)
  assert.match(invoke([]).stdout, /ai-flow\.mjs/)
  assert.match(invoke(['serve', '--port', '65536'], '', 1).stderr, /65535/)
  assert.equal(json(['providers']).defaultProvider, 'demo')
  assert.deepEqual(json(['list']), [])
  const prompt = '请帮忙总结\n第一段 🌱\n第二段'
  const tab = json(['create', '--title', '总结', '--file', '-', '--color', 'green'], prompt)
  assert.equal(tab.prompt, prompt)
  assert.equal(tab.color, 'green')
  assert.match(invoke(['list']).stdout, /总结/)
  writeFileSync(join(cwd, '提示词.txt'), '\uFEFF新内容')
  const updated = json(['update', tab.id, '--file', '提示词.txt', '--title', '改名'])
  assert.equal(updated.prompt, '新内容')
  assert.match(invoke(['show', tab.id]).stdout, /改名[\s\S]*新内容/)
  fails(['update', tab.id, '--file', '-', '--prompt', '不应写入'])
  fails(['update', tab.id, '--title', '重复', '--title', '参数'])
  fails(['update', tab.id])
  fails(['delete', tab.id, '另一个ID'])
  assert.deepEqual(json(['show', tab.id]), updated)
  json(['delete', tab.id])
  assert.deepEqual(json(['list']), [])
})

test('CLI 运行两种批量模式，清空一个标签不影响另一标签', t => {
  const { json, fails } = workspace(t)
  const a = json(['create', '--title', 'A', '--prompt', '第一条'])
  const b = json(['create', '--title', 'B', '--prompt', '第二条'])
  const run = ['run', a.id, b.id, '--provider', 'demo']
  fails([...run, '--mode', 'unknown'])
  fails(['run', '--provider', 'demo'])
  const merged = json(run)
  assert.deepEqual(merged.tasks.map(tab => tab.history[0].batchId), [merged.batchId, merged.batchId])
  json(['update', a.id, '--prompt', '继续第一条'])
  const { tasks } = json([...run, '--mode', 'isolated'])
  assert.deepEqual(tasks[0].history.map(turn => turn.prompt), ['第一条', '继续第一条'])
  assert.deepEqual(tasks[1].history.map(turn => turn.prompt), ['第二条', '第二条'])
  const cleared = json(['clear', a.id])
  assert.equal(cleared.history.length, 0)
  assert.equal(cleared.prompt, '继续第一条')
  assert.deepEqual(json(['show', b.id]), tasks[1])
})

test('CLI 支持外部 AI 乱序回填、重复回填保护和含 batch 的管道输入', t => {
  const { cwd, invoke, json, fails } = workspace(t)
  const a = json(['create', '--title', 'A', '--prompt', '问题一'])
  const b = json(['create', '--title', 'B', '--prompt', '问题二'])
  const pack = ['pack', a.id, b.id]
  const output = [...pack, '--out', 'packet.json']
  invoke(output)
  const original = readFileSync(join(cwd, 'packet.json'), 'utf8')
  fails(output)
  assert.equal(readFileSync(join(cwd, 'packet.json'), 'utf8'), original)
  const { tasks } = JSON.parse(JSON.parse(original).user)
  const results = [{ id: tasks[1].id, result: '回答二' }, { id: tasks[0].id, result: '回答一' }]
  const reply = JSON.stringify({ results })
  writeFileSync(join(cwd, 'reply.json'), '\x60\x60\x60json\n' + reply + '\n\x60\x60\x60')
  const command = ['import', '--batch', 'packet.json', '--file', 'reply.json']
  const saved = json(command)
  assert.equal(saved.batchId, JSON.parse(original).batch.id)
  assert.deepEqual(saved.tasks.map(tab => tab.history[0].result), ['回答一', '回答二'])
  fails(command)
  const { batch } = json(pack)
  fails(['import'], JSON.stringify({ batch, results }))
  const fresh = batch.tasks.map(({ replyId }, i) => ({ id: replyId, result: '新回答' + i }))
  fails(['import'], JSON.stringify({ batch, results: [fresh[0]] }))
  const next = json(['import'], JSON.stringify({ batch, results: fresh }))
  assert.deepEqual(next.tasks.map(tab => tab.history.length), [2, 2])
})

test('CLI 按已勾选的标签打包，改选后仍回填原批次，下一次运行使用新勾选', t => {
  const { cwd, invoke, json } = workspace(t)
  const first = json(['create', '--title', 'A'])
  const a = json(['update', first.id, '--prompt', '问题一'])
  const b = json(['create', '--title', 'B', '--prompt', '问题二'])
  const c = json(['create', '--title', 'C', '--prompt', '第三条只在改选后运行'])
  const selection = json(['select', b.id, a.id])
  assert.deepEqual(selection.ids, [a.id, b.id])
  assert.ok(Number.isSafeInteger(selection.version))
  assert.deepEqual(json(['list', '--selected']), [a, b])
  assert.ok(!invoke(['list', '--selected']).stdout.includes(c.id))

  invoke(['pack', '--selected', '--out', 'selected.json'])
  const { batch, user } = JSON.parse(readFileSync(join(cwd, 'selected.json'), 'utf8'))
  assert.deepEqual(batch.tasks.map(({ id, revision }) => [id, revision]), [[a.id, a.revision], [b.id, b.revision]])
  assert.deepEqual(JSON.parse(user).tasks, [a, b].map(({ title, prompt }, index) =>
    ({ id: batch.tasks[index].replyId, title, prompt, history: [] })))

  assert.ok(json(['select', c.id]).version > selection.version)
  const results = batch.tasks.map(({ replyId }, i) => ({ id: replyId, result: '回复' + i })).reverse()
  const saved = json(['import', '--batch', 'selected.json'], JSON.stringify({ results }))
  assert.equal(saved.batchId, batch.id)
  assert.deepEqual(saved.tasks.map(tab => [tab.id, tab.history[0].result]), [[a.id, '回复0'], [b.id, '回复1']])
  assert.deepEqual(json(['list', '--selected']), [c])
  const { tasks } = json(['run', '--selected', '--provider', 'demo', '--mode', 'isolated'])
  assert.deepEqual(tasks.map(tab => tab.id), [c.id])
  assert.equal(tasks[0].history[0].prompt, c.prompt)
  assert.deepEqual(json(['list']), [...saved.tasks, ...tasks])
})

test('CLI 勾选、清空和删除互不混用，空勾选禁止运行或导出全部标签', t => {
  const { cwd, json, fails } = workspace(t)
  const a = json(['create', '--title', 'A', '--prompt', '甲'])
  const b = json(['create', '--title', 'B', '--prompt', '乙'])
  json(['select', a.id, b.id])
  fails(['select'])
  fails(['select', '--clear', a.id])
  fails(['select', a.id, '不存在'])
  fails(['select', b.id, b.id])
  fails(['list', '--selected', a.id])
  fails(['run', a.id, '--selected', '--provider', 'demo'])
  fails(['pack', '--selected', b.id])
  fails(['import', '--selected'], '{}')
  assert.deepEqual(json(['list', '--selected']), [a, b])

  json(['delete', a.id])
  assert.deepEqual(json(['list', '--selected']), [b])
  const { tasks } = json(['run', '--selected', '--provider', 'demo'])
  assert.deepEqual(json(['select', '--clear']).ids, [])
  assert.deepEqual(json(['list', '--selected']), [])
  assert.match(fails(['run', '--selected', '--provider', 'demo']), /勾选/)
  assert.match(fails(['pack', '--selected', '--out', 'empty.json']), /勾选/)
  assert.equal(existsSync(join(cwd, 'empty.json')), false)
  assert.deepEqual(json(['list']), tasks)
  assert.equal(json(['pack', b.id]).batch.tasks[0].id, b.id)
})
