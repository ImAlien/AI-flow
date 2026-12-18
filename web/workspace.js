import { useEffect, useRef, useState } from 'react'
import { createSelectionSync, loadWorkspace } from './selection.js'

async function request(action, data, signal) {
  const response = await fetch('/api/' + action, data ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data), signal,
  } : {})
  const result = await response.json()
  if (!response.ok) throw Object.assign(new Error(result.error), { status: response.status })
  return result
}

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem('flow:' + key)) ?? fallback }
  catch { return fallback }
}

export function usePreference(key, initial) {
  const [value, setValue] = useState(() => read(key, initial))
  useEffect(() => {
    try { localStorage.setItem('flow:' + key, JSON.stringify(value)) } catch {}
  }, [value, key])
  return [value, setValue]
}

export function useWorkspace(dialogOpen) {
  const [state, setState] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [activeId, setActive] = usePreference('active', '')
  const [{ selected, selecting }, renderSelection] = useState({ selected: [], selecting: false })
  const [service, setService] = usePreference('service', '')
  const [mode, setMode] = usePreference('mode', 'merged')
  const [busy, setBusy] = useState([])
  const [toast, setToast] = useState(null)
  const [, redraw] = useState(0)
  const live = useRef([])
  const pending = useRef(new Map()).current
  const saving = useRef(new Map()).current
  const timer = useRef()
  const generation = useRef(0)
  const [checks] = useState(() => createSelectionSync(
    body => request('selection', body),
    (selected, selecting) => {
      generation.current++
      renderSelection({ selected, selecting })
    },
  ))
  const controller = useRef()
  const paused = useRef(false)
  useEffect(() => {
    const resume = paused.current && !dialogOpen
    paused.current = dialogOpen
    generation.current++
    if (resume) refresh()
  }, [dialogOpen])
  const config = state?.config
  const tasks = state?.tasks ?? []
  const provider = config?.providers.find(p => p.id === service && p.available)
    ?? config?.providers.find(p => p.id === config.defaultProvider)
  const active = tasks.find(t => t.id === activeId) ?? tasks[0]
  const chosen = tasks.filter(t => selected.includes(t.id))

  function notify(message, error = false) {
    clearTimeout(timer.current)
    setToast({ message, error })
    timer.current = setTimeout(() => setToast(null), error ? 6500 : 2500)
  }

  function handle(error) {
    if (error.name === 'AbortError') return notify('运行已取消')
    notify(error instanceof TypeError ? '无法连接本地服务，请检查服务是否正在运行' : error.message, true)
  }

  function replace(next) {
    generation.current++
    live.current = next
    setState(current => ({ ...current, tasks: next }))
  }

  function sync(updates) {
    const items = new Map(updates.map(t => [t.id, t]))
    replace(live.current.map(t => items.get(t.id) ?? t))
  }

  async function setSelected(update) {
    try {
      await checks.change(update)
      return true
    } catch (error) {
      notify(error.status === 409 ? '勾选已在其他窗口或 CLI 更新，请核对后重试' : '勾选未同步，请检查连接后重试', true)
      refresh()
      return false
    }
  }

  // Check only IDs and versions until the CLI or another window writes.
  // A refresh never replaces a local draft, including one awaiting a retry.
  async function refresh() {
    if (checks.pending || pending.size || controller.current || paused.current || (document.hidden && state)) return
    const version = ++generation.current
    try {
      if (state) {
        const { revisions, config, selection } = await request('revisions')
        if (version !== generation.current) return
        const previous = live.current
        if (selection.version && previous.length === revisions.length && JSON.stringify(state.config) === JSON.stringify(config) &&
            revisions.every((t, i) => previous[i].id === t.id && previous[i].revision === t.revision)) {
          checks.accept(selection)
          setLoadError(null)
          return
        }
      }
      const data = await loadWorkspace(request, () => read('selected', null))
      if (version !== generation.current || pending.size || controller.current) return
      live.current = data.tasks
      setState(data)
      checks.accept(data.selection)
      setLoadError(null)
    } catch {
      if (version === generation.current) setLoadError('连接本地服务失败，请确认 AI Flow 已启动。')
    }
  }

  useEffect(() => {
    refresh()
    const interval = setInterval(refresh, 5000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const beforeLeave = event => {
      if (checks.pending || pending.size || controller.current) {
        event.preventDefault()
        event.returnValue = true
      }
    }
    window.addEventListener('beforeunload', beforeLeave)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('beforeunload', beforeLeave)
    }
  }, [!!state, JSON.stringify(config)])

  function edit(id, prompt) {
    const draft = pending.get(id) ?? { revision: live.current.find(t => t.id === id).revision }
    draft.prompt = prompt
    clearTimeout(draft.timer)
    if (!draft.conflict) draft.timer = setTimeout(() => save(id).catch(handle), 500)
    pending.set(id, draft)
    redraw(x => x + 1)
  }

  async function save(id) {
    if (saving.has(id)) return saving.get(id)
    const draft = pending.get(id)
    if (!draft) return
    clearTimeout(draft.timer)
    const write = async () => {
      try {
        // Serialize changes per tab. If typing continued during the request,
        // write the newer text against the revision we just received.
        while (pending.has(id)) {
          const prompt = draft.prompt
          const task = await request('update', { id, revision: draft.revision, prompt })
          sync([task])
          draft.revision = task.revision
          if (draft.prompt === prompt) pending.delete(id)
        }
      } catch (error) {
        draft.error = true
        draft.conflict = [404, 409].includes(error.status)
        throw error
      } finally {
        saving.delete(id)
        redraw(x => x + 1)
      }
    }
    const job = write()
    saving.set(id, job)
    return job
  }

  function discard(id) {
    clearTimeout(pending.get(id)?.timer)
    pending.delete(id)
    redraw(x => x + 1)
  }

  async function mutate(action, patch = {}) {
    if (action === 'create') {
      const task = await request(action, patch)
      replace([...live.current.filter(t => t.id !== task.id), task])
      setActive(task.id)
      if (await setSelected(ids => [...new Set([...ids, task.id])])) notify('已创建标签')
      return
    }
    const id = active.id
    await Promise.all([save(id), checks.pending])
    const revision = live.current.find(t => t.id === id)?.revision
    const task = await request(action, { ...patch, id, revision })
    if (action === 'delete') {
      const rest = live.current.filter(t => t.id !== id)
      replace(rest)
      checks.accept(task.selection)
      setActive(rest[0]?.id ?? '')
      notify('已删除标签')
    } else {
      sync([task])
      notify(action === 'clear' ? '已清空当前标签的上下文' : '已更新标签')
    }
  }

  async function selection(items) {
    const ids = items.map(t => t.id)
    await Promise.all([checks.pending, ...ids.map(save)])
    const revisions = Object.fromEntries(ids.map(id => [id, live.current.find(t => t.id === id)?.revision]))
    return { ids, revisions }
  }

  async function run(items, preview = false) {
    if (!items.length || controller.current) return
    const abort = new AbortController()
    controller.current = abort
    setBusy(items.map(t => t.id))
    try {
      const args = preview ? {
        ids: items.map(t => t.id),
        revisions: Object.fromEntries(items.map(t => [t.id, t.revision])),
      } : await selection(items)
      const response = await request('run', { ...args, mode, provider: provider.id }, abort.signal)
      sync(response.tasks)
      if (!args.ids.includes(active?.id)) setActive(args.ids[0])
      notify(items.length === 1 ? '运行完成' : `已将 ${items.length} 份结果写入对应标签`)
    } catch (error) {
      handle(error)
    } finally {
      setBusy([])
      controller.current = null
    }
  }

  async function pack() {
    return request('pack', await selection(chosen))
  }

  async function receive(batch, results) {
    // Prevent an external response from bypassing an unsaved local edit.
    await Promise.all(batch.tasks.map(({ id }) => save(id)))
    const response = await request('import', { batch, results })
    sync(response.tasks)
    setActive(response.tasks[0].id)
    notify(`已导入 ${response.tasks.length} 份结果`)
  }

  const draft = pending.get(active?.id)
  return {
    config, tasks, active, chosen, selecting, busy, toast, loadError, draft, mode, provider,
    prompt: draft?.prompt ?? active?.prompt ?? '',
    setActive, setSelected, setService, setMode, notify, handle, refresh, edit, save,
    mutate, run, pack, receive, discard,
    dismiss: () => setToast(null),
    cancel: () => controller.current?.abort(),
  }
}
