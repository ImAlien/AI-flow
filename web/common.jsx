import { useEffect, useRef } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  CodeXml, FileText, Languages, Lightbulb, MessagesSquare, PenLine, X, LoaderCircle,
} from 'lucide-react'

export const styles = {
  violet: { icon: FileText, name: '紫色文档' },
  blue: { icon: Languages, name: '蓝色语言' },
  orange: { icon: PenLine, name: '橙色写作' },
  green: { icon: CodeXml, name: '绿色代码' },
  pink: { icon: Lightbulb, name: '粉色灯泡' },
  cyan: { icon: MessagesSquare, name: '青色对话' },
}

export function TaskIcon({ color = 'violet', size = 18, spinning = false }) {
  const Icon = spinning ? LoaderCircle : styles[color].icon
  return <span className={`task-icon ${color}`}>
    <Icon className={spinning ? 'spin' : ''} size={size} />
  </span>
}

export function IconButton({ icon: Icon, label, size = 17, className = '', ...props }) {
  return <button type="button" className={'icon-btn ' + className} aria-label={label} title={label} {...props}>
    <Icon size={size} />
  </button>
}

export function Dialog({ title, close, children, variant = '' }) {
  const ref = useRef(null)
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    dialog.querySelector('[data-focus]')?.focus()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} className={'dialog ' + variant} aria-labelledby="dialog-title"
    onCancel={e => { e.preventDefault(); close() }} onClick={e => { if (e.target === ref.current) close() }}>
    <div className="dialog-inner">
      <header><h2 id="dialog-title">{title}</h2>
        <IconButton icon={X} label="关闭" size={20} onClick={close} />
      </header>
      {children}
    </div>
  </dialog>
}

const mdComponents = {
  a: ({ children, href }) => /^https?:\/\//i.test(href)
    ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <>{children}</>,
  img: ({ alt }) => <span>{alt}</span>,
}

export function Answer({ text }) {
  return <div className="markdown">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={mdComponents}>{text}</Markdown>
  </div>
}

export function modelName(turn) {
  return turn.provider === 'demo' ? '本地演示' : turn.model
}

export function time(value, withDate = false) {
  return new Date(value).toLocaleString('zh-CN', {
    ...(withDate && { year: 'numeric', month: '2-digit', day: '2-digit' }),
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  })
}

export async function copy(text, w) {
  try {
    await navigator.clipboard.writeText(text)
    w.notify('已复制到剪贴板')
  } catch {
    w.notify('无法访问剪贴板，请手动选择文本复制', true)
  }
}

export function download(text, name) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }))
  link.download = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_') + '.md'
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
