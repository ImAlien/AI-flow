import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Store } from './store.mjs'
import { buildPacket, demoResult, examples, invoke, parseResults, providers } from './ai.mjs'

const envFile = new URL('../.env', import.meta.url)
if (existsSync(envFile)) process.loadEnvFile(envFile)

const invalid = (message, status = 400) => Object.assign(new Error(message), { status })

export function openStore() {
  const filename = process.env.AI_FLOW_DB || fileURLToPath(new URL('../.data/workspace.sqlite', import.meta.url))
  const store = new Store(filename)
  const colors = ['violet', 'blue', 'orange', 'green', 'pink']
  const batchId = randomUUID()
  const createdAt = new Date().toISOString()
  const entries = examples.map((sample, index) => ({
    ...sample, color: colors[index], createdAt,
    history: index < 3 ? [{
      batchId, provider: 'demo', model: 'Demo', createdAt,
      prompt: sample.prompt, result: demoResult(sample),
    }] : [],
  }))
  store.seed(process.env.AI_FLOW_NO_SEED === '1' ? [] : entries)
  return store
}

export function getConfig() {
  const choices = providers()
  const preferred = process.env.AI_FLOW_PROVIDER || choices.find(p => p.available).id
  return {
    providers: choices,
    defaultProvider: choices.some(p => p.available && p.id === preferred) ? preferred : 'demo',
    providerError: choices.some(p => p.available && p.id === preferred) ? '' : '默认服务不可用，请检查 AI_FLOW_PROVIDER 和模型配置',
  }
}

// Only the selected snapshots are sent to the model. A mismatch must fail before
// sending anything, including when a CLI edit races a browser request.
function snapshots(store, ids, revisions) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) {
    throw invalid('请至少选择一个任务，且不要重复选择')
  }
  const byId = new Map(store.list().map(task => [task.id, task]))
  return ids.map(id => {
    const task = byId.get(id)
    if (!task) throw invalid('所选标签不存在或已删除，请刷新工作台', 404)
    if (revisions !== undefined && revisions?.[id] !== task.revision) {
      throw invalid('标签已变更，请刷新工作台后重试', 409)
    }
    if (!task.prompt.trim()) throw invalid(`请先填写「${task.title}」的提示词`)
    return task
  })
}

// Include the version in the ID echoed by external tools. A reply copied
// before a prompt edit or a context reset cannot match even a fresh packet.
function externalTask(task) {
  return { ...task, id: task.id + '.' + task.revision }
}

export function packTasks(store, ids, revisions) {
  const tasks = snapshots(store, ids, revisions)
  const batch = {
    id: randomUUID(),
    tasks: tasks.map(task => ({ id: task.id, revision: task.revision, replyId: externalTask(task).id })),
  }
  return { batch, ...buildPacket(tasks.map(externalTask)) }
}

export function importResults(store, packet) {
  const { batch, results } = packet ?? {}
  if (typeof batch?.id !== 'string' || !batch.id.trim() || !Array.isArray(batch.tasks)) {
    throw invalid('缺少批次信息，请使用打包时生成的 batch')
  }
  const revisions = Object.fromEntries(batch.tasks.map(t => [t?.id, t?.revision]))
  const tasks = snapshots(store, batch.tasks.map(t => t?.id), revisions)
  let parsed
  try {
    const text = typeof results === 'string' ? results : JSON.stringify({ results })
    parsed = parseResults(text, tasks.map(externalTask)).map(({ result }, index) => ({ id: tasks[index].id, result }))
  } catch (error) {
    throw invalid(error.message)
  }
  const metadata = { batchId: batch.id, provider: 'external', model: '外部导入' }
  return { batchId: batch.id, tasks: store.saveBatch(tasks, parsed, metadata) }
}

export async function runTasks(store, ids, { provider, mode = 'merged', revisions, signal } = {}) {
  const config = getConfig()
  if (provider === undefined && config.providerError) throw invalid(config.providerError)
  const service = config.providers.find(p => p.id === (provider ?? config.defaultProvider))
  if (!service?.available) throw invalid('所选服务不可用，请先配置模型或选择本地演示')
  if (!['merged', 'isolated'].includes(mode)) throw invalid('运行模式只能是 merged 或 isolated')
  const tasks = snapshots(store, ids, revisions)
  const results = []
  try {
    if (mode === 'merged') {
      results.push(...await invoke(tasks, service.id, { signal }))
    } else {
      // Separate requests never share a conversation or a messages array.
      for (const task of tasks) {
        // A previous request can take minutes. Don't send a later task if it
        // has since been edited, cleared or removed from another client.
        if (store.get(task.id).revision !== task.revision) throw invalid('标签已变更，本批次已停止', 409)
        results.push(...await invoke([task], service.id, { signal }))
      }
    }
    signal?.throwIfAborted()
  } catch (error) {
    if (signal?.aborted) throw invalid('已取消运行', 499)
    if (error.status) throw error
    throw invalid(error.message, 502)
  }
  const metadata = { batchId: randomUUID(), provider: service.id, model: service.model }
  return { batchId: metadata.batchId, tasks: store.saveBatch(tasks, results, metadata) }
}
