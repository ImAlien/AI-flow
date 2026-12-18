import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const colors = new Set(['blue', 'violet', 'orange', 'green', 'pink', 'cyan'])
const selectedTabs = 'WHERE id IN (SELECT tabId FROM selected_tabs)'

function fail(status, message) {
  throw Object.assign(new Error(message), { status })
}

function text(value, label, allowEmpty = false) {
  if (typeof value !== 'string' || value.includes('\0') || (!allowEmpty && !value.trim())) {
    fail(400, `${label}格式无效`)
  }
  return value
}

function timestamp(value = Date.now()) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) fail(400, '时间格式无效')
  return date.toISOString()
}

function fields(input, defaults = { prompt: '', color: 'blue' }) {
  const { title = defaults.title, prompt = defaults.prompt, color = defaults.color } = input ?? {}
  if (!colors.has(color)) fail(400, '标签颜色无效')
  return [text(title, '标签名称').trim(), text(prompt, '提示词', true), color]
}

function databaseError(error) {
  // SQLITE_BUSY and SQLITE_LOCKED, including their extended result codes.
  if ([5, 6].includes(error.errcode & 255)) fail(503, '数据库繁忙，请稍后重试')
  throw error
}

export class Store {
  #db

  constructor(filename) {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true })
    this.#db = new DatabaseSync(filename)
    try {
      this.#db.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS tabs (
          id TEXT PRIMARY KEY NOT NULL,
          title TEXT NOT NULL,
          prompt TEXT NOT NULL,
          color TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL,
          revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS history (
          tabId TEXT NOT NULL REFERENCES tabs(id) ON DELETE CASCADE,
          batchId TEXT NOT NULL,
          prompt TEXT NOT NULL,
          result TEXT NOT NULL,
          provider TEXT NOT NULL,
          model TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          UNIQUE (tabId, batchId)
        );
        CREATE TABLE IF NOT EXISTS flags (name TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS selected_tabs (
          tabId TEXT PRIMARY KEY NOT NULL REFERENCES tabs(id) ON DELETE CASCADE
        );
        CREATE TABLE IF NOT EXISTS selection_state (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          version INTEGER NOT NULL
        );
        INSERT OR IGNORE INTO selection_state VALUES (1, 0);
        CREATE TRIGGER IF NOT EXISTS selected_tab_removed
        BEFORE DELETE ON tabs WHEN EXISTS (SELECT 1 FROM selected_tabs WHERE tabId = OLD.id)
        BEGIN
          UPDATE selection_state SET version = version + 1;
        END;
      `)
    } catch (error) {
      this.close()
      databaseError(error)
    }
  }

  close() {
    if (this.#db.isOpen) this.#db.close()
  }

  // Acquire the writer lock before inspecting revisions. Reads use one snapshot
  // for both the tab and history queries, even when a CLI process is writing.
  #transaction(work, write = true) {
    try {
      this.#db.exec(write ? 'BEGIN IMMEDIATE' : 'BEGIN')
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      databaseError(error)
    }
  }

  #list(selectedOnly = false) {
    const tabs = new Map()
    const tabFilter = selectedOnly ? selectedTabs : ''
    const turnFilter = selectedOnly ? 'WHERE tabId IN (SELECT tabId FROM selected_tabs)' : ''
    for (const row of this.#db.prepare(`SELECT * FROM tabs ${tabFilter} ORDER BY rowid`).iterate()) {
      tabs.set(row.id, { ...row, history: [] })
    }
    for (const { tabId, ...turn } of this.#db.prepare(`SELECT * FROM history ${turnFilter} ORDER BY rowid`).iterate()) {
      tabs.get(tabId).history.push(turn)
    }
    return [...tabs.values()]
  }

  list() {
    return this.#transaction(() => this.#list(), false)
  }

  listSelected() {
    return this.#transaction(() => this.#list(true), false)
  }

  #selection() {
    const { version } = this.#db.prepare('SELECT version FROM selection_state').get()
    const rows = this.#db.prepare(`SELECT id FROM tabs ${selectedTabs} ORDER BY rowid`).all()
    return { ids: rows.map(row => row.id), version }
  }

  selection() {
    return this.#transaction(() => this.#selection(), false)
  }

  setSelection(ids, expectedVersion) {
    if (!Array.isArray(ids)) fail(400, '勾选的标签 ID 必须为数组')
    for (const id of ids) text(id, '标签 ID')
    const selected = new Set(ids)
    if (selected.size !== ids.length) fail(400, '勾选的标签 ID 不能重复')
    if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0)) {
      fail(400, '勾选版本无效')
    }
    return this.#transaction(() => {
      const current = this.#selection()
      if (expectedVersion !== undefined && expectedVersion !== current.version) {
        fail(409, '勾选状态已更新，请刷新后重试')
      }
      // Version zero means the browser has not yet migrated its saved selection.
      if (current.version && current.ids.length === ids.length && current.ids.every(id => selected.has(id))) {
        return current
      }
      this.#db.exec('DELETE FROM selected_tabs')
      const insert = this.#db.prepare('INSERT INTO selected_tabs (tabId) SELECT id FROM tabs WHERE id = ?')
      for (const id of ids) {
        if (!insert.run(id).changes) fail(404, '所选标签不存在或已删除')
      }
      this.#db.exec('UPDATE selection_state SET version = version + 1')
      return this.#selection()
    })
  }

  #revisions() {
    return this.#db.prepare('SELECT id, revision FROM tabs ORDER BY rowid').all()
      .map(({ id, revision }) => ({ id, revision }))
  }

  revisions() {
    return this.#transaction(() => this.#revisions(), false)
  }

  snapshot({ revisionsOnly = false } = {}) {
    return this.#transaction(() => {
      const selection = this.#selection()
      return revisionsOnly ? { revisions: this.#revisions(), selection } : { tasks: this.#list(), selection }
    }, false)
  }

  #tab(id, expectedRevision) {
    const row = this.#db.prepare('SELECT * FROM tabs WHERE id = ?').get(text(id, '标签 ID'))
    if (!row) fail(404, '标签不存在或已删除')
    if (expectedRevision !== undefined && expectedRevision !== row.revision) {
      fail(409, '标签已更新，请刷新后重试')
    }
    return row
  }

  #get(id) {
    const tab = this.#tab(id)
    const history = this.#db.prepare('SELECT * FROM history WHERE tabId = ? ORDER BY rowid')
      .all(id).map(({ tabId, ...turn }) => turn)
    return { ...tab, history }
  }

  get(id) {
    return this.#transaction(() => this.#get(id), false)
  }

  #append(id, turn) {
    const { changes } = this.#db.prepare(`
      INSERT INTO history (tabId, batchId, prompt, result, provider, model, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (tabId, batchId) DO NOTHING
    `).run(id, text(turn?.batchId, '批次 ID'), text(turn.prompt, '提示词', true),
      text(turn.result, '任务结果'), text(turn.provider, '服务名称'), text(turn.model, '模型名称'),
      timestamp(turn.createdAt))
    if (!changes) fail(409, '该批次的结果已保存')
  }

  #insert(entry, history = [], createdAt = timestamp(), updatedAt = createdAt) {
    const id = 't_' + randomBytes(9).toString('base64url')
    const values = fields(entry)
    this.#db.prepare(`
      INSERT INTO tabs (id, title, prompt, color, createdAt, updatedAt, revision)
      VALUES (?, ?, ?, ?, ?, ?, 1)
    `).run(id, ...values, createdAt, updatedAt)
    for (const turn of history) this.#append(id, turn)
    return id
  }

  seed(entries) {
    return this.#transaction(() => {
      const { changes } = this.#db.prepare("INSERT OR IGNORE INTO flags VALUES ('initialized')").run()
      if (changes) {
        for (const entry of entries) {
          const createdAt = timestamp(entry.createdAt)
          const updatedAt = timestamp(entry.updatedAt ?? entry.history?.at(-1)?.createdAt ?? createdAt)
          this.#insert(entry, entry.history, createdAt, updatedAt)
        }
      }
      return this.#list()
    })
  }

  create(entry) {
    return this.#transaction(() => {
      this.#db.prepare("INSERT OR IGNORE INTO flags VALUES ('initialized')").run()
      return this.#get(this.#insert(entry))
    })
  }

  update(id, patch, expectedRevision) {
    return this.#transaction(() => {
      const current = this.#tab(id, expectedRevision)
      const values = fields(patch, current)
      this.#db.prepare(`
        UPDATE tabs SET title = ?, prompt = ?, color = ?, updatedAt = ?, revision = revision + 1
        WHERE id = ?
      `).run(...values, timestamp(), id)
      return this.#get(id)
    })
  }

  clear(id, expectedRevision) {
    return this.#transaction(() => {
      this.#tab(id, expectedRevision)
      this.#db.prepare('DELETE FROM history WHERE tabId = ?').run(id)
      this.#db.prepare('UPDATE tabs SET updatedAt = ?, revision = revision + 1 WHERE id = ?')
        .run(timestamp(), id)
      return this.#get(id)
    })
  }

  remove(id, expectedRevision) {
    return this.#transaction(() => {
      this.#tab(id, expectedRevision)
      this.#db.prepare('DELETE FROM tabs WHERE id = ?').run(id)
      return { id }
    })
  }

  saveBatch(tasks, results, metadata) {
    if (!Array.isArray(tasks) || !tasks.length || !Array.isArray(results) || tasks.length !== results.length) {
      fail(400, '任务与结果数量不匹配')
    }
    const byId = new Map()
    for (const item of results) {
      const id = text(item?.id, '结果 ID')
      if (byId.has(id)) fail(400, '结果 ID 重复')
      byId.set(id, text(item.result, '任务结果'))
    }
    return this.#transaction(() => {
      const createdAt = timestamp()
      const advance = this.#db.prepare(`
        UPDATE tabs SET revision = revision + 1, updatedAt = ?
        WHERE id = ? AND revision = ? AND prompt = ?
      `)
      return Array.from(tasks, task => {
        const id = text(task?.id, '标签 ID')
        if (!byId.has(id)) fail(400, '任务与结果 ID 不匹配')
        const result = byId.get(id)
        byId.delete(id)
        if (!Number.isSafeInteger(task.revision) ||
          !advance.run(createdAt, id, task.revision, text(task.prompt, '提示词', true)).changes) {
          fail(409, '标签已更新或删除，本批次未写入，请重新运行')
        }
        this.#append(id, { ...metadata, prompt: task.prompt, result, createdAt })
        return this.#get(id)
      })
    })
  }
}
