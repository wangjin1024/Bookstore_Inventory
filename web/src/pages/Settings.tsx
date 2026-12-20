import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { formatDateTime, money } from '../lib/format'
import { resetStaffPassword } from '../lib/admin'
import type { Currency, ExchangeRate, MembershipPlan, Staff, Store } from '../lib/types'
import { PageHeader, Modal, Segmented, parseAmount, useToast } from '../components/ui'
import { RateDialog, GOOGLE_RATE_URL } from '../components/RateDialog'
import { AddStaffDialog, CredentialsDialog } from '../components/AccountDialogs'
import { MobileMoreLinks } from '../components/Layout'
import { Icon } from '../components/Icon'

const TIMEZONES = ['Asia/Singapore', 'Asia/Kuala_Lumpur', 'Asia/Shanghai', 'Asia/Hong_Kong', 'Asia/Taipei']

export function SettingsPage() {
  const { isOwner } = useSession()
  return (
    <div className="page" style={{ maxWidth: 960 }}>
      <PageHeader title="书店设置" sub={isOwner ? undefined : '只有店长可以修改设置'} />
      <RateSection />
      <StoreSection />
      <PlansSection />
      <StaffSection />
      <div className="mobile-only"><MobileMoreLinks /></div>
    </div>
  )
}

// ---------------- 汇率 ----------------
function RateSection() {
  const store = useStore()
  const { isOwner, todayRate, effectiveRate, effectiveRateDate } = useSession()
  const [open, setOpen] = useState(false)
  const [history, setHistory] = useState<(ExchangeRate & { staff: { name: string } | null })[]>([])

  useEffect(() => {
    supabase.from('exchange_rates').select('*, staff(name)').eq('store_id', store.id)
      .order('rate_date', { ascending: false }).limit(14)
      .then(({ data }) => setHistory((data ?? []) as typeof history))
  }, [store.id, todayRate?.sgd_to_cny])

  return (
    <section className="card stack">
      <div className="spread">
        <div>
          <div className="card-title" style={{ margin: 0 }}>今日汇率</div>
          <div className="small muted">每天开店时录入，当天所有自动换算的人民币价都按它计算</div>
        </div>
        <div className="row">
          <a className="btn ghost" href={GOOGLE_RATE_URL} target="_blank" rel="noreferrer"><Icon name="external" />查 Google</a>
          {isOwner && <button type="button" className="btn" onClick={() => setOpen(true)}>{todayRate ? '修改' : '录入'}</button>}
        </div>
      </div>
      <div className="row" style={{ alignItems: 'baseline' }}>
        <span className="money-lg">{effectiveRate ?? '—'}</span>
        <span className="small muted">1 新币 = ? 人民币 {todayRate ? '（今日）' : effectiveRateDate ? `（${effectiveRateDate}，今日未录入）` : '（尚未录入）'}</span>
      </div>
      {history.length > 0 && (
        <details>
          <summary className="small" style={{ cursor: 'pointer' }}>最近 {history.length} 天</summary>
          <div className="list">
            {history.map((r) => (
              <div key={r.id} className="list-row small">
                <span className="grow">{r.rate_date}</span>
                <span className="bold">{r.sgd_to_cny}</span>
                <span className="xs muted" style={{ width: 120, textAlign: 'right' }}>{r.staff?.name ?? ''} {formatDateTime(r.entered_at, store.timezone).slice(-5)}</span>
              </div>
            ))}
          </div>
        </details>
      )}
      {open && <RateDialog onClose={() => setOpen(false)} />}
    </section>
  )
}

