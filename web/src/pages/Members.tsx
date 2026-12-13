import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { safeTerm, MEMBER_STATE_LABEL, memberStateBadge } from '../lib/lookup'
import { formatDate, money } from '../lib/format'
import type { LoanOverview, MemberOverview } from '../lib/types'
import { PageHeader, Loading, Segmented } from '../components/ui'
import { Icon } from '../components/Icon'
import { CameraScanner } from '../components/Scanner'
import { downloadCsv } from '../lib/csv'

type View = 'all' | 'expiring' | 'expired' | 'overdue' | 'deposits'
const PAGE = 50

export function MembersPage() {
  const [params, setParams] = useSearchParams()
  const view = (params.get('view') as View) || 'all'
  const setView = (v: View) => setParams(v === 'all' ? {} : { view: v }, { replace: true })

  return (
    <div className="page">
      <PageHeader title="会员" actions={<Link to="/members/new" className="btn"><Icon name="plus" />新增会员</Link>} />
      <div style={{ overflowX: 'auto' }}>
        <Segmented value={view} onChange={setView} label="视图" options={[
          { value: 'all', label: '全部' }, { value: 'expiring', label: '30 天内到期' }, { value: 'expired', label: '已过期' },
          { value: 'overdue', label: '逾期未还' }, { value: 'deposits', label: '押金台账' },
        ]} />
      </div>
      {view === 'overdue' ? <OverdueList /> : <MemberList view={view} />}
    </div>
  )
}

function addDays(day: string, n: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
}

function MemberList({ view }: { view: Exclude<View, 'overdue'> }) {
  const store = useStore()
  const { today } = useSession()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [rows, setRows] = useState<MemberOverview[] | null>(null)
  const [total, setTotal] = useState(0)
  const [depositSum, setDepositSum] = useState(0)
  const [limit, setLimit] = useState(PAGE)
  const [camera, setCamera] = useState(false)

  const query = () => {
    let s = supabase.from('member_overview').select('*', { count: 'exact' }).eq('store_id', store.id)
    const t = safeTerm(q)
    if (t) s = s.or(`name.ilike.*${t}*,card_no.ilike.*${t.toUpperCase()}*,phone.ilike.*${t}*`)
    if (view === 'expiring') s = s.eq('member_state', 'active').lte('expires_at', addDays(today, 30))
    if (view === 'expired') s = s.eq('member_state', 'expired')
    if (view === 'deposits') s = s.gt('deposit_held', 0)
    return view === 'expiring' ? s.order('expires_at') : view === 'deposits' ? s.order('deposit_held', { ascending: false }) : s.order('created_at', { ascending: false })
  }

  useEffect(() => {
    let alive = true
    const t = setTimeout(async () => {
      const { data, count } = await query().limit(limit)
      if (!alive) return
      setRows((data ?? []) as MemberOverview[])
      setTotal(count ?? 0)
      if (view === 'deposits') {
        const all = await supabase.from('member_overview').select('deposit_held').eq('store_id', store.id).gt('deposit_held', 0)
        if (alive) setDepositSum(((all.data ?? []) as { deposit_held: number }[]).reduce((s, r) => s + Number(r.deposit_held), 0))
      }
    }, 250)
    return () => { alive = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.id, q, view, limit, today])

  const exportCsv = async () => {
    const { data } = await query().limit(5000)
    downloadCsv(`会员-${today}.csv`, ['卡号', '姓名', '手机', '邮箱', '状态', '有效期至', '在借', '借阅上限', '逾期', '未退押金'],
      ((data ?? []) as MemberOverview[]).map((m) => [m.card_no, m.name, m.phone, m.email, MEMBER_STATE_LABEL[m.member_state],
        m.expires_at, m.active_loans, m.loan_limit, m.overdue_loans, m.deposit_held]))
  }

  return (
    <div className="stack">
      <div className="row wrap">
        <div className="search">
          <Icon name="search" size={18} />
          <input className="input" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE) }} placeholder="姓名 / 卡号 / 手机号" aria-label="搜索会员" />
        </div>
        <button type="button" className="btn dark icon-btn" style={{ height: 46, width: 46 }} aria-label="扫会员卡" onClick={() => setCamera((c) => !c)}>
          <Icon name={camera ? 'close' : 'scan'} />
        </button>
        <button type="button" className="btn outline hide-mobile" onClick={exportCsv}><Icon name="download" />导出</button>
      </div>
      {camera && <CameraScanner hint="扫描会员卡条码 / 二维码" onCode={(c) => { setCamera(false); setQ(c) }} />}
      {view === 'deposits' && (
        <div className="banner warn"><span>未退押金合计 <b>{money(depositSum, store.deposit_currency)}</b>，{total} 位会员</span></div>
      )}
      <div className="small muted">{total} 位会员</div>
      {!rows ? <Loading /> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>会员</th><th>手机</th><th>状态</th><th>有效期至</th><th className="right">在借</th><th className="right">押金</th></tr></thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.id} className="clickable" onClick={() => navigate(`/members/${m.id}`)}>
                  <td>
                    <Link to={`/members/${m.id}`} className="list-link bold" onClick={(e) => e.stopPropagation()}>{m.name}</Link> <span className="xs muted">{m.card_no}</span>
                    <div className="xs mobile-only">
                      <span className={`badge ${memberStateBadge(m.member_state)}`}>{MEMBER_STATE_LABEL[m.member_state]}</span>{' '}
                      至 {formatDate(m.expires_at)} · 在借 {m.active_loans}/{m.loan_limit}
                      {m.overdue_loans > 0 && <span className="danger-text"> · 逾期 {m.overdue_loans}</span>}
                      {Number(m.deposit_held) > 0 && ` · 押金 ${money(m.deposit_held, store.deposit_currency)}`}
                    </div>
                  </td>
                  <td className="hide-mobile">{m.phone}</td>
                  <td className="hide-mobile"><span className={`badge ${memberStateBadge(m.member_state)}`}>{MEMBER_STATE_LABEL[m.member_state]}</span></td>
                  <td className="hide-mobile">{formatDate(m.expires_at)}</td>
                  <td className="hide-mobile right">{m.active_loans}/{m.loan_limit}{m.overdue_loans > 0 && <div className="xs danger-text">逾期 {m.overdue_loans}</div>}</td>
                  <td className="hide-mobile right">{Number(m.deposit_held) > 0 ? money(m.deposit_held, store.deposit_currency) : ''}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={6} className="empty">没有符合条件的会员</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {rows && rows.length < total && <button type="button" className="btn outline" onClick={() => setLimit((l) => l + PAGE)}>加载更多</button>}
    </div>
  )
}

