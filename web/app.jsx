import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  AlertCircle, Bot, Check, CheckCircle2, ChevronDown, CloudCheck, Clock3, Copy, Download,
  Ellipsis, Eye, History, Layers, LoaderCircle, Maximize2, Menu, Merge, MessageSquareText,
  PanelLeftClose, PanelLeftOpen, Pencil, Play, Plus, RotateCcw, Settings, ShieldCheck,
  Sparkles, Split, Square, SquareTerminal, Trash2, X, XCircle, Cable, ArrowUpRight,
} from 'lucide-react'
import { usePreference, useWorkspace } from './workspace.js'
import { Answer, copy, download, IconButton, modelName, TaskIcon, time } from './common.jsx'
import { Dialogs } from './dialogs.jsx'
import './style.css'

function FlowLines() {
  return <svg aria-hidden="true" viewBox="0 0 270 165" preserveAspectRatio="none" className="flow-lines">
    <defs>
      <linearGradient id="waves" x1="0" y1="0" x2="1" y2=".4">
        <stop stopColor="#ba9aff"/><stop offset=".55" stopColor="#8166fb"/><stop offset="1" stopColor="#92c3fe"/>
      </linearGradient>
    </defs>
    <g fill="none" stroke="url(#waves)" strokeWidth="0.85">
      {Array.from({ length: 25 }, (_, i) => <path key={i} d={`M-10 ${46 + i * 3.5} C68 ${4 + i * 7.5} 157 ${204 - i * 6.8} 285 ${13 + i * 4.6}`} />)}
    </g>
  </svg>
}

function Sidebar({ w, open, compact, togglePanel, mobile, hide }) {
  const { tasks, chosen, active, busy, setSelected } = w
  const all = tasks.length > 0 && chosen.length === tasks.length
  function toggle(id) {
    setSelected(ids => ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id])
  }
  return <>
    {mobile && <button className="scrim" onClick={hide} aria-label="收起侧栏" />}
    <aside className={mobile ? 'sidebar mobile-open' : 'sidebar'}>
      <div className="brand">
        <img src="/logo.svg" width="37" height="37" alt="" />
        <strong>AI Flow</strong>
        <IconButton icon={PanelLeftClose} label="收起侧栏" onClick={togglePanel} size={18} className="desktop" />
        <IconButton icon={X} label="关闭侧栏" onClick={hide} size={19} className="mobile" />
      </div>
      <button className="create-task" onClick={() => open('create')} title="新建标签">
        <Plus size={18} strokeWidth={2.3}/><span>新建标签</span>
      </button>
      <div className="side-heading">
        <h2>任务标签 <span>{tasks.length}</span></h2>
        {tasks.length > 0 && <button onClick={() => setSelected(all ? [] : tasks.map(t => t.id))}>{all ? '取消全选' : '全选'}</button>}
      </div>
      <nav className="tab-list" aria-label="任务标签">
        {tasks.map(task => {
          const { id, color, title } = task
          const selected = chosen.some(t => t.id === id)
          return <div className={'tab ' + (active?.id === id ? 'active' : '')} key={id}>
            <button className="tab-link" title={title} aria-current={active?.id === id ? 'page' : undefined}
              onClick={() => { w.setActive(id); hide() }}>
              <TaskIcon color={color} spinning={busy.includes(id)} />
              <span className="tab-name">{title}</span>
            </button>
            <button role="checkbox" aria-checked={selected} title={selected ? '移出批次' : '加入批次'}
              aria-label={'选择' + title} className="check" onClick={() => toggle(id)}>
              <span>{selected && <Check size={12} strokeWidth={3.2}/>}</span>
            </button>
          </div>
        })}
      </nav>
      <div className="side-space"><FlowLines /></div>
      <div className="sidebar-foot">
        <button onClick={() => open('cli')} title="CLI 指南">
          <SquareTerminal size={18}/><span>CLI 指南</span><ArrowUpRight size={15}/>
        </button>
        <button onClick={() => open('settings')} title="设置"><Settings size={18}/><span>设置</span></button>
      </div>
    </aside>
  </>
}

