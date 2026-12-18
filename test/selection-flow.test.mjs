import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { startServer } from '../src/server.mjs'

const cliPath = fileURLToPath(new URL('../bin/ai-flow.mjs', import.meta.url))

test('网页与 CLI 共享勾选，换选后仍按原批次回填', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ai-flow-selection-'))
  const env = process.env
  process.env = {
    ...env, AI_FLOW_DB: join(cwd, 'test.sqlite'), AI_FLOW_NO_SEED: '1', AI_FLOW_PROVIDER: 'demo',
    OPENAI_API_KEY: '', OPENAI_BASE_URL: '', ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '',
  }
  let server
  t.after(async () => {
    process.env = env
    await server?.[Symbol.asyncDispose]()
    rmSync(cwd, { recursive: true, force: true })
  })
  server = await startServer({ port: 0 })
  async function api(path, body, status = 200) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    assert.equal(response.status, status, data.error)
    return data
  }
  function cli(args, input = '', status = 0) {
    const run = spawnSync(process.execPath, [cliPath, ...args, '--json'], {
      cwd, env: process.env, encoding: 'utf8', input, timeout: 10000,
    })
    assert.ifError(run.error)
    assert.equal(run.status, status, run.stderr)
    if (status === 0) return JSON.parse(run.stdout)
  }

  const a = await api('create', { title: '翻译', prompt: '甲' })
  const b = await api('create', { title: '润色', prompt: '乙' })
  const c = await api('create', { title: '笔记', prompt: '丙' })
  assert.deepEqual((await api('state')).selection, { ids: [], version: 0 })
  const ids = [a.id, b.id]
  await api('selection', { ids }, 400)
  const selected = await api('selection', { ids, version: 0 })
  assert.deepEqual(selected, { ids, version: 1 })
  assert.deepEqual((await api('revisions')).selection, selected)
  assert.deepEqual(cli(['list', '--selected']).map(tab => tab.id), ids)
  const run = cli(['run', '--selected', '--provider', 'demo'])
  assert.deepEqual(run.tasks.map(tab => tab.id), ids)
  assert.deepEqual((await api('state')).tasks, [...run.tasks, c])

  const { batch, user } = cli(['pack', '--selected'])
  const tasks = JSON.parse(user).tasks
  assert.deepEqual(tasks.map(task => task.prompt), ['甲', '乙'])
  cli(['select', c.id])
  const changed = (await api('revisions')).selection
  assert.deepEqual(changed.ids, [c.id])
  assert.ok(changed.version > selected.version)
  await api('selection', { ids: [], version: selected.version }, 409)

  const results = tasks.reverse().map(({ id, prompt }) => ({ id, result: prompt + '的结果' }))
  cli(['import'], JSON.stringify({ batch, results }))
  const state = await api('state')
  assert.deepEqual(state.selection, changed)
  assert.deepEqual(state.tasks.slice(0, 2).map(tab => tab.history[1].result), ['甲的结果', '乙的结果'])
  assert.deepEqual(state.tasks[2], c)

  cli(['select', '--clear'])
  const empty = (await api('revisions')).selection
  assert.deepEqual(empty.ids, [])
  assert.ok(empty.version > changed.version)
  cli(['run', '--selected', '--provider', 'demo'], '', 1)
  assert.deepEqual((await api('state')).tasks, state.tasks)
})
