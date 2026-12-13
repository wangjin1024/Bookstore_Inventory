import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { feeCny } from '../lib/pricing'
import { money } from '../lib/format'
import type { Currency, Member, MembershipPlan } from '../lib/types'
import { Modal, Segmented, Loading, useToast } from './ui'
import { PaymentFields, emptyPayment, paymentError, receivedAmount, type PaymentState } from './PaymentFields'

/** 与 Postgres 的 date + interval 'n months' - 1 一致（月末自动对齐） */
export function membershipEnd(start: string, months: number): string {
  const [y, m, d] = start.split('-').map(Number)
  const total = m - 1 + months
  const ty = y + Math.floor(total / 12)
  const tm = total % 12
  const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate()
  const end = new Date(Date.UTC(ty, tm, Math.min(d, lastDay)) - 86400000)
  return end.toISOString().slice(0, 10)
}

export function membershipStart(expiresAt: string | null, today: string): string {
  if (expiresAt && expiresAt >= today) {
    const next = new Date(Date.parse(`${expiresAt}T00:00:00Z`) + 86400000)
    return next.toISOString().slice(0, 10)
  }
  return today
}

export interface MembershipResult { payment_no: string; start_date: string; end_date: string; currency: Currency; fee: number; tip: number }

/** 开卡 / 续期：选择方案 → 收会费（带凭据）→ 生成有效期 */
export function MembershipDialog({ member, onClose, onDone, title = '开卡 / 续期' }: {
  member: Pick<Member, 'id' | 'name' | 'expires_at'>
  onClose: () => void
  onDone: (r: MembershipResult) => void
  title?: string
}) {
  const store = useStore()
  const { effectiveRate, today } = useSession()
  const toast = useToast()
  const [plans, setPlans] = useState<MembershipPlan[] | null>(null)
  const [planId, setPlanId] = useState<string | null>(null)
  const [currency, setCurrency] = useState<Currency>('SGD')
  const [payment, setPayment] = useState<PaymentState>(emptyPayment())
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    supabase.from('membership_plans').select('*').eq('store_id', store.id).eq('active', true)
      .order('duration_months').then(({ data }) => {
        const list = (data ?? []) as MembershipPlan[]
        setPlans(list)
        if (list.length) setPlanId(list[list.length - 1].id)
      })
  }, [store.id])

  const plan = plans?.find((p) => p.id === planId) ?? null
  const fee = !plan ? null : currency === 'SGD' ? Number(plan.fee_sgd)
    : feeCny(Number(plan.fee_sgd), plan.fee_cny === null ? null : Number(plan.fee_cny), effectiveRate)
  const start = membershipStart(member.expires_at, today)
  const end = plan ? membershipEnd(start, plan.duration_months) : null

  const submit = async () => {
    if (!plan || fee === null) { toast.info('请选择方案'); return }
    const err = paymentError(payment, fee)
    if (err) { toast.info(err); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('purchase_membership', {
        p_member: member.id,
        p_plan: plan.id,
        p_currency: currency,
        p_method: payment.method,
        p_amount_received: receivedAmount(payment, fee),
        p_reference_no: payment.referenceNo.trim() || null,
        p_proof_paths: payment.proofs.map((p) => p.path),
      })
      if (error) throw error
      onDone(data as MembershipResult)
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  return (
    <Modal title={title} onClose={onClose}>
      <div className="small muted">{member.name} · 当前有效期 {member.expires_at ?? '未开通'}</div>
      {!plans ? <Loading /> : plans.length === 0 ? (
        <div className="banner warn">还没有会费方案，请店长在「设置 → 会费方案」中添加</div>
      ) : (
        <>
          <div className="grid2">
            {plans.map((p) => (
              <button key={p.id} type="button" className={`chip${p.id === planId ? ' on' : ''}`} style={{ height: 'auto', padding: '10px 12px', textAlign: 'left' }}
                aria-pressed={p.id === planId} onClick={() => setPlanId(p.id)}>
                <div className="bold">{p.name}</div>
                <div className="xs">{p.duration_months} 个月 · {money(p.fee_sgd, 'SGD')}</div>
              </button>
            ))}
          </div>
          <Segmented value={currency} full label="收费币种" onChange={(c) => { setCurrency(c); setPayment((p) => ({ ...p, received: '' })) }}
            options={[{ value: 'SGD', label: '新币 S$' }, { value: 'CNY', label: '人民币 ¥' }]} />
          <dl className="kv">
            <dt>会费</dt><dd className="money">{fee === null ? '缺少汇率' : money(fee, currency)}</dd>
            <dt>有效期</dt><dd>{start} 至 <b>{end ?? '—'}</b></dd>
          </dl>
          {fee !== null && <PaymentFields storeId={store.id} currency={currency} amountDue={fee} value={payment} onChange={setPayment} />}
          <button type="button" className="btn lg block" disabled={busy || !plan || fee === null} onClick={submit}>
            {busy ? '提交中…' : `确认收费 ${fee === null ? '' : money(receivedAmount(payment, fee), currency)}`}
          </button>
        </>
      )}
    </Modal>
  )
}
