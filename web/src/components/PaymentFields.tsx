import { useRef, useState } from 'react'
import { Icon } from './Icon'
import { useToast, parseAmount } from './ui'
import { METHOD_LABEL, METHODS, currencySymbol, money } from '../lib/format'
import { uploadReceipt } from '../lib/upload'
import type { Currency, PaymentMethod } from '../lib/types'

export interface ProofItem { path: string; preview: string }

export interface PaymentState {
  method: PaymentMethod | null
  received: string
  referenceNo: string
  proofs: ProofItem[]
}

export const emptyPayment = (method: PaymentMethod | null = null): PaymentState => ({
  method, received: '', referenceNo: '', proofs: [],
})

/** 收款校验：返回错误提示，没问题返回 null */
export function paymentError(p: PaymentState, amountDue: number, opts: { direction?: 'in' | 'out' } = {}): string | null {
  if (!p.method) return '请选择收款方式'
  if (opts.direction === 'out') return null
  const received = parseAmount(p.received) ?? amountDue
  if (received + 1e-9 < amountDue) return '实收金额不能少于应收金额'
  if (p.method !== 'cash' && p.proofs.length === 0) return '非现金收款请上传收款凭据'
  return null
}

export function receivedAmount(p: PaymentState, amountDue: number): number {
  return parseAmount(p.received) ?? amountDue
}

/** 收款方式 + 实收金额（多付记小费）+ 参考号 + 凭据上传 */
export function PaymentFields({ storeId, currency, amountDue, value, onChange, direction = 'in', title = '收款方式' }: {
  storeId: string
  currency: Currency
  amountDue: number
  value: PaymentState
  onChange: (v: PaymentState) => void
  direction?: 'in' | 'out'
  title?: string
}) {
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const set = (patch: Partial<PaymentState>) => onChange({ ...value, ...patch })

  const received = parseAmount(value.received)
  const tip = direction === 'in' && received !== null ? received - amountDue : 0
  const short = direction === 'in' && received !== null && received + 1e-9 < amountDue
  const proofRequired = direction === 'in' && value.method !== null && value.method !== 'cash'

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return
    setUploading(true)
    try {
      const added: ProofItem[] = []
      for (const f of Array.from(files)) {
        if (f.size > 10 * 1024 * 1024) { toast.error('图片不能超过 10MB'); continue }
        const path = await uploadReceipt(storeId, f)
        added.push({ path, preview: URL.createObjectURL(f) })
      }
      onChange({ ...value, proofs: [...value.proofs, ...added] })
    } catch (e) {
      toast.error(e)
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  return (
    <div className="stack">
      <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
        <legend className="field" style={{ marginBottom: 6, padding: 0 }}>{title}</legend>
        <div className="grid3">
          {METHODS.map((m) => (
            <button key={m} type="button" className={`chip${value.method === m ? ' on' : ''}`}
              aria-pressed={value.method === m} onClick={() => set({ method: m })}>
              {METHOD_LABEL[m]}
            </button>
          ))}
        </div>
      </fieldset>

      {direction === 'in' && (
        <div className="grid2">
          <label className="field">实收金额（{currencySymbol(currency)}）
            <input className="input" inputMode="decimal" placeholder={String(amountDue)}
              value={value.received} onChange={(e) => set({ received: e.target.value })} />
          </label>
          <label className="field">转账参考号（选填）
            <input className="input" value={value.referenceNo} onChange={(e) => set({ referenceNo: e.target.value })} />
          </label>
        </div>
      )}
      {direction === 'in' && tip > 0.0001 && (
        <div className="banner ok"><span>多付 <b>{money(tip, currency)}</b>，将记为小费</span></div>
      )}
      {short && <div className="banner error">实收少于应收 {money(amountDue, currency)}</div>}

      {(direction === 'in' || value.method !== 'cash') && (
        <div className="field">
          <span>
            {direction === 'in' ? '收款凭据' : '退款凭据（选填）'}
            {proofRequired && <span className="danger-text"> * 非现金必填</span>}
          </span>
          <div className="proofs">
            {value.proofs.map((p) => (
              <div key={p.path} className="proof" style={{ backgroundImage: `url(${p.preview})` }}>
                <button type="button" aria-label="删除凭据"
                  onClick={() => set({ proofs: value.proofs.filter((x) => x.path !== p.path) })}>×</button>
              </div>
            ))}
            <button type="button" className={`proof-add${proofRequired && value.proofs.length === 0 ? ' required' : ''}`}
              disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Icon name="camera" />
              {uploading ? '上传中…' : '拍照 / 相册'}
            </button>
            <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => onFiles(e.target.files)} />
          </div>
        </div>
      )}
    </div>
  )
}