function Header({ w, open, compact, togglePanel, show, menu, toggleMenu }) {
  const { active, config, provider, busy } = w
  const locked = busy.includes(active?.id)
  return <header className="topbar">
    <IconButton icon={Menu} size={21} label="打开侧栏" className="mobile" onClick={show}/>
    {compact && <IconButton icon={PanelLeftOpen} className="desktop" label="展开侧栏" onClick={togglePanel} size={19}/>}
    <h1 title={active?.title}>{active?.title || '任务工作台'}</h1>
    {active && <>
      <IconButton icon={Pencil} className="edit" label="编辑标签" size={15} disabled={locked} onClick={() => open('rename')} />
      <div className="isolation" title="独立保存每个标签的历史。合并请求时，模型可以看到同批任务。">
        <ShieldCheck size={15}/>{w.mode === 'merged' ? '历史分开保存' : '上下文独立'}
      </div>
    </>}
    <div className="spacer" />
    <div className="menu-root">
      <button className="provider" aria-expanded={menu === 'provider'} onClick={() => toggleMenu('provider')} title="选择模型" disabled={!!busy.length}>
        <Bot size={18}/><span>{modelName({ ...provider, provider: provider.id })}</span><ChevronDown size={15}/>
      </button>
      {menu === 'provider' && <div className="menu provider-menu">
        <h3>选择模型</h3>
        {config.providers.filter(p => p.available).map(p => <button key={p.id}
          onClick={() => { w.setService(p.id); toggleMenu() }}>
          <Bot size={17}/><span>{p.id === 'demo' ? p.name : p.model}<small>{p.id === 'demo' ? '示例与回显，不发送请求' : p.name}</small></span>
          {provider.id === p.id && <Check size={16} className="accent"/>}
        </button>)}
        <hr/><button onClick={() => open('settings')}><Settings size={16}/>模型设置</button>
      </div>}
    </div>
    {active && <>
      <i className="line"></i>
      <button className="history" title="历史记录" onClick={() => open('history')}><History size={17}/><span>历史记录</span></button>
      <div className="menu-root">
        <IconButton icon={Ellipsis} label="更多操作" size={21} aria-expanded={menu === 'more'} onClick={() => toggleMenu('more')} />
        {menu === 'more' && <div className="menu">
          <button disabled={locked} onClick={() => open('rename')}><Pencil size={15}/>编辑标签</button>
          <button onClick={() => { copy(active.id, w); toggleMenu() }}><Copy size={15}/>复制标签 ID</button>
          <button disabled={locked || !active.history.length} onClick={() => open('clear')}><RotateCcw size={15}/>清空上下文</button>
          <hr/><button disabled={locked} className="danger-text" onClick={() => open('delete')}><Trash2 size={15}/>删除标签</button>
        </div>}
      </div>
    </>}
  </header>
}

function Prompt({ w, open }) {
  const { draft, prompt, active, busy } = w
  const locked = busy.includes(active.id)
  return <section className="card prompt">
    <header className="card-head">
      <MessageSquareText className="accent" size={20}/><h2>提示词</h2>
      <div className="spacer" />
      {draft?.error
        ? <button className="danger-text save" onClick={() => draft.conflict ? open('conflict') : w.save(active.id).catch(w.handle)}>
          <AlertCircle size={15}/>{draft.conflict ? '处理冲突' : '重试保存'}</button>
        : <span className="save"><CloudCheck size={16}/>{draft ? '保存中…' : '已保存'}</span>}
      <i className="line" />
      <IconButton icon={Maximize2} label="展开提示词" onClick={() => open('prompt')} />
    </header>
    <textarea className="prompt-input" aria-label="提示词" placeholder="输入任务提示词，内容将自动保存…" readOnly={locked}
      value={prompt} onChange={e => w.edit(active.id, e.target.value)} onBlur={() => !draft?.error && w.save(active.id).catch(w.handle)} />
    <footer>
      <span className="subtle">{Array.from(prompt).length} 字</span>
      <div className="spacer" />
      <button className="single" title="单独运行 (Ctrl + Enter)" disabled={!!busy.length || !prompt.trim()}
        onClick={() => w.run([active])}><Play size={14} fill="currentColor" strokeWidth={1.5}/>单独运行
        <kbd>Ctrl ↵</kbd>
      </button>
    </footer>
  </section>
}