// ---------------- 书店资料 / 价格 / 借阅规则 ----------------
function StoreSection() {
  const store = useStore()
  const { isOwner, refreshStore } = useSession()
  const toast = useToast()
  const [f, setF] = useState(() => toForm(store))
  const [busy, setBusy] = useState(false)
  useEffect(() => setF(toForm(store)), [store])
  const set = (p: Partial<ReturnType<typeof toForm>>) => setF((x) => ({ ...x, ...p }))

  const discountNum = parseAmount(f.discount)
  const save = async () => {
    if (!f.name.trim()) { toast.info('请填写书店名称'); return }
    if (discountNum === null || discountNum <= 0 || discountNum > 10) { toast.info('会员折扣请填 0–10 之间的数，如 9 表示 9 折，10 表示不打折'); return }
    const days = Number(f.loanDays), limit = Number(f.loanLimit)
    if (!(days >= 1 && days <= 365)) { toast.info('借期需为 1–365 天'); return }
    if (!(limit >= 1 && limit <= 100)) { toast.info('借阅上限需为 1–100 本'); return }
    const factor = parseAmount(f.factor)
    if (factor === null || factor <= 0 || factor > 10) { toast.info('内部新币转化率请填大于 0 的数，如 0.5'); return }
    const factorChanged = factor !== Number(store.sgd_per_cny) || Number(f.step) !== Number(store.sgd_rounding_step)
    if (factorChanged && !confirm('修改转化率或取整方式后，所有按人民币标价定价的书会重新计算新币售价（手动设定新币价的书不变）。确定吗？')) return
    setBusy(true)
    const { error } = await supabase.from('stores').update({
      name: f.name.trim(),
      address: f.address.trim() || null,
      phone: f.phone.trim() || null,
      timezone: f.timezone,
      payment_info: f.paymentInfo.trim() || null,
      member_discount_rate: Number((discountNum / 10).toFixed(3)),
      sgd_rounding_step: Number(f.step),
      sgd_per_cny: factor,
      default_loan_days: days,
      default_loan_limit: limit,
      default_deposit: parseAmount(f.deposit) ?? 0,
      deposit_currency: f.depositCurrency,
      block_borrow_when_overdue: f.blockOverdue,
    }).eq('id', store.id)
    setBusy(false)
    if (error) { toast.error(error); return }
    await refreshStore()
    toast.ok('设置已保存')
  }

  const ro = !isOwner
  return (
    <>
      <section className="card stack">
        <div className="card-title" style={{ margin: 0 }}>书店资料</div>
        <div className="grid2">
          <label className="field">书店名称<input className="input" value={f.name} disabled={ro} onChange={(e) => set({ name: e.target.value })} /></label>
          <label className="field">电话<input className="input" value={f.phone} disabled={ro} onChange={(e) => set({ phone: e.target.value })} /></label>
        </div>
        <label className="field">地址<input className="input" value={f.address} disabled={ro} onChange={(e) => set({ address: e.target.value })} /></label>
        <div className="grid2">
          <label className="field">时区（决定“今天”和逾期的计算）
            <select className="select" value={f.timezone} disabled={ro} onChange={(e) => set({ timezone: e.target.value })}>
              {[...new Set([f.timezone, ...TIMEZONES])].map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className="field">收款信息（PayNow 号码、银行账号等）<input className="input" value={f.paymentInfo} disabled={ro} onChange={(e) => set({ paymentInfo: e.target.value })} /></label>
        </div>
      </section>

      <section className="card stack">
        <div className="card-title" style={{ margin: 0 }}>价格规则</div>
        <label className="field">
          <span>内部新币转化率 <span className="hint">新币售价 = 人民币标价 × 此值</span></span>
          <input className="input strong" inputMode="decimal" value={f.factor} disabled={ro} onChange={(e) => set({ factor: e.target.value })} />
        </label>
        <div className="small muted">
          例：标价 ¥20 的书，新币售价 {money(roundStep(20 * (parseAmount(f.factor) ?? 0), Number(f.step)), 'SGD')}。
          客人付人民币时不按标价收，而是按<b>新币售价 × 当日汇率</b>收，保留到分（如 S$10.00 × 5.01 = ¥50.10）。
        </div>
        <div className="grid2">
          <label className="field">
            <span>会员折扣（折）<span className="hint">9 = 9 折，8.5 = 85 折，10 = 不打折</span></span>
            <input className="input" inputMode="decimal" value={f.discount} disabled={ro} onChange={(e) => set({ discount: e.target.value })} />
          </label>
          <div className="field">新币售价、会员价取整到
            <Segmented value={f.step} full onChange={(v) => !ro && set({ step: v })}
              options={[{ value: '0.01', label: '1 分' }, { value: '0.05', label: '5 分' }, { value: '0.10', label: '1 角' }]} />
          </div>
        </div>
        <div className="small muted">
          例：S$25.00 的书，会员价 {money(roundStep(25 * (discountNum ?? 10) / 10, Number(f.step)), 'SGD')}，付人民币时按会员价 × 当日汇率收。多收的记为小费。
          可在单本书上设置“不参与会员折扣”。
        </div>
      </section>

      <section className="card stack">
        <div className="card-title" style={{ margin: 0 }}>借阅规则</div>
        <div className="grid2">
          <label className="field">默认借期（天）<input className="input" inputMode="numeric" value={f.loanDays} disabled={ro} onChange={(e) => set({ loanDays: e.target.value.replace(/\D/g, '') })} /></label>
          <label className="field">每位会员同时最多借（本）<input className="input" inputMode="numeric" value={f.loanLimit} disabled={ro} onChange={(e) => set({ loanLimit: e.target.value.replace(/\D/g, '') })} /></label>
        </div>
        <div className="grid2">
          <label className="field">每本默认押金（可为 0）<input className="input" inputMode="decimal" value={f.deposit} disabled={ro} onChange={(e) => set({ deposit: e.target.value })} /></label>
          <div className="field">押金币种
            <Segmented value={f.depositCurrency} full onChange={(v) => !ro && set({ depositCurrency: v })}
              options={[{ value: 'SGD', label: '新币' }, { value: 'CNY', label: '人民币' }]} />
          </div>
        </div>
        <label className="check"><input type="checkbox" checked={f.blockOverdue} disabled={ro} onChange={(e) => set({ blockOverdue: e.target.checked })} />有逾期未还的书时，不能再借</label>
        {isOwner && <button type="button" className="btn lg" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存设置'}</button>}
      </section>
    </>
  )
}

const roundStep = (n: number, step: number) => Number((Math.round(n / step + 1e-9) * step).toFixed(2))

function toForm(s: Store) {
  return {
    name: s.name, address: s.address ?? '', phone: s.phone ?? '', timezone: s.timezone, paymentInfo: s.payment_info ?? '',
    discount: String(Number((Number(s.member_discount_rate) * 10).toFixed(2))),
    step: Number(s.sgd_rounding_step).toFixed(2) as '0.01' | '0.05' | '0.10',
    factor: String(Number(s.sgd_per_cny ?? 0.5)),
    loanDays: String(s.default_loan_days), loanLimit: String(s.default_loan_limit),
    deposit: String(s.default_deposit), depositCurrency: s.deposit_currency as Currency, blockOverdue: s.block_borrow_when_overdue,
  }
}

// ---------------- 会费方案 ----------------
function PlansSection() {
  const store = useStore()
  const { isOwner } = useSession()
  const [plans, setPlans] = useState<MembershipPlan[]>([])
  const [editing, setEditing] = useState<MembershipPlan | 'new' | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('membership_plans').select('*').eq('store_id', store.id).order('active', { ascending: false }).order('duration_months')
    setPlans((data ?? []) as MembershipPlan[])
  }, [store.id])
  useEffect(() => { load() }, [load])

  return (
    <section className="card stack">
      <div className="spread">
        <div className="card-title" style={{ margin: 0 }}>会费方案</div>
        {isOwner && <button type="button" className="btn outline sm" onClick={() => setEditing('new')}><Icon name="plus" size={16} />新增</button>}
      </div>
      <div className="list">
        {plans.map((p) => (
          <div key={p.id} className="list-row">
            <span className="grow"><b>{p.name}</b> <span className="small muted">{p.duration_months} 个月</span>{!p.active && <span className="badge neutral" style={{ marginLeft: 6 }}>已停用</span>}</span>
            <span className="small">{money(p.fee_sgd, 'SGD')} · {p.fee_cny === null ? <span className="muted">人民币按汇率</span> : money(p.fee_cny, 'CNY')}</span>
            {isOwner && <button type="button" className="btn ghost sm" onClick={() => setEditing(p)}>编辑</button>}
          </div>
        ))}
        {plans.length === 0 && <div className="small muted">还没有会费方案。开卡和续期前需要先添加，例如“年卡 12 个月 S$30”。</div>}
      </div>
      {editing && <PlanDialog plan={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); load() }} />}
    </section>
  )
}

