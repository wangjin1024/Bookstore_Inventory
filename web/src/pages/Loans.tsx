import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { findMembers, lookupCode } from '../lib/lookup'
import { normalizeIsbn } from '../lib/isbn'
import { formatDate, money } from '../lib/format'
import type { BookPrice, LoanOverview, MemberOverview } from '../lib/types'
import { ScanInput } from '../components/Scanner'
import { PageHeader, Modal, Loading, parseAmount, useToast } from '../components/ui'
import { MemberBar, MemberChooser, BookChooser } from '../components/MemberBar'
import { PaymentFields, emptyPayment, paymentError, receivedAmount, type PaymentState } from '../components/PaymentFields'
import { Icon } from '../components/Icon'

type Tab = 'lend' | 'return' | 'list'

export function LoansPage() {
  const [params, setParams] = useSearchParams()
  const tab = (params.get('tab') as Tab) || 'lend'
  const setTab = (t: Tab) => setParams(t === 'lend' ? {} : { tab: t }, { replace: true })
  return (
    <div className="page">
      <PageHeader title="借书 / 还书" />
      <div className="tabs" role="tablist">
        {([['lend', '借书'], ['return', '还书'], ['list', '在借列表']] as [Tab, string][]).map(([t, label]) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{label}</button>
        ))}
      </div>
      {tab === 'lend' && <LendPanel />}
      {tab === 'return' && <ReturnPanel />}
      {tab === 'list' && <LoanList />}
    </div>
  )
}

// ======================= 借书 =======================
interface LendResult { due_date: string; deposit_total: number; deposit_currency: 'SGD' | 'CNY'; payment_no: string | null; count: number }