function Result({ w, open }) {
  const { active, busy } = w
  const turn = active.history.at(-1)
  const running = busy.includes(active.id)
  return <section className="card output">
    <header className="card-head">
      <Sparkles size={20} className="accent"/><h2>运行结果</h2>
      {running ? <span className="badge working">运行中</span> : turn && <span className="badge done">已完成</span>}
      <div className="spacer"/>
      <IconButton icon={Copy} label="复制结果" disabled={!turn || running} onClick={() => copy(turn.result, w)} />
      <IconButton icon={Download} label="下载 Markdown" disabled={!turn || running} onClick={() => download(turn.result, active.title)}/>
      <i className="line" />
      <IconButton icon={Maximize2} label="展开结果" disabled={!turn || running} onClick={() => open('result')}/>
    </header>
    {running ? <div className="empty">
      <LoaderCircle className="spin accent" size={26}/><p>正在处理「{active.title}」…</p></div>
    : turn ? <>
      <div className="result-body" key={turn.batchId}>
        {turn.prompt !== w.prompt && <button className="previous" onClick={() => open('history')}>提示词已更改，当前显示上次的结果</button>}
        <Answer text={turn.result} />
      </div>
      <footer className="result-meta">
        <Bot size={15}/><span>{modelName(turn)}</span><b>·</b><Clock3 size={13}/>
        <time title={time(turn.createdAt, true)}>{time(turn.createdAt)}</time>
        <div className="spacer"/>
        <button onClick={() => open('history')} title="查看上下文历史">第 {active.history.length} 轮对话</button>
      </footer>
    </> : <div className="empty"><Sparkles size={26}/><p>运行后，结果会显示在这里</p></div>}
  </section>
}

function BatchBar({ w, open, menu, toggleMenu }) {
  const { busy, chosen, setSelected, mode } = w
  const [loading, setLoading] = useState(false)
  const merged = mode === 'merged'
  const Icon = merged ? Merge : Split
  async function preview() {
    setLoading(true)
    try { open('preview', await w.pack()) }
    catch (e) { w.handle(e) }
    finally { setLoading(false) }
  }
  return <footer className="batch-bar"><div className="batch-inner">
    <div className="selection" aria-live="polite" aria-busy={w.selecting} title={w.selecting ? '正在同步勾选' : '与本地 CLI 共用勾选'}>
      {w.selecting ? <LoaderCircle className="spin" size={18}/> : <Layers size={18}/>}
      <span>已选 <b>{chosen.length}</b> 项</span>
    </div>
    <div className="chips">
      {chosen.slice(0, 3).map(t => <div className="chip" key={t.id}>
        <TaskIcon size={14} color={t.color}/><span title={t.title}>{t.title}</span>
        <button aria-label={'移除' + t.title} onClick={() => setSelected(ids => ids.filter(id => id !== t.id))}><X size={13}/></button>
      </div>)}
      {chosen.length > 3 && <span title={chosen.slice(3).map(t => t.title).join('、')}>+{chosen.length - 3}</span>}
      {!chosen.length && <span>在左侧勾选要一起运行的标签</span>}
    </div>
    {busy.length ? <button className="btn stop" onClick={w.cancel}><Square size={14} fill="currentColor"/>停止运行</button> : <>
      <button className="preview btn" disabled={!chosen.length || loading} onClick={preview} title="预览任务与外部导入"><Eye size={17}/>预览</button>
      <div className="menu-root">
        <div className="run-group">
          <button className="run" disabled={!chosen.length || loading} onClick={() => w.run(chosen)}
            title={merged ? '同批任务会发送给同一个模型请求' : '为每个标签单独发送模型请求'}>
            <Icon size={17}/>{merged ? '合并运行' : '独立运行'}
          </button>
          <button aria-label="选择运行方式" title="选择运行方式" aria-expanded={menu === 'mode'}
            className="mode" onClick={() => toggleMenu('mode')}><ChevronDown size={16}/></button>
        </div>
        {menu === 'mode' && <div className="menu mode-menu">
          <h3>运行方式</h3>
          <button onClick={() => { w.setMode('merged'); toggleMenu() }}>
            <Merge size={17}/><span>合并运行<small>一次请求，模型可见同批任务</small></span>{merged && <Check size={16} className="accent"/>}
          </button>
          <button onClick={() => { w.setMode('isolated'); toggleMenu() }}>
            <Split size={17}/><span>独立运行<small>逐个请求，严格隔离上下文</small></span>{!merged && <Check size={16} className="accent"/>}
          </button>
          <hr/><button disabled={!chosen.length} onClick={preview}><Cable size={16}/>复制请求 / 导入结果</button>
        </div>}
      </div>
    </>}
  </div></footer>
}

