import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Store } from '../src/store.mjs'

const batch = { batchId: 'b1', provider: 'demo', model: 'local' }

function database(t, filename = ':memory:') {
  const store = new Store(filename)
  t.after(() => store.close())
  return store
}

test('标签保留提示词原文，按创建顺序读取，按 ID 编辑和删除', t => {
  const store = database(t)
  const first = store.create({ title: '  写作 ', prompt: '  中文\n', color: 'orange' })
  const second = store.create({ title: '写作' })
  assert.notEqual(first.id, second.id)
  assert.match(first.id, /^t_[\w-]+$/)
  assert.equal(first.title, '写作')
  assert.equal(first.prompt, '  中文\n')
  assert.equal(second.color, 'blue')
  assert.equal(second.prompt, '')
  for (const patch of [{ title: ' ' }, { prompt: false }, { color: 'red' }, { prompt: 'a\0b' }]) {
    assert.throws(() => store.update(first.id, patch), { status: 400 })
  }
  const next = store.update(first.id, { title: '邮件' }, first.revision)
  assert.equal(next.prompt, first.prompt)
  assert.equal(next.revision, first.revision + 1)
  assert.deepEqual(store.list(), [next, second])
  assert.throws(() => store.remove(first.id, first.revision), { status: 409 })
  assert.deepEqual(store.remove(first.id), { id: first.id })
  assert.throws(() => store.get(first.id), { status: 404 })
  assert.deepEqual(store.list(), [second])
})

test('同名任务按 ID 回填，历史独立，清空只影响目标标签', t => {
  const store = database(t)
  const a = store.create({ title: '翻译', prompt: '甲' })
  const b = store.create({ title: '翻译', prompt: '乙' })
  const [savedA, savedB] = store.saveBatch([a, b], [
    { id: b.id, result: 'B' }, { id: a.id, result: 'A' }
  ], batch)
  assert.deepEqual(store.list(), [savedA, savedB])
  assert.deepEqual(savedA.history, [{ ...batch, prompt: '甲', result: 'A', createdAt: savedA.updatedAt }])
  assert.deepEqual(savedB.history, [{ ...batch, prompt: '乙', result: 'B', createdAt: savedB.updatedAt }])
  const next = store.update(a.id, { prompt: '丙' })
  const [again] = store.saveBatch([next], [{ id: a.id, result: 'C' }], { ...batch, batchId: 'b2' })
  assert.deepEqual(again.history.map(h => [h.prompt, h.result]), [['甲', 'A'], ['丙', 'C']])
  assert.throws(() => store.clear(a.id, next.revision), { status: 409 })
  const cleared = store.clear(a.id, again.revision)
  assert.deepEqual(cleared.history, [])
  assert.equal(cleared.prompt, '丙')
  assert.deepEqual(store.get(b.id), savedB)
  store.remove(b.id)
  assert.deepEqual(store.list(), [cleared])
})

test('不完整、错误或重复的结果整批拒绝', t => {
  const store = database(t)
  const a = store.create({ title: '甲' })
  const b = store.create({ title: '乙' })
  const first = { id: a.id, result: 'A' }
  const second = { id: b.id, result: 'B' }
  for (const results of [
    [], [first], [first, first], [first, { id: 'other', result: 'B' }],
    [first, { id: b.id, result: ' ' }], [first, second, second]
  ]) {
    assert.throws(() => store.saveBatch([a, b], results, batch), { status: 400 })
  }
  assert.throws(() => store.saveBatch([a, a], [first, second], batch), { status: 400 })
  assert.throws(() => store.saveBatch([a, b], [first, second], {}), { status: 400 })
  assert.deepEqual(store.list(), [a, b])
  const [written] = store.saveBatch([b], [second], batch)
  assert.throws(() => store.saveBatch([a, written], [first, second], batch), { status: 409 })
  assert.deepEqual(store.list(), [a, written])
})

