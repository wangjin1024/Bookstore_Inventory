import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Icon } from './Icon'
import { errorMessage } from '../lib/errors'

// ---------------- Toast ----------------
type ToastKind = 'ok' | 'error' | 'info'
interface ToastItem { id: number; kind: ToastKind; text: string }
interface ToastApi {
  ok: (text: string) => void
  error: (err: unknown) => void
  info: (text: string) => void
}
const ToastCtx = createContext<ToastApi | null>(null)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const push = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random()
    setItems((xs) => [...xs, { id, kind, text }])
    setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== id)), kind === 'error' ? 6000 : 3000)
  }, [])
  const api: ToastApi = {
    ok: (t) => push('ok', t),
    info: (t) => push('info', t),
    error: (e) => push('error', errorMessage(e)),
  }
  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div className="toast-wrap" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  )
}

export function useToast(): ToastApi {
  const v = useContext(ToastCtx)
  if (!v) throw new Error('useToast outside ToastProvider')
  return v
}

// ---------------- Modal ----------------
export function Modal({ title, onClose, children, dismissible = true }: {
  title: string
  onClose: () => void
  children: ReactNode
  dismissible?: boolean
}) {
  useEffect(() => {
    if (!dismissible) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dismissible, onClose])
  return (
    <div className="modal-backdrop" onClick={dismissible ? onClose : undefined}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="spread">
          <div className="modal-title">{title}</div>
          {dismissible && (
            <button type="button" className="btn ghost icon-btn" aria-label="关闭" onClick={onClose}>
              <Icon name="close" />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  )
}

// ---------------- 页面头部 ----------------
export function PageHeader({ title, sub, back, actions }: {
  title: string
  sub?: ReactNode
  back?: string
  actions?: ReactNode
}) {
  return (
    <div className="page-header">
      <div className="row" style={{ alignItems: 'center' }}>
        {back && (
          <Link to={back} className="back-link" aria-label="返回"><Icon name="back" /></Link>
        )}
        <div>
          <h1 className="page-title">{title}</h1>
          {sub && <div className="page-sub">{sub}</div>}
        </div>
      </div>
      {actions && <div className="toolbar">{actions}</div>}
    </div>
  )
}

export function Loading({ text = '加载中…' }: { text?: string }) {
  return <div className="empty">{text}</div>
}

export function Segmented<T extends string>({ value, options, onChange, full, label }: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  full?: boolean
  label?: string
}) {
  return (
    <div className={`segmented${full ? ' full' : ''}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" className={o.value === value ? 'on' : ''}
          aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** 解析金额输入：空字符串返回 null */
export function parseAmount(s: string): number | null {
  const t = s.replace(/[^0-9.]/g, '')
  if (t === '') return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}