function LendPanel() {
  const store = useStore()
  const toast = useToast()
  const [member, setMember] = useState<MemberOverview | null>(null)
  const [books, setBooks] = useState<BookPrice[]>([])
  const [payment, setPayment] = useState<PaymentState>(emptyPayment())
  const [notice, setNotice] = useState<{ kind: 'ok' | 'warn' | 'error'; text: string; isbn?: string } | null>(null)
  const [memberChoices, setMemberChoices] = useState<MemberOverview[] | null>(null)
  const [bookChoices, setBookChoices] = useState<BookPrice[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<LendResult | null>(null)

  const { today } = useSession()
  const currency = store.deposit_currency
  // 应还日期 = 「今天 + 默认借期」与「会员到期日」中更早的一个（与数据库 lend_books 一致）
  const normalDue = new Date(Date.parse(`${today}T00:00:00Z`) + store.default_loan_days * 86400000).toISOString().slice(0, 10)
  const cappedByMember = Boolean(member?.expires_at && member.expires_at < normalDue)
  const dueDate = cappedByMember ? member!.expires_at! : normalDue
  const deposit = Number(books.reduce((s, b) => s + Number(b.deposit_amount), 0).toFixed(2))
  const remaining = member ? member.loan_limit - member.active_loans : 0

  /** 会员能否借书：返回原因，可以借返回 null */
  const memberBlock = (m: MemberOverview): string | null => {
    if (m.member_state === 'disabled') return '会员已停用'
    if (m.member_state !== 'active') return '会员已过期或未开通，请先续期'
    if (store.block_borrow_when_overdue && m.overdue_loans > 0) return `有 ${m.overdue_loans} 本逾期未还，请先归还再借`
    if (m.active_loans >= m.loan_limit) return `已借 ${m.active_loans} 本，达到上限 ${m.loan_limit} 本`
    return null
  }
  const block = member ? memberBlock(member) : null

  const pickMember = (m: MemberOverview) => {
    setMemberChoices(null)
    // 再次扫到同一位会员：保留已扫的书
    if (member?.id === m.id) {
      setNotice({ kind: 'ok', text: `已是当前会员 ${m.name}，继续扫描要借的书` })
      return
    }
    // 换成另一位会员：已扫的书属于上一位会员，先确认
    if (member && books.length > 0
        && !confirm(`换成会员 ${m.name}？已扫描的 ${books.length} 本书会从清单中移除。`)) return
    setMember(m)
    setBooks([])
    const why = memberBlock(m)
    setNotice(why ? { kind: 'error', text: why } : { kind: 'ok', text: `已识别会员 ${m.name}，请扫描要借的书` })
  }

  const addBook = (b: BookPrice) => {
    if (!member) { setNotice({ kind: 'warn', text: '请先扫描会员卡' }); return }
    if (block) { setNotice({ kind: 'error', text: block }); return }
    if (books.some((x) => x.id === b.id)) { setNotice({ kind: 'warn', text: `《${b.title}》已在清单中，同一本书一次只借一册` }); return }
    if (b.status !== 'listed') { setNotice({ kind: 'warn', text: `《${b.title}》已下架` }); return }
    if (b.available_qty < 1) { setNotice({ kind: 'error', text: `《${b.title}》没有可借的库存（在店 ${b.stock_qty}，在借 ${b.on_loan_qty}）` }); return }
    if (books.length >= remaining) { setNotice({ kind: 'error', text: `超过借阅上限：已借 ${member.active_loans} 本，上限 ${member.loan_limit} 本` }); return }
    const left = remaining - books.length - 1
    setNotice({ kind: 'ok', text: `已加入《${b.title}》${left > 0 ? `，还可借 ${left} 本` : '，已达借阅上限'}` })
    setBooks((xs) => [...xs, b])
  }

  const onCode = async (code: string) => {
    try {
      const r = await lookupCode(store.id, code, { allowTitle: Boolean(member) })
      if (r.kind === 'members') r.members.length === 1 ? pickMember(r.members[0]) : setMemberChoices(r.members)
      else if (r.kind === 'book') addBook(r.book)
      else if (r.kind === 'books') setBookChoices(r.books)
      else if (r.kind === 'book-missing') setNotice({ kind: 'warn', text: `本店没有 ISBN ${r.isbn} 的书`, isbn: r.isbn })
      else setNotice({ kind: 'warn', text: `没有找到「${code}」对应的会员或书` })
    } catch (e) { toast.error(e) }
  }

  const reset = () => { setMember(null); setBooks([]); setPayment(emptyPayment()); setNotice(null); setResult(null) }

  const submit = async () => {
    if (!member || books.length === 0) return
    const err = deposit > 0 ? paymentError(payment, deposit) : null
    if (err) { toast.info(err); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('lend_books', {
        p_member: member.id,
        p_book_ids: books.map((b) => b.id),
        p_method: deposit > 0 ? payment.method : null,
        p_amount_received: deposit > 0 ? receivedAmount(payment, deposit) : null,
        p_reference_no: payment.referenceNo.trim() || null,
        p_proof_paths: payment.proofs.map((p) => p.path),
      })
      if (error) throw error
      setResult({ ...(data as Omit<LendResult, 'count'>), count: books.length })
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  return (
    <div className="split">
      <div className="split-main stack">
        <ScanInput onCode={onCode} autoFocus cameraContinuous
          placeholder={member ? '扫描要借的书（ISBN）或输入书名' : '先扫描会员卡，或输入卡号 / 手机号'} />
        {notice && (
          <div className={`banner ${notice.kind}`}>
            <span>{notice.text}</span>
            {notice.isbn && <Link to={`/books/new?isbn=${notice.isbn}`}>去录入</Link>}
            {member && block && member.member_state !== 'disabled' && member.member_state !== 'active' && <Link to={`/members/${member.id}`}>去续期</Link>}
          </div>
        )}
        {member
          ? <MemberBar member={member} onClear={reset}
              detail={<>在借 {member.active_loans}/{member.loan_limit}{member.overdue_loans > 0 && <span className="danger-text"> · 逾期 {member.overdue_loans}</span>}</>} />
          : <div className="card empty"><Icon name="member" size={34} /><div>第 1 步：扫描会员卡</div><div className="xs">会员卡上的条码或二维码，也可以输入手机号</div></div>}

        {member && !block && (
          <section className="card" style={{ padding: '6px 16px' }}>
            {books.length === 0 && <div className="empty">第 2 步：扫描要借的书（还可借 {remaining} 本）</div>}
            <div className="list">
              {books.map((b) => (
                <div key={b.id} className="list-row">
                  <div className="cover"><Icon name="book" /></div>
                  <div className="grow">
                    <div className="bold">{b.title}</div>
                    <div className="xs muted">{b.author ?? '—'} · 押金 {money(b.deposit_amount, b.deposit_currency)}</div>
                  </div>
                  <button type="button" className="btn ghost icon-btn" aria-label="移除" onClick={() => setBooks((xs) => xs.filter((x) => x.id !== b.id))}><Icon name="close" /></button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      <div className="split-side stack">
        <section className="card stack">
          <dl className="kv">
            <dt>借出</dt><dd>{books.length} 本</dd>
            <dt>应还</dt>
            <dd>
              {dueDate}
              <div className="xs muted">{cappedByMember ? `会员 ${dueDate} 到期，借期截至会员到期日` : `借期 ${store.default_loan_days} 天`}</div>
            </dd>
            <dt>押金</dt><dd className="money">{money(deposit, currency)}</dd>
          </dl>
          {deposit > 0 && books.length > 0 && (
            <PaymentFields storeId={store.id} currency={currency} amountDue={deposit} value={payment} onChange={setPayment} title="押金收款方式" />
          )}
          {deposit === 0 && books.length > 0 && <div className="banner ok">这些书不收押金</div>}
          <button type="button" className="btn lg block" disabled={busy || !member || !!block || books.length === 0} onClick={submit}>
            <Icon name="check" />{busy ? '提交中…' : books.length ? `确认借出 ${books.length} 本` : '确认借出'}
          </button>
        </section>
      </div>

      {memberChoices && <MemberChooser members={memberChoices} onPick={pickMember} onClose={() => setMemberChoices(null)} />}
      {bookChoices && <BookChooser books={bookChoices} onPick={(b) => { setBookChoices(null); addBook(b) }} onClose={() => setBookChoices(null)} />}
      {result && (
        <Modal title="借出成功" onClose={reset}>
          <div className="center stack" style={{ gap: 6 }}>
            <div style={{ color: 'var(--green)' }}><Icon name="check" size={48} /></div>
            <div className="bold">{member?.name} 借出 {result.count} 本</div>
            <div className="money-lg">应还日期 {formatDate(result.due_date)}</div>
            {Number(result.deposit_total) > 0 && <div className="small muted">已收押金 {money(result.deposit_total, result.deposit_currency)} · {result.payment_no}</div>}
          </div>
          <button type="button" className="btn lg block" autoFocus onClick={reset}>完成</button>
        </Modal>
      )}
    </div>
  )
}

// ======================= 还书 =======================
interface ReturnResult { status: 'returned' | 'lost'; overdue_days: number; deposit_refunded: number; deposit_deducted: number; deposit_currency: 'SGD' | 'CNY' }

function ReturnPanel() {
  const store = useStore()
  const toast = useToast()
  const [candidates, setCandidates] = useState<LoanOverview[] | null>(null)
  const [candidateTitle, setCandidateTitle] = useState('')
  const [current, setCurrent] = useState<LoanOverview | null>(null)
  const [done, setDone] = useState<(LoanOverview & { r: ReturnResult })[]>([])
  const [notice, setNotice] = useState<string | null>(null)

  const borrowed = () => supabase.from('loan_overview').select('*').eq('store_id', store.id).eq('status', 'borrowed')

  const onCode = async (code: string) => {
    // 正在处理一本书（弹窗打开）时，先不接新的扫码，免得把当前这本换掉
    if (current || candidates) return
    setNotice(null)
    try {
      const isbn = normalizeIsbn(code)
      if (isbn) {
        const { data, error } = await borrowed().eq('isbn13', isbn).order('due_date')
        if (error) throw error
        const loans = (data ?? []) as LoanOverview[]
        if (loans.length === 0) setNotice(`ISBN ${isbn} 没有在借记录`)
        else if (loans.length === 1) setCurrent(loans[0])
        else { setCandidateTitle(`《${loans[0].title}》有 ${loans.length} 位会员在借，请选择是谁还的`); setCandidates(loans) }
        return
      }
      const members = await findMembers(store.id, code)
      if (members.length === 0) { setNotice(`没有找到「${code}」对应的书或会员`); return }
      const { data, error } = await borrowed().in('member_id', members.map((m) => m.id)).order('due_date')
      if (error) throw error
      const loans = (data ?? []) as LoanOverview[]
      if (loans.length === 0) setNotice(`${members.map((m) => m.name).join('、')} 没有在借的书`)
      else if (loans.length === 1) setCurrent(loans[0])
      else { setCandidateTitle(`${loans[0].member_name} 在借 ${loans.length} 本，请选择要还的书`); setCandidates(loans) }
    } catch (e) { toast.error(e) }
  }

  return (
    <div className="split">
      <div className="split-main stack">
        <ScanInput onCode={onCode} autoFocus cameraContinuous placeholder="扫描归还书的 ISBN，或会员卡 / 手机号" />
        {notice && <div className="banner warn">{notice}</div>}
        <section className="card">
          <div className="card-title">本次已处理（{done.length}）</div>
          {done.length === 0 && <div className="small muted">扫描书背条码即可归还；同一本书多人在借时会让你选择会员。</div>}
          <div className="list">
            {done.map((d) => (
              <div key={d.id} className="list-row small">
                <span className="grow"><b>《{d.title}》</b> · {d.member_name}</span>
                <span className="right">
                  {d.r.status === 'lost' ? <span className="badge bad">丢失</span> : <span className="badge ok">已归还</span>}
                  <div className="xs muted">
                    {Number(d.r.deposit_refunded) > 0 && `退 ${money(d.r.deposit_refunded, d.r.deposit_currency)} `}
                    {Number(d.r.deposit_deducted) > 0 && `扣 ${money(d.r.deposit_deducted, d.r.deposit_currency)}`}
                  </div>
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
      <div className="split-side">
        <section className="card small muted stack" style={{ gap: 6 }}>
          <div className="card-title" style={{ color: 'var(--ink)' }}>还书说明</div>
          <div>· 正常归还：押金全额退还</div>
          <div>· 书籍损坏：可扣除部分押金，需填写原因</div>
          <div>· 书籍丢失：押金全额扣除，库存减 1</div>
          <div>· 逾期不罚款，但有逾期未还时不能再借</div>
        </section>
      </div>

      {candidates && (
        <Modal title="选择借阅记录" onClose={() => setCandidates(null)}>
          <div className="small muted">{candidateTitle}</div>
          <div className="list">
            {candidates.map((l) => (
              <button key={l.id} type="button" className="list-row plain-btn" onClick={() => { setCandidates(null); setCurrent(l) }}>
                <span className="grow"><b>{l.member_name}</b> <span className="xs muted">{l.card_no}</span><div className="xs muted">《{l.title}》· 应还 {formatDate(l.due_date)}</div></span>
                {l.is_overdue ? <span className="badge warn">逾期 {l.overdue_days} 天</span> : <span className="badge ok">未到期</span>}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {current && (
        <ReturnDialog loan={current} onClose={() => setCurrent(null)}
          onDone={(r) => { setDone((xs) => [{ ...current, r }, ...xs]); setCurrent(null); toast.ok(r.status === 'lost' ? '已登记丢失' : `《${current.title}》已归还`) }} />
      )}
    </div>
  )
}

function ReturnDialog({ loan, onClose, onDone }: { loan: LoanOverview; onClose: () => void; onDone: (r: ReturnResult) => void }) {
  const store = useStore()
  const toast = useToast()
  const [mode, setMode] = useState<'normal' | 'damaged' | 'lost'>('normal')
  const [deduct, setDeduct] = useState('')
  const [reason, setReason] = useState('')
  const [refund, setRefund] = useState<PaymentState>(emptyPayment('cash'))
  const [busy, setBusy] = useState(false)

  const depositAmt = Number(loan.deposit_amount)
  const deductAmt = mode === 'lost' ? depositAmt : mode === 'damaged' ? Math.min(parseAmount(deduct) ?? 0, depositAmt) : 0
  const refundAmt = Number((depositAmt - deductAmt).toFixed(2))

  const submit = async () => {
    if (mode === 'damaged' && (deductAmt <= 0 || !reason.trim())) { toast.info('请填写扣除金额和原因'); return }
    if (refundAmt > 0 && !refund.method) { toast.info('请选择退款方式'); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('return_loan', {
        p_loan: loan.id,
        p_refund_method: refundAmt > 0 ? refund.method : 'cash',
        p_deduct: mode === 'normal' ? 0 : deductAmt,
        p_deduct_reason: mode === 'lost' ? (reason.trim() || '书籍丢失') : reason.trim() || null,
        p_lost: mode === 'lost',
        p_reference_no: refund.referenceNo.trim() || null,
        p_proof_paths: refund.proofs.map((p) => p.path),
      })
      if (error) throw error
      onDone(data as ReturnResult)
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  return (
    <Modal title="确认还书" onClose={onClose}>
      <div className="stack" style={{ gap: 4 }}>
        <div className="bold">《{loan.title}》</div>
        <div className="small muted">{loan.member_name} · {loan.card_no} · 借于 {formatDate(loan.borrowed_at)}</div>
        <div className="small">应还 {formatDate(loan.due_date)}{' '}
          {loan.is_overdue ? <span className="badge warn">逾期 {loan.overdue_days} 天</span> : <span className="badge ok">按时归还</span>}
        </div>
      </div>
      <div className="segmented full" role="group" aria-label="归还情况">
        {([['normal', '正常归还'], ['damaged', '损坏扣押金'], ['lost', '丢失']] as const).map(([v, l]) => (
          <button key={v} type="button" className={mode === v ? 'on' : ''} aria-pressed={mode === v} onClick={() => setMode(v)}>{l}</button>
        ))}
      </div>
      {mode === 'damaged' && (
        <div className="grid2">
          <label className="field">扣除金额（押金 {money(depositAmt, loan.deposit_currency)}）
            <input className="input" inputMode="decimal" value={deduct} onChange={(e) => setDeduct(e.target.value)} />
          </label>
          <label className="field">原因
            <input className="input" value={reason} placeholder="如：封面破损" onChange={(e) => setReason(e.target.value)} />
          </label>
        </div>
      )}
      {mode === 'lost' && (
        <>
          <div className="banner error">押金 {money(depositAmt, loan.deposit_currency)} 全额扣除，库存减 1 本</div>
          <label className="field">备注（选填）<input className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        </>
      )}
      <dl className="kv">
        <dt>押金</dt><dd>{money(depositAmt, loan.deposit_currency)}</dd>
        {deductAmt > 0 && <><dt>扣除</dt><dd className="danger-text">{money(deductAmt, loan.deposit_currency)}</dd></>}
        <dt>退还</dt><dd className="money">{money(refundAmt, loan.deposit_currency)}</dd>
      </dl>
      {refundAmt > 0 && (
        <PaymentFields storeId={store.id} currency={loan.deposit_currency} amountDue={refundAmt} value={refund} onChange={setRefund} direction="out" title="退款方式" />
      )}
      <button type="button" className={`btn lg block${mode === 'lost' ? ' danger' : ''}`} disabled={busy} onClick={submit}>
        {busy ? '提交中…' : mode === 'lost' ? '确认登记丢失' : '确认归还'}
      </button>
    </Modal>
  )
}

// ======================= 在借列表 =======================
function LoanList() {
  const store = useStore()
  const [rows, setRows] = useState<LoanOverview[] | null>(null)
  const [overdueOnly, setOverdueOnly] = useState(false)

  const load = useCallback(async () => {
    let q = supabase.from('loan_overview').select('*').eq('store_id', store.id).eq('status', 'borrowed')
    if (overdueOnly) q = q.eq('is_overdue', true)
    const { data } = await q.order('due_date').limit(500)
    setRows((data ?? []) as LoanOverview[])
  }, [store.id, overdueOnly])
  useEffect(() => { load() }, [load])

  return (
    <div className="stack">
      <div className="spread">
        <label className="check"><input type="checkbox" checked={overdueOnly} onChange={(e) => setOverdueOnly(e.target.checked)} />只看逾期</label>
        <span className="small muted">{rows?.length ?? 0} 本</span>
      </div>
      {!rows ? <Loading /> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead><tr><th>书名</th><th>会员</th><th>借出</th><th>应还</th><th>押金</th><th>状态</th></tr></thead>
            <tbody>
              {rows.map((l) => (
                <tr key={l.id}>
                  <td><b>《{l.title}》</b></td>
                  <td><Link to={`/members/${l.member_id}`}>{l.member_name}</Link> <span className="xs muted">{l.card_no} · {l.member_phone}</span></td>
                  <td className="hide-mobile">{formatDate(l.borrowed_at)}</td>
                  <td>应还 {formatDate(l.due_date)}</td>
                  <td className="hide-mobile">{money(l.deposit_amount, l.deposit_currency)}</td>
                  <td>{l.is_overdue ? <span className="badge warn">逾期 {l.overdue_days} 天</span> : <span className="badge ok">在借</span>}</td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={6} className="empty">没有在借的书</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
