import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { signedReceiptUrl } from '../lib/upload'
import { METHOD_LABEL, PAYMENT_TYPE_LABEL, dayRangeUtc, formatDateTime, formatTime, money } from '../lib/format'
import { downloadCsv } from '../lib/csv'
import type { Currency, DailySummaryRow, Payment, PaymentType } from '../lib/types'
import { PageHeader, Loading, Modal, Segmented, useToast } from '../components/ui'
import { Icon } from '../components/Icon'

type Row = Payment & {
  members: { name: string; card_no: string } | null
  staff: { name: string } | null
  payment_proofs: { storage_path: string }[]
}
type Kind = 'all' | 'sale' | 'membership_fee' | 'deposit'
const KIND_TYPES: Record<Kind, PaymentType[] | null> = {
  all: null,
  sale: ['sale'],
  membership_fee: ['membership_fee'],
  deposit: ['deposit_collect', 'deposit_refund', 'deposit_deduct'],
}
const RECONCILE_LABEL = { unchecked: '未核对', confirmed: '已核对', questioned: '有疑问' } as const

export function RecordsPage() {
  const store = useStore()
  const { today } = useSession()
  const [day, setDay] = useState(today)
  const [kind, setKind] = useState<Kind>('all')
  const [rows, setRows] = useState<Row[] | null>(null)
  const [summary, setSummary] = useState<DailySummaryRow[]>([])
  const [open, setOpen] = useState<Row | null>(null)

  const load = useCallback(async () => {
    setRows(null)
    const [from, to] = dayRangeUtc(day, store.timezone)
    let q = supabase.from('payments').select('*, members(name, card_no), staff(name), payment_proofs(storage_path)')
      .eq('store_id', store.id).gte('created_at', from).lt('created_at', to)
    const types = KIND_TYPES[kind]
    if (types) q = q.in('type', types)
    const [p, s] = await Promise.all([
      q.order('created_at', { ascending: false }).limit(1000),
      supabase.from('daily_payment_summary').select('*').eq('store_id', store.id).eq('day', day),
    ])
    setRows((p.data ?? []) as Row[])
    setSummary((s.data ?? []) as DailySummaryRow[])
  }, [store.id, store.timezone, day, kind])
  useEffect(() => { load() }, [load])

  const shift = (n: number) => setDay(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10))

  const exportCsv = () => {
    if (!rows) return
    downloadCsv(`收款记录-${day}.csv`,
      ['单号', '时间', '类型', '方向', '币种', '应收', '实收', '小费', '方式', '参考号', '会员', '经手人', '凭据数', '核对', '作废', '作废原因'],
      rows.map((r) => [r.payment_no, formatDateTime(r.created_at, store.timezone), PAYMENT_TYPE_LABEL[r.type], r.direction === 'in' ? '收' : '付',
        r.currency, r.amount_due, r.amount_received, r.tip_amount, r.method ? METHOD_LABEL[r.method] : '', r.reference_no,
        r.members ? `${r.members.name} ${r.members.card_no}` : '', r.staff?.name, r.payment_proofs.length,
        RECONCILE_LABEL[r.reconcile_status], r.voided ? '是' : '', r.void_reason]))
  }

  return (
    <div className="page">
      <PageHeader title="收款记录与每日汇总"
        actions={<button type="button" className="btn outline" onClick={exportCsv} disabled={!rows?.length}><Icon name="download" />导出当天</button>} />

      <div className="row wrap">
        <button type="button" className="btn outline icon-btn" aria-label="前一天" onClick={() => shift(-1)}><Icon name="back" /></button>
        <input className="input" type="date" value={day} max={today} style={{ width: 180 }} onChange={(e) => e.target.value && setDay(e.target.value)} />
        <button type="button" className="btn outline icon-btn" aria-label="后一天" disabled={day >= today} onClick={() => shift(1)} style={{ transform: 'scaleX(-1)' }}><Icon name="back" /></button>
        {day !== today && <button type="button" className="btn ghost" onClick={() => setDay(today)}>回到今天</button>}
      </div>

      <DailySummary rows={summary} />

      <div style={{ overflowX: 'auto' }}>
        <Segmented value={kind} onChange={setKind} label="类型"
          options={[{ value: 'all', label: '全部' }, { value: 'sale', label: '销售' }, { value: 'membership_fee', label: '会费' }, { value: 'deposit', label: '押金' }]} />
      </div>

      {!rows ? <Loading /> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>时间 / 单号</th><th>类型</th><th>会员</th><th>方式</th><th className="right">金额</th><th>凭据</th><th>核对</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="clickable" onClick={() => setOpen(r)}>
                  <td>
                    <b>{formatTime(r.created_at, store.timezone)}</b> <span className="xs muted">{r.payment_no}</span>
                    {r.voided && <span className="badge bad" style={{ marginLeft: 6 }}>已作废</span>}
                    <div className="xs mobile-only">
                      {PAYMENT_TYPE_LABEL[r.type]} · {r.method ? METHOD_LABEL[r.method] : '内部'} ·{' '}
                      <b className={r.voided ? 'strike' : ''}>{r.direction === 'out' ? '−' : ''}{money(r.amount_due, r.currency)}</b>
                      {Number(r.tip_amount) > 0 && ` · 小费 ${money(r.tip_amount, r.currency)}`}
                      {r.payment_proofs.length > 0 && ` · 凭据 ${r.payment_proofs.length}`}
                    </div>
                  </td>
                  <td className="hide-mobile">{PAYMENT_TYPE_LABEL[r.type]}</td>
                  <td className="hide-mobile">{r.members?.name ?? <span className="muted">散客</span>}</td>
                  <td className="hide-mobile">{r.method ? METHOD_LABEL[r.method] : <span className="muted">内部</span>}</td>
                  <td className="hide-mobile right">
                    <span className={`money${r.voided ? ' strike muted' : ''}`}>{r.direction === 'out' ? '−' : ''}{money(r.amount_due, r.currency)}</span>
                    {Number(r.tip_amount) > 0 && <div className="xs ok-text">小费 {money(r.tip_amount, r.currency)}</div>}
                  </td>
                  <td className="hide-mobile">{r.payment_proofs.length > 0 ? <span className="badge ok">{r.payment_proofs.length} 张</span> : r.method === 'cash' ? <span className="xs muted">现金</span> : ''}</td>
                  <td className="hide-mobile"><span className={`badge ${r.reconcile_status === 'confirmed' ? 'ok' : r.reconcile_status === 'questioned' ? 'warn' : 'neutral'}`}>{RECONCILE_LABEL[r.reconcile_status]}</span></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={7} className="empty">这天没有记录</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {open && <PaymentDetail row={open} onClose={() => setOpen(null)} onChanged={() => { setOpen(null); load() }} />}
    </div>
  )
}

