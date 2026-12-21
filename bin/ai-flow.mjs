#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs'
import { execFile } from 'node:child_process'
import { parseArgs, stripVTControlCharacters } from 'node:util'
import { getConfig, importResults, openStore, packTasks, runTasks } from '../src/workspace.mjs'

const help = `AI Flow · 多任务工作台

在项目目录运行 node bin/ai-flow.mjs <命令> [参数]，或使用已安装的 ai-flow。

  serve [--port 4317] [--open]          启动本地网页，0 表示自动选端口，--open 打开浏览器
  providers                             查看可用服务和默认模型
  list [--selected]                     列出全部或仅已勾选的标签
  select ID...                          用指定标签替换当前勾选
  select --clear                        取消全部勾选，保留标签和历史
  create --title 标题 [--prompt 内容]   新建标签
  show ID                               查看提示词和本标签的历史
  update ID [--title 标题] [--prompt 内容]
  clear ID                              清空上下文，保留当前提示词
  delete ID                             删除标签及全部历史
  run (ID... | --selected) [--provider demo|openai|anthropic] [--mode merged|isolated]
  pack (ID... | --selected) [--out 文件] 导出外部 AI 可用的合并请求
  import [--batch 请求文件] [--file 回复文件]

create 与 update 可指定 --color blue|violet|orange|green|pink|cyan。
用 --file 文件代替 --prompt 可读取多行提示词，--file - 从标准输入读取。
所有文件均用 UTF-8。除 serve 外，各数据命令可加 --json 输出 JSON。

网页和命令行共用数据库中的勾选。--selected 按命令开始时的勾选运行，
不能与标签 ID 同用。没有勾选时 run 和 pack 会停止。import 始终回填原批次。
run 默认用 merged 合并发送，模型能看见同批任务。isolated 会逐标签独立请求。
pack 输出含历史的 JSON，--out 仅新建文件。将 system 和 user 发送给 AI，
保留原文件供 import --batch 使用。回复应包含 {"results":[{"id":"…","result":"…"}]}。
回复中的 id 需照抄请求 user 里的任务 id，包含版本号，对应 batch.tasks 的 replyId。
省略 --batch 时，回复需同时包含原始 batch 与 results。import 默认读取标准输入。

PowerShell 示例（将 ID1 和 ID2 替换成 list 显示的标签 ID）
  node bin/ai-flow.mjs create --title "翻译" --file .\\prompt.txt
  node bin/ai-flow.mjs select ID1 ID2
  node bin/ai-flow.mjs list --selected --json
  node bin/ai-flow.mjs run --selected --provider demo
  node bin/ai-flow.mjs pack --selected --out .\\packet.json
  node bin/ai-flow.mjs import --batch .\\packet.json --file .\\reply.json`

const fields = ['title', 'prompt', 'color', 'file']
const optionsFor = {
  serve: ['port', 'open'], providers: [], list: ['selected'], select: ['clear'],
  create: fields, update: fields, show: [], clear: [], delete: [],
  run: ['provider', 'mode', 'selected'], pack: ['out', 'selected'], import: ['batch', 'file']
}

function argumentsFor(command, args) {
  if (!Object.hasOwn(optionsFor, command)) throw new Error('未知命令，请运行 ai-flow help 查看用法')
  const options = Object.fromEntries(optionsFor[command].map(name => [
    name, { type: ['selected', 'clear', 'open'].includes(name) ? 'boolean' : 'string' }
  ]))
  if (command !== 'serve') options.json = { type: 'boolean' }
  const { values, positionals: ids, tokens } = parseArgs({ args, options, allowPositionals: true, tokens: true })
  const seen = new Set()
  for (const token of tokens) {
    if (token.kind !== 'option') continue
    if (seen.has(token.name)) throw new Error(`--${token.name} 不能重复指定`)
    seen.add(token.name)
  }
  if (['run', 'pack', 'select'].includes(command)) {
    const flag = command === 'select' ? 'clear' : 'selected'
    if (ids.length && values[flag]) throw new Error(`--${flag} 与标签 ID 不能同时指定`)
    if (!ids.length && !values[flag]) throw new Error(`${command} 需要标签 ID 或 --${flag}`)
  } else if (['show', 'update', 'clear', 'delete'].includes(command)) {
    if (ids.length !== 1) throw new Error(`${command} 需要且仅接受一个标签 ID`)
  } else if (ids.length) {
    throw new Error(`${command} 不接受位置参数`)
  }
  return { ids, ...values }
}

function readText(file) {
  return readFileSync(file === '-' ? 0 : file, 'utf8').replace(/^\uFEFF/, '')
}

function parseJSON(text) {
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('JSON 格式无效，请检查文件内容与 UTF-8 编码')
  }
}

function readReply({ batch, file = '-' }) {
  if (batch === undefined) return parseJSON(readText(file))
  if (batch === '-' && file === '-') throw new Error('请求与回复不能同时从标准输入读取')
  const packet = parseJSON(readText(batch))
  if (!Array.isArray(packet?.batch?.tasks)) throw new Error('--batch 需要 pack 导出的原始请求文件')
  return { batch: packet.batch, results: readText(file) }
}