/** 逾期名单：按会员列出逾期的书，方便联系 */
function OverdueList() {
  const store = useStore()
  const [rows, setRows] = useState<LoanOverview[] | null>(null)
  useEffect(() => {
    supabase.from('loan_overview').select('*').eq('store_id', store.id).eq('is_overdue', true)
      .order('due_date').limit(500).then(({ data }) => setRows((data ?? []) as LoanOverview[]))
  }, [store.id])

  if (!rows) return <Loading />
  const groups = new Map<string, LoanOverview[]>()
  rows.forEach((l) => groups.set(l.member_id, [...(groups.get(l.member_id) ?? []), l]))

  return (
    <div className="stack">
      <div className="small muted">{groups.size} 位会员，{rows.length} 本逾期未还。有逾期的会员不能再借书。</div>
      {[...groups.values()].map((loans) => (
        <section key={loans[0].member_id} className="card">
          <div className="spread">
            <div>
              <Link to={`/members/${loans[0].member_id}`} className="bold">{loans[0].member_name}</Link> <span className="xs muted">{loans[0].card_no}</span>
            </div>
            <a className="btn outline sm" href={`tel:${loans[0].member_phone}`}>{loans[0].member_phone}</a>
          </div>
          <div className="list">
            {loans.map((l) => (
              <div key={l.id} className="list-row small">
                <span className="grow">《{l.title}》<span className="xs muted"> 应还 {formatDate(l.due_date)}</span></span>
                <span className="badge warn">逾期 {l.overdue_days} 天</span>
              </div>
            ))}
          </div>
        </section>
      ))}
      {rows.length === 0 && <div className="card empty">没有逾期未还的书</div>}
    </div>
  )
}