function PlanDialog({ plan, onClose, onDone }: { plan: MembershipPlan | null; onClose: () => void; onDone: () => void }) {
  const store = useStore()
  const toast = useToast()
  const [name, setName] = useState(plan?.name ?? '')
  const [months, setMonths] = useState(String(plan?.duration_months ?? 12))
  const [feeSgd, setFeeSgd] = useState(plan ? String(plan.fee_sgd) : '')
  const [feeCny, setFeeCny] = useState(plan?.fee_cny === null || !plan ? '' : String(plan.fee_cny))
  const [active, setActive] = useState(plan?.active ?? true)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    const m = Number(months), sgd = parseAmount(feeSgd)
    if (!name.trim() || !(m >= 1 && m <= 120) || sgd === null) { toast.info('请填写名称、月数（1–120）和新币会费'); return }
    const row = { name: name.trim(), duration_months: m, fee_sgd: sgd, fee_cny: parseAmount(feeCny), active }
    setBusy(true)
    const { error } = plan
      ? await supabase.from('membership_plans').update(row).eq('id', plan.id)
      : await supabase.from('membership_plans').insert({ ...row, store_id: store.id })
    setBusy(false)
    if (error) toast.error(error); else { toast.ok('已保存'); onDone() }
  }

  return (
    <Modal title={plan ? '编辑会费方案' : '新增会费方案'} onClose={onClose}>
      <div className="grid2">
        <label className="field">名称<input className="input" value={name} placeholder="如：年卡" onChange={(e) => setName(e.target.value)} /></label>
        <label className="field">时长（月）<input className="input" inputMode="numeric" value={months} onChange={(e) => setMonths(e.target.value.replace(/\D/g, ''))} /></label>
      </div>
      <div className="grid2">
        <label className="field">新币会费 S$<input className="input" inputMode="decimal" value={feeSgd} onChange={(e) => setFeeSgd(e.target.value)} /></label>
        <label className="field"><span>人民币会费 ¥ <span className="hint">留空按当天汇率换算</span></span><input className="input" inputMode="decimal" value={feeCny} onChange={(e) => setFeeCny(e.target.value)} /></label>
      </div>
      {plan && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />可用（停用后不能再选，已有会员不受影响）</label>}
      <button type="button" className="btn lg block" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存'}</button>
    </Modal>
  )
}