test('另一个进程更新、清空或删除后，过期快照无法部分写回', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-flow-store-'))
  const filename = join(dir, 'folder', 'tasks.sqlite')
  const store = new Store(filename)
  try {
    const a = store.create({ title: '甲' })
    const b = store.create({ title: '乙' })
    const results = [{ id: a.id, result: 'A' }, { id: b.id, result: 'B' }]
    const moduleUrl = new URL('../src/store.mjs', import.meta.url).href
    for (const action of ['update', 'clear', 'remove']) {
      const snapshot = store.list()
      execFileSync(process.execPath, ['--input-type=module', '-e', `
        import { Store } from ${JSON.stringify(moduleUrl)}
        const [, file, id, action] = process.argv
        const db = new Store(file)
        if (action === 'update') db.update(id, { prompt: 'new' })
        else db[action](id)
        db.close()
      `, filename, b.id, action])
      assert.throws(() => store.saveBatch(snapshot, results, batch), { status: 409 })
      assert.deepEqual(store.get(a.id), a)
    }
    store.close()
    const reopened = new Store(filename)
    try {
      assert.deepEqual(reopened.list(), [a])
    } finally {
      reopened.close()
    }
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('示例只初始化一次，删除后不复活，也不覆盖 CLI 创建的标签', t => {
  const store = database(t)
  const createdAt = '2026-12-01T11:00:00.000Z'
  const history = [{ ...batch, prompt: '甲', result: 'A', createdAt }]
  const entries = [{ title: '示例', createdAt, history }]
  assert.throws(() => store.seed([...entries, { title: ' ' }]), { status: 400 })
  assert.deepEqual(store.list(), [])
  const [seeded] = store.seed(entries)
  assert.equal(seeded.createdAt, createdAt)
  assert.deepEqual(seeded.history, history)
  assert.deepEqual(store.seed(entries), [seeded])
  store.remove(seeded.id)
  assert.deepEqual(store.seed(entries), [])
  const other = database(t)
  const custom = other.create({ title: '用户标签' })
  assert.deepEqual(other.seed(entries), [custom])
})

test('未初始化与主动清空可区分，勾选按标签创建顺序且不影响内容版本', t => {
  const store = database(t)
  const [a, b, c] = store.seed([{ title: '甲' }, { title: '乙' }, { title: '丙' }])
  assert.deepEqual(store.selection(), { ids: [], version: 0 })
  assert.deepEqual(store.listSelected(), [])
  assert.deepEqual(store.setSelection([], 0), { ids: [], version: 1 })
  const selection = { ids: [a.id, c.id], version: 2 }
  assert.deepEqual(store.setSelection([c.id, a.id], 1), selection)
  assert.deepEqual(store.setSelection([a.id, c.id], 2), selection)
  assert.deepEqual(store.list(), [a, b, c])
  assert.deepEqual(store.listSelected(), [a, c])

  const [first, , third] = store.saveBatch([a, b, c], [
    { id: a.id, result: 'A' }, { id: b.id, result: 'B' }, { id: c.id, result: 'C' }
  ], batch)
  assert.deepEqual(store.listSelected(), [first, third])
  const updated = store.update(a.id, { prompt: '更新' })
  const cleared = store.clear(c.id)
  store.create({ title: '丁' })
  assert.deepEqual(store.listSelected(), [updated, cleared])
  assert.deepEqual(store.selection(), selection)
  assert.deepEqual(store.snapshot(), { tasks: store.list(), selection })
  assert.deepEqual(store.snapshot({ revisionsOnly: true }), {
    revisions: store.list().map(({ id, revision }) => ({ id, revision })), selection
  })
  assert.deepEqual(store.setSelection([]), { ids: [], version: 3 })
  assert.deepEqual(store.listSelected(), [])
})

test('无效勾选和过期版本不会造成部分更新', t => {
  const store = database(t)
  const a = store.create({ title: '甲' })
  const b = store.create({ title: '乙' })
  const original = store.setSelection([a.id])
  for (const ids of [null, {}, a.id, [a.id, a.id], [null], [1], [' '], ['x\0y']]) {
    assert.throws(() => store.setSelection(ids), { status: 400 })
  }
  for (const version of [-1, 1.5, '1', null]) {
    assert.throws(() => store.setSelection([], version), { status: 400 })
  }
  assert.throws(() => store.setSelection([b.id, 'missing']), { status: 404 })
  assert.throws(() => store.setSelection([a.id], 0), { status: 409 })
  assert.deepEqual(store.selection(), original)
  assert.deepEqual(store.listSelected(), [a])
})

test('删除已选标签只移除对应勾选，其他删除不改变勾选版本', t => {
  const store = database(t)
  const [a, b, c] = store.seed([{ title: '甲' }, { title: '乙' }, { title: '丙' }])
  const original = store.setSelection([b.id, c.id])
  store.remove(a.id)
  assert.deepEqual(store.selection(), original)
  assert.throws(() => store.remove(b.id, b.revision + 1), { status: 409 })
  assert.deepEqual(store.selection(), original)
  store.remove(b.id)
  assert.deepEqual(store.selection(), { ids: [c.id], version: 2 })
  assert.deepEqual(store.listSelected(), [c])
  store.remove(c.id)
  assert.deepEqual(store.selection(), { ids: [], version: 3 })
  assert.deepEqual(store.listSelected(), [])
})

test('旧库升级保留原内容，跨进程共享勾选并拒绝陈旧操作', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-flow-selection-'))
  const filename = join(dir, 'existing.sqlite')
  const legacy = new DatabaseSync(filename)
  try {
    legacy.exec(`
      CREATE TABLE tabs (id TEXT PRIMARY KEY, title TEXT, prompt TEXT, color TEXT,
        createdAt TEXT, updatedAt TEXT, revision INTEGER);
      CREATE TABLE history (tabId TEXT REFERENCES tabs(id) ON DELETE CASCADE,
        batchId TEXT, prompt TEXT, result TEXT, provider TEXT, model TEXT,
        createdAt TEXT, UNIQUE (tabId, batchId));
      CREATE TABLE flags (name TEXT PRIMARY KEY);
      INSERT INTO flags VALUES ('initialized');
      INSERT INTO tabs VALUES ('old', '旧标签', '甲', 'blue', '2026-01-01', '2026-01-02', 4);
      INSERT INTO history VALUES ('old', 'b1', '甲', 'A', 'demo', 'local', '2026-01-02');
    `)
    legacy.close()
    const store = new Store(filename)
    try {
      const [existing] = store.seed([{ title: '新示例' }])
      assert.equal(existing.revision, 4)
      assert.equal(existing.history[0].result, 'A')
      assert.deepEqual(store.selection(), { ids: [], version: 0 })
      const seen = store.setSelection([existing.id], 0)
      const moduleUrl = new URL('../src/store.mjs', import.meta.url).href
      execFileSync(process.execPath, ['--input-type=module', '-e', `
        import { Store } from ${JSON.stringify(moduleUrl)}
        const db = new Store(process.argv[1])
        if (db.listSelected()[0]?.history[0].result !== 'A') throw Error('未读取到勾选历史')
        db.setSelection([], 1)
        db.close()
      `, filename])
      assert.throws(() => store.setSelection([existing.id], seen.version), { status: 409 })
      assert.deepEqual(store.selection(), { ids: [], version: 2 })
      assert.deepEqual(store.get(existing.id), existing)
    } finally {
      store.close()
    }
  } finally {
    if (legacy.isOpen) legacy.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
