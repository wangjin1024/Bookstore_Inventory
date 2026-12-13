import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { money } from '../lib/format'
import type { DailySummaryRow, LoanOverview } from '../lib/types'
import { Icon } from '../components/Icon'
import { MobileMoreLinks } from '../components/Layout'

interface HomeData {
  summary: DailySummaryRow[]
  overdue: LoanOverview[]
  overdueCount: number
  onLoanCount: number
  depositHeld: number
  lowStock: number
}

export function HomePage() {
  const store = useStore()
  const { staff, today, effectiveRate } = useSession()
  const [data, setData] = useState<HomeData | null>(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      const [summary, overdue, onLoan, low] = await Promise.all([
        supabase.from('daily_payment_summary').select('*').eq('store_id', store.id).eq('day', today),
        supabase.from('loan_overview').select('*', { count: 'exact' }).eq('store_id', store.id)
          .eq('is_overdue', true).order('due_date').limit(4),
        supabase.from('loans').select('deposit_amount').eq('store_id', store.id).eq('status', 'borrowed'),
        supabase.from('book_prices').select('id', { count: 'exact', head: true }).eq('store_id', store.id)
          .eq('status', 'listed').lte('available_qty', 1),
      ])
      if (!alive) return
      const loans = (onLoan.data ?? []) as { deposit_amount: number }[]
      setData({
        summary: (summary.data ?? []) as DailySummaryRow[],
        overdue: (overdue.data ?? []) as LoanOverview[],
        overdueCount: overdue.count ?? 0,
        onLoanCount: loans.length,
        depositHeld: loans.reduce((s, l) => s + Number(l.deposit_amount), 0),
        lowStock: low.count ?? 0,
      })
    })()
    return () => { alive = false }
  }, [store.id, today])

  const sum = (type: string, currency: string, field: 'amount_due' | 'tip_amount' | 'payment_count') =>
    (data?.summary ?? []).filter((r) => r.type === type && r.currency === currency)
      .reduce((s, r) => s + Number(r[field]), 0)
  const tips = (c: string) => (data?.summary ?? []).filter((r) => r.currency === c).reduce((s, r) => s + Number(r.tip_amount), 0)

  const hour = new Date().getHours()
  const greet = hour < 11 ? '早上好' : hour < 18 ? '下午好' : '晚上好'

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <div className="xs muted">{store.name} · {today}</div>
          <h1 className="page-title">{greet}，{staff?.name}</h1>
        </div>
        {effectiveRate !== null && <span className="badge ok">汇率 {effectiveRate}</span>}
      </div>

      <section className="hero stack" style={{ gap: 8 }}>
        <div className="small" style={{ opacity: .85 }}>今日书款</div>
        <div className="row wrap" style={{ alignItems: 'baseline', gap: 14 }}>
          <span className="money-lg" style={{ fontSize: 32 }}>{money(sum('sale', 'SGD', 'amount_due'), 'SGD')}</span>
          <span style={{ fontSize: 17 }}>{money(sum('sale', 'CNY', 'amount_due'), 'CNY')}</span>
        </div>
        <div className="row wrap xs" style={{ gap: 14, opacity: .9 }}>
          <span>{sum('sale', 'SGD', 'payment_count') + sum('sale', 'CNY', 'payment_count')} 笔销售</span>
          <span>会费 {money(sum('membership_fee', 'SGD', 'amount_due'), 'SGD')}{sum('membership_fee', 'CNY', 'amount_due') > 0 ? ` / ${money(sum('membership_fee', 'CNY', 'amount_due'), 'CNY')}` : ''}</span>
          <span>小费 {money(tips('SGD'), 'SGD')}{tips('CNY') > 0 ? ` / ${money(tips('CNY'), 'CNY')}` : ''}</span>
        </div>
      </section>

      <section className="grid2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
        <Link to="/cashier" className="btn dark lg" style={{ height: 76, justifyContent: 'flex-start', paddingLeft: 18 }}>
          <Icon name="scan" size={26} />扫码卖书
        </Link>
        <Link to="/loans" className="btn outline lg" style={{ height: 76, justifyContent: 'flex-start', paddingLeft: 18, background: 'var(--paper)' }}>
          <Icon name="loans" size={26} />借书
        </Link>
        <Link to="/loans?tab=return" className="btn outline lg" style={{ height: 76, justifyContent: 'flex-start', paddingLeft: 18, background: 'var(--paper)' }}>
          <Icon name="return" size={26} />还书
        </Link>
        <Link to="/books/new" className="btn outline lg" style={{ height: 76, justifyContent: 'flex-start', paddingLeft: 18, background: 'var(--paper)' }}>
          <Icon name="book" size={26} />录入 / 入库
        </Link>
      </section>

      <section className="card">
        <div className="spread" style={{ marginBottom: 6 }}>
          <h2 style={{ fontSize: 16 }}>逾期未还</h2>
          <span className={`badge ${data?.overdueCount ? 'warn' : 'ok'}`}>{data?.overdueCount ?? 0} 本</span>
        </div>
        <div className="list">
          {data?.overdue.map((l) => (
            <div key={l.id} className="list-row small">
              <span className="grow">{l.member_name} · 《{l.title}》</span>
              <span className="nowrap" style={{ color: 'var(--amber)' }}>逾期 {l.overdue_days} 天</span>
            </div>
          ))}
          {data && data.overdue.length === 0 && <div className="small muted" style={{ padding: '6px 0' }}>没有逾期的书</div>}
        </div>
        {(data?.overdueCount ?? 0) > 0 && <Link to="/members?view=overdue" className="small bold">查看全部并联系会员</Link>}
      </section>

      <section className="grid-auto">
        <Link to="/members?view=deposits" className="stat">未退押金<b>{money(data?.depositHeld ?? 0, store.deposit_currency)}</b><span className="xs">{data?.onLoanCount ?? 0} 本在借</span></Link>
        <Link to="/books?filter=low" className="stat">低库存<b className={data?.lowStock ? 'danger-text' : ''}>{data?.lowStock ?? 0} 种</b><span className="xs">可用数 ≤ 1</span></Link>
      </section>

      <div className="mobile-only"><MobileMoreLinks /></div>
    </div>
  )
}