/** 每日汇总：书款、会费、扣除的押金（赔偿）计入收入；收取 / 退还的押金不算收入；小费单列 */
function DailySummary({ rows }: { rows: DailySummaryRow[] }) {
  const sum = (c: Currency, types: PaymentType[], f: 'amount_due' | 'tip_amount' | 'payment_count' = 'amount_due') =>
    rows.filter((r) => r.currency === c && types.includes(r.type)).reduce((s, r) => s + Number(r[f]), 0)
  const currencies = (['SGD', 'CNY'] as Currency[]).filter((c) => rows.some((r) => r.currency === c))
  const methods = [...new Set(rows.filter((r) => r.direction === 'in' && r.method).map((r) => `${r.currency}|${r.method}`))]

  if (rows.length === 0) return <section className="card small muted">这天没有收付款</section>

  return (
    <section className="grid-auto">
      {currencies.map((c) => {
        const income = sum(c, ['sale']) + sum(c, ['membership_fee']) + sum(c, ['deposit_deduct'])
        const tips = sum(c, ['sale', 'membership_fee', 'deposit_collect'], 'tip_amount')
        return (
          <div key={c} className="card stack" style={{ gap: 6 }}>
            <div className="spread"><span className="bold">{c === 'SGD' ? '新币' : '人民币'}营业收入</span><span className="money-lg">{money(income, c)}</span></div>
            <dl className="kv">
              <dt>书款</dt><dd>{money(sum(c, ['sale']), c)}（{sum(c, ['sale'], 'payment_count')} 笔）</dd>
              <dt>会费</dt><dd>{money(sum(c, ['membership_fee']), c)}（{sum(c, ['membership_fee'], 'payment_count')} 笔）</dd>
              <dt>赔偿（扣押金）</dt><dd>{money(sum(c, ['deposit_deduct']), c)}</dd>
              <dt>小费</dt><dd className="ok-text">{money(tips, c)}</dd>
            </dl>
            <div className="xs muted">押金：收 {money(sum(c, ['deposit_collect']), c)} · 退 {money(sum(c, ['deposit_refund']), c)}（不计入收入）</div>
          </div>
        )
      })}
      <div className="card stack" style={{ gap: 6 }}>
        <div className="bold">按收款方式（实收）</div>
        <dl className="kv">
          {methods.map((k) => {
            const [c, m] = k.split('|') as [Currency, keyof typeof METHOD_LABEL]
            const amt = rows.filter((r) => r.currency === c && r.method === m && r.direction === 'in').reduce((s, r) => s + Number(r.amount_received), 0)
            const out = rows.filter((r) => r.currency === c && r.method === m && r.direction === 'out').reduce((s, r) => s + Number(r.amount_received), 0)
            return [<dt key={k + 't'}>{METHOD_LABEL[m]}</dt>, <dd key={k + 'd'}>{money(amt, c)}{out > 0 && <span className="xs muted"> （退 {money(out, c)}）</span>}</dd>]
          })}
        </dl>
        <div className="xs muted">用于和 PayNow / 银行 / 微信 / 现金对账</div>
      </div>
    </section>
  )
}

interface SaleDetail { id: string; sale_no: string; status: string; sale_items: { qty: number; unit_price: number; is_member_price: boolean; books: { title: string } | null }[] }