// ---------------- 人员 ----------------
function StaffSection() {
  const store = useStore()
  const { isOwner, staff: me } = useSession()
  const toast = useToast()
  const [list, setList] = useState<Staff[]>([])
  const [adding, setAdding] = useState(false)
  const [cred, setCred] = useState<{ email: string; password: string } | null>(null)

  const load = useCallback(async () => {
    const { data } = await supabase.from('staff').select('*').eq('store_id', store.id).order('role').order('created_at')
    setList((data ?? []) as Staff[])
  }, [store.id])
  useEffect(() => { load() }, [load])

  /** 店长管理本店店员 */
  const canManage = (s: Staff) => s.id !== me?.id && isOwner && s.role === 'staff'

  const toggle = async (s: Staff) => {
    const next = s.status === 'active' ? 'disabled' : 'active'
    if (next === 'disabled' && !confirm(`停用 ${s.name} 的账号？停用后不能登录书店系统。`)) return
    const { error } = await supabase.from('staff').update({ status: next }).eq('id', s.id)
    if (error) toast.error(error); else { toast.ok(next === 'active' ? '已启用' : '已停用'); load() }
  }

  const reset = async (s: Staff) => {
    if (!confirm(`为 ${s.name} 重置密码？旧密码将失效。`)) return
    try {
      const r = await resetStaffPassword(s.id)
      setCred({ email: r.email ?? s.name, password: r.temp_password })
    } catch (e) { toast.error(e) }
  }

  if (!isOwner) return null
  return (
    <section className="card stack">
      <div className="spread">
        <div className="card-title" style={{ margin: 0 }}>人员与账号</div>
        <button type="button" className="btn outline sm" onClick={() => setAdding(true)}><Icon name="plus" size={16} />添加店员</button>
      </div>
      <div className="list">
        {list.map((s) => (
          <div key={s.id} className="list-row">
            <span className="grow">
              <b>{s.name}</b> <span className="badge neutral">{s.role === 'owner' ? '店长' : '店员'}</span>
              {s.status !== 'active' && <span className="badge bad" style={{ marginLeft: 6 }}>已停用</span>}
              {s.must_change_password && s.status === 'active' && <span className="xs muted"> · 未改初始密码</span>}
            </span>
            {canManage(s) && (
              <span className="row" style={{ gap: 4 }}>
                <button type="button" className="btn ghost sm" onClick={() => reset(s)}>重置密码</button>
                <button type="button" className="btn ghost sm" style={{ color: s.status === 'active' ? 'var(--brick)' : undefined }} onClick={() => toggle(s)}>{s.status === 'active' ? '停用' : '启用'}</button>
              </span>
            )}
          </div>
        ))}
      </div>
      {adding && <AddStaffDialog storeId={store.id} onClose={() => setAdding(false)} onDone={load} />}
      {cred && <CredentialsDialog title="密码已重置" email={cred.email} password={cred.password} onClose={() => setCred(null)} />}
    </section>
  )
}
