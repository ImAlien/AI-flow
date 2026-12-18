import { useState } from 'react'
import { Check, Copy, Download, ShieldCheck } from 'lucide-react'
import { Answer, copy, Dialog, download, IconButton, modelName, styles, TaskIcon, time } from './common.jsx'

function TagForm({ w, type, submit, close, pending }) {
  const task = type === 'create' ? null : w.active
  const [title, setTitle] = useState(task?.title ?? '')
  const [color, setColor] = useState(task?.color ?? Object.keys(styles)[w.tasks.length % 6])
  const [prompt, setPrompt] = useState('')
  return <form onSubmit={event => {
    event.preventDefault()
    submit(() => task ? w.mutate('update', { title, color }) : w.mutate('create', { title, color, prompt }))
  }}>
    <div className="dialog-body">
      <label>标签名称<input data-focus value={title} required placeholder="例如，周报整理" onChange={e => setTitle(e.target.value)} /></label>
      <fieldset>
        <legend>标签图标</legend>
        <div className="icons">
          {Object.entries(styles).map(([key, style]) => <button type="button" key={key}
            className={color === key ? 'picked' : ''} onClick={() => setColor(key)} aria-label={style.name}
            aria-pressed={color === key}><TaskIcon color={key}/></button>)}
        </div>
      </fieldset>
      {!task && <label>提示词 <span className="subtle">（选填）</span>
        <textarea value={prompt} onChange={e => setPrompt(e.target.value)} placeholder="可以先创建标签，稍后填写提示词" rows="4"/>
      </label>}
    </div>
    <footer><button className="btn" type="button" onClick={close}>取消</button>
      <button className="btn primary" disabled={!title.trim() || pending}>{task ? '保存更改' : '创建标签'}</button>
    </footer>
  </form>
}

function History({ w, close }) {
  const turns = w.active.history
  return <div className="dialog-body">
    {!turns.length && <p>还没有运行记录。</p>}
    {turns.toReversed().map((turn, index) => <details className="turn" key={turn.batchId} open={!index}>
      <summary>第 {turns.length - index} 轮 · {modelName(turn)} <small>{time(turn.createdAt, true)}</small></summary>
      <div className="question">{turn.prompt}</div>
      <Answer text={turn.result}/>
      <div className="turn-actions">
        <button className="link" disabled={w.busy.includes(w.active.id)}
          onClick={() => { w.edit(w.active.id, turn.prompt); close() }}>使用此提示词</button>
        <button className="link" onClick={() => copy(turn.result, w)}>复制结果</button>
      </div>
    </details>)}
  </div>
}

function Preview({ w, data, submit, pending, close }) {
  const [view, setView] = useState('tasks')
  const [reply, setReply] = useState('')
  const { tasks } = JSON.parse(data.user)
  const text = data.system + '\n\n' + data.user
  return <>
    <div className="dialog-body">
      <div className="switch">
        {['所选任务', '合并请求', '导入结果'].map((title, i) => {
          const key = ['tasks', 'packet', 'reply'][i]
          return <button key={key} className={view === key ? 'picked' : ''} onClick={() => setView(key)}>{title}</button>
        })}
      </div>
      {view === 'tasks' && <>
        <p className="hint">{w.mode === 'merged' ? '一次发送以下任务和各自的完整历史。模型可以看到同批内容。'
          : '独立运行时将逐个发送各自的提示词和历史，每次请求仅含一个任务。'}</p>
        {tasks.map(task => <details key={task.id} open className="turn">
          <summary>{task.title}<small>{task.history.length} 轮历史</small></summary>
          {task.history.map((turn, i) => <details key={i} className="past">
            <summary>第 {i + 1} 轮</summary><div className="question">{turn.prompt}</div><Answer text={turn.result}/>
          </details>)}
          <div className="question">{task.prompt}</div>
        </details>)}
      </>}
      {view === 'packet' && <>
        <p className="hint">以下内容包含所有选中任务和历史。复制给外部 AI 后，在「导入结果」中粘贴回复。</p>
        <textarea readOnly className="code" rows={12} value={text}/>
      </>}
      {view === 'reply' && <>
        <p className="hint">粘贴完整的 JSON 回复。系统会检查全部 {tasks.length} 个任务的 ID 和版本，再一次性写入结果。</p>
        <textarea className="code" rows={10} value={reply} onChange={e => setReply(e.target.value)}
          placeholder={JSON.stringify({ results: tasks.map(t => ({ id: t.id, result: '…' })) }, null, 2)}/>
      </>}
    </div>
    <footer>
      {view === 'tasks' ? <button className="btn" onClick={() => setView('packet')}>查看合并请求</button>
        : <button className="btn" onClick={() => copy(text, w)}><Copy size={15}/>复制合并请求</button>}
      {view === 'reply'
        ? <button className="btn primary" disabled={!reply.trim() || pending} onClick={() => submit(() => w.receive(data.batch, reply))}>确认导入</button>
        : view === 'packet'
        ? <button className="btn primary" onClick={() => setView('reply')}>导入结果</button>
        : <button className="btn primary" disabled={pending}
          onClick={() => { close(); w.run(data.batch.tasks, true) }}>{w.mode === 'merged' ? '合并运行' : '独立运行'}</button>}
    </footer>
  </>
}

