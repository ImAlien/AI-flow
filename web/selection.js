// Version zero is the only point at which a legacy per-browser selection
// can initialize the database. An explicitly empty selection is meaningful.
export async function loadWorkspace(request, readLegacy) {
  const data = await request('state')
  if (data.selection.version !== 0) return data
  const legacy = readLegacy()
  const initial = Array.isArray(legacy)
    ? data.tasks.filter(t => legacy.includes(t.id))
    : data.tasks.filter(t => t.revision === 1 && t.history[0]?.provider === 'demo').slice(0, 3)
  try {
    data.selection = await request('selection', { ids: initial.map(t => t.id), version: 0 })
    return data
  } catch (error) {
    // Another client initialized the selection or deleted a tab during migration.
    if (error.status === 409 || error.status === 404) return request('state')
    throw error
  }
}

// At most one write is in flight. Rapid clicks update the visible selection
// immediately, then replace it using the version acknowledged by the server.
export function createSelectionSync(write, render) {
  let saved = { ids: [], version: 0 }
  let ids = saved.ids
  let pending = null

  async function flush() {
    try {
      while (true) {
        const sent = ids
        saved = await write({ ids: sent, version: saved.version })
        if (ids === sent) break
      }
    } finally {
      ids = saved.ids
      pending = null
      render(ids, false)
    }
  }

  return {
    get pending() { return pending },
    accept(snapshot) {
      if (pending || snapshot.version === saved.version) return
      saved = snapshot
      ids = saved.ids
      render(ids, false)
    },
    change(update) {
      ids = typeof update === 'function' ? update(ids) : update
      pending ??= Promise.resolve().then(flush)
      render(ids, true)
      return pending
    },
  }
}