function changes({ title, prompt, color, file }) {
  if (file !== undefined && prompt !== undefined) throw new Error('--file 与 --prompt 只能指定一个')
  const patch = {}
  if (title !== undefined) patch.title = title
  if (color !== undefined) patch.color = color
  if (prompt !== undefined) patch.prompt = prompt
  if (file !== undefined) patch.prompt = readText(file)
  if (!Object.keys(patch).length) throw new Error('请提供需要更新的字段')
  return patch
}

const summary = tab => `${tab.id}\t${tab.title}\t${tab.history.length} 条历史`

function detail(tab) {
  return [
    summary(tab), `当前提示词\n${tab.prompt}`,
    ...tab.history.map(turn => `${turn.createdAt} · ${turn.model}\n${turn.prompt}\n\n${turn.result}`)
  ].join('\n\n')
}

function targets(store, ids, selected) {
  if (!selected) return { ids }
  const tabs = store.listSelected()
  if (!tabs.length) throw new Error('尚未勾选标签，请先在网页勾选或使用 select 指定标签')
  return {
    ids: tabs.map(tab => tab.id),
    revisions: Object.fromEntries(tabs.map(tab => [tab.id, tab.revision]))
  }
}

function answers({ tasks }) {
  return tasks.map(tab => `[${tab.id}] ${tab.title}\n${tab.history.at(-1).result}`).join('\n\n')
}

async function main([command = 'help', ...args]) {
  if (['help', '--help', '-h'].includes(command) || args.includes('--help') || args.includes('-h')) {
    return console.log(help)
  }
  const { ids, json, selected, ...options } = argumentsFor(command, args)
  const [id] = ids
  const print = (value, format) => console.log(json ? JSON.stringify(value) : stripVTControlCharacters(format(value)))

  if (command === 'serve') {
    const port = options.port === undefined ? undefined : Number(options.port)
    if (port !== undefined && (!/^\d+$/.test(options.port) || port > 65535)) {
      throw new Error('端口号应为 0 到 65535 之间的整数')
    }
    const { startServer } = await import('../src/server.mjs')
    const server = await startServer({ port })
    if (options.open) {
      const url = 'http://127.0.0.1:' + server.address().port
      const [command, ...args] = process.platform === 'win32'
        ? ['cmd.exe', '/d', '/c', 'start', '', url]
        : [process.platform === 'darwin' ? 'open' : 'xdg-open', url]
      execFile(command, args, { windowsHide: true }, error => {
        if (error) console.warn('请在浏览器中手动打开 ' + url)
      })
    }
    return server
  }
  if (command === 'providers') {
    return print(getConfig(), config => {
      const lines = config.providers.map(p =>
        `${p.id}\t${p.model}\t${p.available ? '可用' : '未配置'}${!config.providerError && p.id === config.defaultProvider ? '（默认）' : ''}`
      )
      if (config.providerError) lines.push(config.providerError)
      return lines.join('\n')
    })
  }

  const store = openStore()
  try {
    switch (command) {
      case 'list':
        return print(selected ? store.listSelected() : store.list(), tabs =>
          tabs.map(summary).join('\n') || (selected ? '尚未勾选标签' : '尚无标签'))
      case 'select':
        return print(store.setSelection(ids), value =>
          value.ids.length ? `已勾选 ${value.ids.length} 个标签 · ${value.ids.join(' ')}` : '已取消全部勾选')
      case 'create':
        if (!options.title?.trim()) throw new Error('请用 --title 指定标签标题')
        return print(store.create(changes(options)), summary)
      case 'update':
        return print(store.update(id, changes(options)), summary)
      case 'show':
        return print(store.get(id), detail)
      case 'clear':
        return print(store.clear(id), summary)
      case 'delete':
        return print(store.remove(id), () => `已删除标签 ${id}`)
      case 'pack': {
        const target = targets(store, ids, selected)
        const packet = packTasks(store, target.ids, target.revisions)
        const output = JSON.stringify(packet, null, 2)
        if (options.out === undefined || options.out === '-') return console.log(output)
        try {
          writeFileSync(options.out, output + '\n', { flag: 'wx', mode: 0o600 })
        } catch (error) {
          if (error.code === 'EEXIST') throw new Error('导出文件已存在，请指定新的文件名')
          throw error
        }
        return print({ file: options.out }, () => `已导出至 ${options.out}`)
      }
      case 'run': {
        const target = targets(store, ids, selected)
        return print(await runTasks(store, target.ids, { ...options, revisions: target.revisions }), answers)
      }
      case 'import':
        return print(await importResults(store, readReply(options)), answers)
    }
  } finally {
    store.close()
  }
}

const args = process.argv.slice(2)
try {
  await main(args)
} catch (error) {
  console.error(args.includes('--json')
    ? JSON.stringify({ error: error.message })
    : `运行失败 · ${stripVTControlCharacters(error.message)}`)
  process.exitCode = 1
}