function PaymentDetail({ row, onClose, onChanged }: { row: Row; onClose: () => void; onChanged: () => void }) {
  const store = useStore()
  const { isOwner } = useSession()
  const toast = useToast()
  const [urls, setUrls] = useState<string[]>([])
  const [sale, setSale] = useState<SaleDetail | null>(null)
  const [voiding, setVoiding] = useState(false)
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [big, setBig] = useState<string | null>(null)

  useEffect(() => {
    Promise.all(row.payment_proofs.map((p) => signedReceiptUrl(p.storage_path))).then((xs) => setUrls(xs.filter(Boolean) as string[]))
    if (row.type === 'sale') {
      supabase.from('sales').select('id, sale_no, status, sale_items(qty, unit_price, is_member_price, books(title))')
        .eq('payment_id', row.id).maybeSingle().then(({ data }) => setSale(data as SaleDetail | null))
    }
  }, [row])

  const setReconcile = async (s: Payment['reconcile_status']) => {
    const { error } = await supabase.from('payments').update({ reconcile_status: s }).eq('id', row.id)
    if (error) toast.error(error); else { toast.ok('已更新核对状态'); onChanged() }
  }

  const voidSale = async () => {
    if (!sale || !reason.trim()) return
    setBusy(true)
    const { error } = await supabase.rpc('void_sale', { p_sale: sale.id, p_reason: reason.trim() })
    setBusy(false)
    if (error) toast.error(error); else { toast.ok('已作废，库存已加回'); onChanged() }
  }

  return (
    <Modal title={`${PAYMENT_TYPE_LABEL[row.type]} ${row.payment_no}`} onClose={onClose}>
      {row.voided && <div className="banner error">已作废：{row.void_reason}</div>}
      <dl className="kv">
        <dt>时间</dt><dd>{formatDateTime(row.created_at, store.timezone)}</dd>
        <dt>{row.direction === 'out' ? '退还' : '应收'}</dt><dd className="money">{money(row.amount_due, row.currency)}</dd>
        {row.direction === 'in' && <><dt>实收</dt><dd>{money(row.amount_received, row.currency)}{Number(row.tip_amount) > 0 && <span className="ok-text">（小费 {money(row.tip_amount, row.currency)}）</span>}</dd></>}
        <dt>方式</dt><dd>{row.method ? METHOD_LABEL[row.method] : '内部转账'}{row.reference_no ? ` · 参考号 ${row.reference_no}` : ''}</dd>
        {row.fx_rate && <><dt>汇率</dt><dd>{row.fx_rate}</dd></>}
        <dt>会员</dt><dd>{row.members ? <Link to={`/members/${row.member_id}`}>{row.members.name} {row.members.card_no}</Link> : '散客'}</dd>
        <dt>经手人</dt><dd>{row.staff?.name ?? '—'}</dd>
      </dl>

      {sale && (
        <div className="list">
          {sale.sale_items.map((it, i) => (
            <div key={i} className="list-row small">
              <span className="grow">《{it.books?.title}》{it.is_member_price && <span className="badge ok" style={{ marginLeft: 6 }}>会员价</span>}</span>
              <span className="nowrap">{money(it.unit_price, row.currency)} × {it.qty}</span>
            </div>
          ))}
        </div>
      )}

      {row.payment_proofs.length > 0 && (
        <div className="field"><span>收款凭据</span>
          <div className="proofs">
            {urls.map((u) => <button key={u} type="button" className="proof" style={{ backgroundImage: `url(${u})`, cursor: 'zoom-in' }} aria-label="查看大图" onClick={() => setBig(u)} />)}
          </div>
        </div>
      )}

      {isOwner && !row.voided && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="small bold">核对状态</div>
          <div className="segmented full">
            {(['unchecked', 'confirmed', 'questioned'] as const).map((s) => (
              <button key={s} type="button" className={row.reconcile_status === s ? 'on' : ''} onClick={() => setReconcile(s)}>{RECONCILE_LABEL[s]}</button>
            ))}
          </div>
        </div>
      )}

      {isOwner && sale && sale.status !== 'voided' && (
        voiding ? (
          <div className="stack" style={{ gap: 8 }}>
            <label className="field">作废原因 *<input className="input" value={reason} autoFocus placeholder="如：扫错书 / 顾客退货" onChange={(e) => setReason(e.target.value)} /></label>
            <div className="banner warn">作废后库存加回，这笔收款不计入汇总。如已收款，请另行退款给顾客。</div>
            <button type="button" className="btn danger block" disabled={busy || !reason.trim()} onClick={voidSale}>{busy ? '处理中…' : '确认作废'}</button>
          </div>
        ) : <button type="button" className="btn outline block" style={{ color: 'var(--brick)', borderColor: 'var(--brick)' }} onClick={() => setVoiding(true)}>作废这笔销售</button>
      )}

      {big && (
        <div className="modal-backdrop" style={{ alignItems: 'center', zIndex: 70 }} onClick={() => setBig(null)}>
          <img src={big} alt="收款凭据" className="receipt-img" />
        </div>
      )}
    </Modal>
  )
}