function App() {
  const [dialog, setDialog] = useState(null)
  const w = useWorkspace(!!dialog)
  const [compact, setCompact] = usePreference('compact', false)
  const [mobile, setMobile] = useState(false)
  const [menu, setMenu] = useState(null)
  const scroll = useRef(null)
  function open(type, data) {
    setMobile(false)
    setMenu(null)
    setDialog({ type, data, taskId: w.active?.id })
  }
  function toggleMenu(id = null) { setMenu(menu === id ? null : id) }
  useEffect(() => {
    const outside = event => {
      if (!event.target.closest('.menu-root')) setMenu(null)
    }
    const shortcuts = event => {
      if (dialog) return
      if (event.key === 'Escape') { setMenu(null); setMobile(false) }
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing && w.active) {
        event.preventDefault()
        if (event.shiftKey) w.run(w.chosen)
        else if (w.prompt.trim()) w.run([w.active])
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', shortcuts)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', shortcuts)
    }
  })
  useEffect(() => {
    scroll.current?.scrollTo(0, 0)
    setMenu(null)
    setDialog(null)
  }, [w.active?.id])
  if (!w.config) return <div className="splash">
    {w.loadError ? <><p>{w.loadError}</p><button className="btn" onClick={w.refresh}>重试</button></> : <LoaderCircle className="spin accent"/>}
  </div>
  const props = { w, open, menu, toggleMenu, compact, togglePanel: () => setCompact(!compact) }
  const toast = w.toast && <div className={'toast ' + (w.toast.error ? 'error' : '')} role="status">
    {w.toast.error ? <XCircle size={17}/> : <CheckCircle2 size={17}/>}<span>{w.toast.message}</span>
    <IconButton icon={X} label="关闭提示" size={15} onClick={w.dismiss}/>
  </div>
  return <div className={'shell' + (compact ? ' compact' : '')}>
    <Sidebar {...props} mobile={mobile} hide={() => setMobile(false)}/>
    <main>
      <Header {...props} show={() => setMobile(true)}/>
      {w.loadError && <button className="connection" onClick={w.refresh}>{w.loadError} 点击重试</button>}
      <div className="scroll" ref={scroll}>
        {w.active ? <div className="content" key={w.active.id}>
          <Prompt w={w} open={open}/>
          <Result w={w} open={open}/>
        </div> : <div className="empty workspace-empty"><Layers size={38} className="accent"/><h2>还没有任务标签</h2>
          <button className="btn primary" onClick={() => open('create')}><Plus size={17}/>新建标签</button>
        </div>}
      </div>
      <BatchBar {...props}/>
    </main>
    {dialog && dialog.taskId === w.active?.id ? <Dialogs w={w} dialog={dialog} close={() => setDialog(null)} toast={toast}/> : toast}
  </div>
}

createRoot(document.getElementById('root')).render(<App/>)
