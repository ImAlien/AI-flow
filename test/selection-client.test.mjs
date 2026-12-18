import test from 'node:test'
import assert from 'node:assert/strict'
import { createSelectionSync, loadWorkspace } from '../web/selection.js'
import { Store } from '../src/store.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.seed([{ title: '甲' }, { title: '乙' }])
  const [a, b] = db.list().map(task => task.id)
  async function request(endpoint, data) {
    if (endpoint === 'state') return db.snapshot()
    assert.equal(endpoint, 'selection')
    return db.setSelection(data.ids, data.version)
  }
  return { db, request, a, b }
}

test('只迁移一次旧勾选，忽略已删除和重复的 ID，明确清空后不会恢复', async t => {
  const { db, request, a, b } = fixture(t)
  const data = await loadWorkspace(request, () => [b, '已删除', a, b])
  assert.deepEqual(data.selection, { ids: [a, b], version: 1 })
  db.setSelection([])
  const again = await loadWorkspace(request, () => assert.fail('不应再次读取旧勾选'))
  assert.deepEqual(again.selection, { ids: [], version: 2 })
})

test('首次迁移与 CLI 同时操作时，旧选择不会覆盖 CLI 最新选择', async t => {
  const { db, request, a, b } = fixture(t)
  const data = await loadWorkspace(request, () => {
    db.setSelection([a])
    return [b]
  })
  assert.deepEqual(data.selection, { ids: [a], version: 1 })
})

test('连续勾选串行提交，忽略在途的轮询结果，失败时回到已确认的状态', async t => {
  const { db, request, a, b } = fixture(t)
  const start = db.setSelection([])
  const writes = []
  const renders = []
  const gate = Promise.withResolvers()
  const sync = createSelectionSync(async body => {
    writes.push(body)
    await gate.promise
    return request('selection', body)
  }, (ids, busy) => renders.push({ ids, busy }))
  sync.accept(start)
  const first = sync.change([a])
  await Promise.resolve()
  sync.change(ids => [...ids, b])
  sync.change(ids => ids.filter(id => id !== a))
  sync.accept({ ids: [], version: 9 })
  assert.deepEqual(renders.at(-1), { ids: [b], busy: true })
  gate.resolve()
  await first
  assert.deepEqual(writes, [{ ids: [a], version: 1 }, { ids: [b], version: 2 }])
  assert.deepEqual(db.selection().ids, [b])
  assert.deepEqual(renders.at(-1), { ids: [b], busy: false })
  const remote = db.setSelection([a])
  await assert.rejects(sync.change([]), { status: 409 })
  assert.equal(sync.pending, null)
  assert.deepEqual(renders.at(-1), { ids: [b], busy: false })
  sync.accept(remote)
  assert.deepEqual(renders.at(-1), { ids: [a], busy: false })
  await sync.change([])
  assert.deepEqual(db.selection().ids, [])
})