function Settings({ w }) {
  return <div className="dialog-body settings">
    <h3>模型服务</h3>
    {w.config.providerError && <p className="danger-text">{w.config.providerError}</p>}
    {w.config.providers.map(p => <button className={'setting-row' + (w.provider.id === p.id ? ' picked' : '')}
      key={p.id} disabled={!p.available || !!w.busy.length} onClick={() => w.setService(p.id)}>
      <span>{p.name}<small>{p.id === 'demo' ? '仅提供示例与输入回显，无需密钥' : p.model}</small></span>
      {p.available ? (w.provider.id === p.id && <Check size={17}/>) : '未配置'}
    </button>)}
    <p className="hint">复制项目中的 .env.example 为 .env，填写模型和密钥后重启服务。密钥仅由本地服务读取。</p>
    <h3>批量运行方式</h3>
    <div className="switch">
      <button className={w.mode === 'merged' ? 'picked' : ''} onClick={() => w.setMode('merged')}>合并运行</button>
      <button className={w.mode === 'isolated' ? 'picked' : ''} onClick={() => w.setMode('isolated')}>独立运行</button>
    </div>
    <p className="hint">{w.mode === 'merged' ? '合并运行会在同一次请求中发送所有选中标签的提示词和历史，模型可以看到同批的全部内容。'
      : '每次请求只包含一个标签的提示词和历史。需要严格隔离时请使用此模式。'}</p>
    <p className="hint privacy"><ShieldCheck size={17}/>标签内容和历史保存在本机的 SQLite 数据库中。</p>
  </div>
}

function Guide({ w }) {
  const commands = [
    ['读取当前勾选', 'list --selected'],
    ['查看标签和 ID', 'list'],
    ['新建标签', 'create --title "摘要" --prompt "概括要点"'],
    ['合并运行所选任务', 'run --selected --provider ' + w.provider.id],
    ['按标签独立请求', 'run --selected --mode isolated --provider ' + w.provider.id],
    ['生成外部 AI 请求包', 'pack --selected --out packet.json'],
    ['从文件回填结果', 'import --batch packet.json --file reply.json'],
  ]
  return <div className="dialog-body guide">
    <p>CLI 和网页共用勾选状态。当前已选 {w.chosen.length} 项，命令会读取执行时数据库中最新的勾选。</p>
    {commands.map(([label, cmd]) => {
      const text = 'node bin/ai-flow.mjs ' + cmd
      return <div key={cmd}><h3>{label}</h3><div className="snippet">
        <code>{text}</code><IconButton icon={Copy} label="复制命令" onClick={() => copy(text, w)}/>
      </div></div>
    })}
    <p className="hint">合并请求包含所有选中标签的历史。将请求包中的 system 和 user 发给模型，保留原文件供导入时核对版本。</p>
  </div>
}

const titles = { create: '新建标签', rename: '编辑标签', delete: '删除标签', clear: '清空上下文',
  prompt: '编辑提示词', result: '运行结果', history: '历史记录', settings: '设置', preview: '任务预览',
  conflict: '提示词保存冲突', cli: 'CLI 指南' }

export function Dialogs({ w, dialog: { type, data }, close, toast }) {
  const [pending, setPending] = useState(false)
  const task = w.active
  const turn = task?.history.at(-1)
  async function submit(action) {
    if (pending) return
    setPending(true)
    try {
      await action()
      close()
    } catch (error) {
      w.handle(error)
    } finally { setPending(false) }
  }
  const props = { w, type, submit, close, pending }
  const variant = ['prompt', 'result'].includes(type) ? 'large'
    : ['history', 'preview', 'cli'].includes(type) ? 'wide' : ''
  return <Dialog title={titles[type]} close={() => !pending && close()} variant={variant}>
    {['create', 'rename'].includes(type) && <TagForm {...props}/>}
    {['delete', 'clear'].includes(type) && <>
      <div className="dialog-body"><p>{type === 'delete'
        ? `确认删除「${task.title}」及其提示词和全部历史？此操作无法撤销。`
        : `确认清空「${task.title}」的全部对话和结果？当前提示词会保留，其他标签不受影响。`}</p></div>
      <footer><button className="btn" onClick={close}>取消</button>
        <button disabled={pending} className="btn danger" onClick={() => submit(() => w.mutate(type))}>
          {type === 'delete' ? '确认删除' : '确认清空'}</button></footer>
    </>}
    {type === 'conflict' && <>
      <div className="dialog-body">
        <p>此标签已被其他窗口或 CLI 修改。请先复制本地草稿，再加载最新内容。</p>
        <textarea readOnly rows={6} value={w.prompt}/>
      </div>
      <footer><button className="btn" onClick={() => copy(w.prompt, w)}>复制草稿</button>
        <button className="btn danger" onClick={() => { w.discard(task.id); close() }}>丢弃草稿并刷新</button></footer>
    </>}
    {type === 'prompt' && <>
      <div className="dialog-body"><textarea className="big-edit" data-focus value={w.prompt} aria-label="编辑提示词"
        readOnly={w.busy.includes(task.id)} onChange={e => w.edit(task.id, e.target.value)} /></div>
      <footer><button className="btn primary" disabled={pending} onClick={() => submit(() => w.save(task.id))}>完成</button></footer>
    </>}
    {type === 'result' && turn && <>
      <div className="dialog-body"><Answer text={turn.result}/></div>
      <footer><button className="btn" onClick={() => download(turn.result, task.title)}><Download size={15}/>下载</button>
        <button className="btn primary" onClick={() => copy(turn.result, w)}><Copy size={15}/>复制结果</button></footer>
    </>}
    {type === 'preview' && <Preview {...props} data={data}/>}
    {type === 'settings' && <Settings w={w}/>}
    {type === 'cli' && <Guide w={w}/>}
    {type === 'history' && <History {...props}/>}
    {toast}
  </Dialog>
}
