import { useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { lookupCode } from '../lib/lookup'
import { unitPrice } from '../lib/pricing'
import { money } from '../lib/format'
import type { BookPrice, Currency, MemberOverview, PaymentMethod } from '../lib/types'
import { ScanInput } from '../components/Scanner'
import { PageHeader, Segmented, Modal, useToast } from '../components/ui'
import { MemberBar, MemberChooser, BookChooser } from '../components/MemberBar'
import { PaymentFields, emptyPayment, paymentError, receivedAmount, type PaymentState } from '../components/PaymentFields'
import { Icon } from '../components/Icon'

interface CartLine { book: BookPrice; qty: number }

/** 选了收款方式就自动切换结算币种：微信、支付宝收人民币；PayNow、银行转账收新币；现金和其他不变 */
const METHOD_CURRENCY: Partial<Record<PaymentMethod, Currency>> = {
  wechat: 'CNY', alipay: 'CNY', paynow: 'SGD', bank_transfer: 'SGD',
}

interface SaleResult {
  sale_no: string
  currency: Currency
  total: number
  amount_received: number
  tip: number
  member_price_applied: boolean
}

export function CashierPage() {
  const store = useStore()
  const { effectiveRate } = useSession()
  const toast = useToast()

  const [currency, setCurrency] = useState<Currency>('SGD')
  const [member, setMember] = useState<MemberOverview | null>(null)
  const [cart, setCart] = useState<CartLine[]>([])
  const [payment, setPayment] = useState<PaymentState>(emptyPayment())
  const [notice, setNotice] = useState<{ kind: 'warn' | 'error'; text: string; isbn?: string } | null>(null)
  const [memberChoices, setMemberChoices] = useState<MemberOverview[] | null>(null)
  const [bookChoices, setBookChoices] = useState<BookPrice[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<SaleResult | null>(null)
  const payRef = useRef<HTMLDivElement>(null)

  const isMember = member?.member_state === 'active'

  const priceIn = (b: BookPrice, cur: Currency) => unitPrice({
    currency: cur,
    isMember,
    priceSgd: Number(b.price_sgd),
    noMemberDiscount: b.no_member_discount,
    rate: effectiveRate,
    discount: Number(store.member_discount_rate),
    sgdStep: Number(store.sgd_rounding_step),
  })
  const priceOf = (b: BookPrice) => priceIn(b, currency)
  const listPriceOf = (b: BookPrice) => (currency === 'SGD' ? Number(b.price_sgd) : b.price_cny === null ? null : Number(b.price_cny))

  const lines = cart.map((l) => ({ ...l, unit: priceOf(l.book), list: listPriceOf(l.book) }))
  const missingPrice = lines.some((l) => l.unit === null)
  const total = Number(lines.reduce((s, l) => s + (l.unit ?? 0) * l.qty, 0).toFixed(2))
  const listTotal = Number(lines.reduce((s, l) => s + (l.list ?? 0) * l.qty, 0).toFixed(2))
  const saving = Number((listTotal - total).toFixed(2))
  const count = cart.reduce((s, l) => s + l.qty, 0)
  /** 新币应付（人民币按它和当日汇率逐本换算） */
  const sgdTotal = Number(cart.reduce((s, l) => s + (priceIn(l.book, 'SGD') ?? 0) * l.qty, 0).toFixed(2))
  const cnyTotal = effectiveRate === null ? null
    : Number(cart.reduce((s, l) => s + (priceIn(l.book, 'CNY') ?? 0) * l.qty, 0).toFixed(2))

  const addBook = (book: BookPrice) => {
    if (book.status !== 'listed') {
      setNotice({ kind: 'warn', text: `《${book.title}》已下架，不能销售` })
      return
    }
    const inCart = cart.find((l) => l.book.id === book.id)?.qty ?? 0
    if (book.available_qty <= inCart) {
      setNotice({ kind: 'error', text: `《${book.title}》可用库存只有 ${book.available_qty} 本（在店 ${book.stock_qty}，在借 ${book.on_loan_qty}）` })
      return
    }
    setNotice(null)
    setCart((c) => (inCart
      ? c.map((l) => (l.book.id === book.id ? { ...l, qty: l.qty + 1 } : l))
      : [...c, { book, qty: 1 }]))
  }

  const pickMember = (m: MemberOverview) => {
    setMember(m)
    setMemberChoices(null)
    if (m.member_state === 'active') toast.ok(`已识别会员 ${m.name}，按会员价计算`)
    else setNotice({ kind: 'warn', text: `会员 ${m.name} ${m.member_state === 'expired' ? '已过期' : '不是有效会员'}，按原价计算` })
  }

  const onCode = async (code: string) => {
    try {
      const r = await lookupCode(store.id, code, { allowTitle: true })
      if (r.kind === 'book') addBook(r.book)
      else if (r.kind === 'book-missing') setNotice({ kind: 'warn', text: `本店没有 ISBN ${r.isbn} 的书`, isbn: r.isbn })
      else if (r.kind === 'members') r.members.length === 1 ? pickMember(r.members[0]) : setMemberChoices(r.members)
      else if (r.kind === 'books') setBookChoices(r.books)
      else setNotice({ kind: 'warn', text: `没有找到「${code}」对应的书或会员` })
    } catch (e) {
      toast.error(e)
    }
  }

  const setQty = (id: string, qty: number) => {
    setCart((c) => c.flatMap((l) => {
      if (l.book.id !== id) return [l]
      if (qty <= 0) return []
      if (qty > l.book.available_qty) {
        toast.info(`可用库存只有 ${l.book.available_qty} 本`)
        return [l]
      }
      return [{ ...l, qty }]
    }))
  }

  const reset = () => {
    setCart([])
    setMember(null)
    setPayment(emptyPayment())
    setNotice(null)
    setResult(null)
  }

  const submit = async () => {
    const err = cart.length === 0 ? '请先扫描书籍' : missingPrice ? '缺少汇率，无法计算人民币价格' : paymentError(payment, total)
    if (err) { toast.info(err); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('create_sale', {
        p_store: store.id,
        p_currency: currency,
        p_items: cart.map((l) => ({ book_id: l.book.id, qty: l.qty })),
        p_method: payment.method,
        p_amount_received: receivedAmount(payment, total),
        p_member: member?.id ?? null,
        p_reference_no: payment.referenceNo.trim() || null,
        p_proof_paths: payment.proofs.map((p) => p.path),
      })
      if (error) throw error
      const r = data as SaleResult
      if (Math.abs(Number(r.total) - total) > 0.001) {
        toast.info(`服务端计价 ${money(r.total, currency)}，与界面预览不同，以服务端为准`)
      }
      setResult(r)
    } catch (e) {
      toast.error(e)
    } finally {
      setBusy(false)
    }
  }

  const switchCurrency = (c: Currency) => {
    setCurrency(c)
    setPayment((p) => ({ ...p, received: '' }))
  }

  const onPayment = (p: PaymentState) => {
    const auto = p.method && p.method !== payment.method ? METHOD_CURRENCY[p.method] : undefined
    if (auto && auto !== currency) {
      setCurrency(auto)
      setPayment({ ...p, received: '' })
    } else {
      setPayment(p)
    }
  }

  const rateText = useMemo(() => (effectiveRate === null ? '未录入汇率' : `汇率 1 : ${effectiveRate}`), [effectiveRate])

  return (
    <div className="page">
      <PageHeader title="扫码收银" sub={`${rateText} · 会员 ${Math.round(Number(store.member_discount_rate) * 100) / 10} 折`}
        actions={<Segmented label="结算币种" value={currency} onChange={switchCurrency}
          options={[{ value: 'SGD', label: '新币 S$' }, { value: 'CNY', label: '人民币 ¥' }]} />} />

      <div className="split">
        <div className="split-main stack">
          <ScanInput onCode={onCode} autoFocus cameraContinuous placeholder="扫描 ISBN / 会员卡，或输入书名、手机号" />

          {notice && (
            <div className={`banner ${notice.kind}`}>
              <span>{notice.text}</span>
              {notice.isbn && <Link to={`/books/new?isbn=${notice.isbn}`}>去录入这本书</Link>}
            </div>
          )}

          {member && <MemberBar member={member} onClear={() => setMember(null)} />}

          <section className="card" style={{ padding: '6px 16px' }}>
            {lines.length === 0 && (
              <div className="empty">
                <Icon name="scan" size={34} />
                <div>扫描书背的 ISBN 条码加入清单</div>
                <div className="xs">会员结账时先扫会员卡，或输入手机号</div>
              </div>
            )}
            <div className="list">
              {lines.map((l) => (
                <div key={l.book.id} className="list-row">
                  <div className="cover"><Icon name="book" /></div>
                  <div className="grow">
                    <div className="bold">{l.book.title}</div>
                    <div className="xs muted">{l.book.author ?? '—'} · 可用 {l.book.available_qty}</div>
                    <div className="small">
                      {l.unit === null ? <span className="danger-text">无汇率</span> : <span className="money">{money(l.unit, currency)}</span>}
                      {l.list !== null && l.unit !== null && l.unit < l.list && <span className="xs muted strike" style={{ marginLeft: 6 }}>{money(l.list, currency)}</span>}
                      {isMember && l.book.no_member_discount && <span className="badge neutral" style={{ marginLeft: 6 }}>不参与折扣</span>}
                    </div>
                  </div>
                  <div className="stepper">
                    <button type="button" aria-label="减少" onClick={() => setQty(l.book.id, l.qty - 1)}>−</button>
                    <span>{l.qty}</span>
                    <button type="button" aria-label="增加" onClick={() => setQty(l.book.id, l.qty + 1)}>+</button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>

        <div className="split-side stack" ref={payRef}>
          <section className="card stack">
            <div className="totals">
              <div className="spread"><span className="muted">共 {count} 本</span><span>{money(listTotal, currency)}</span></div>
              {saving > 0 && <div className="spread ok-text"><span>会员优惠</span><span>−{money(saving, currency).replace('−', '')}</span></div>}
              <div className="spread" style={{ marginTop: 6 }}>
                <span className="bold">应收</span>
                <span className="money-lg">{missingPrice ? '—' : money(total, currency)}</span>
              </div>
            </div>
            {cart.length > 0 && currency === 'CNY' && effectiveRate !== null && (
              <div className="banner ok">
                <span>新币应付 <b className="money">{money(sgdTotal, 'SGD')}</b>，按今日汇率 <b>{effectiveRate}</b> 收人民币 <b className="money">{money(cnyTotal, 'CNY')}</b></span>
              </div>
            )}
            {cart.length > 0 && currency === 'SGD' && cnyTotal !== null && (
              <div className="xs muted">客人付人民币（微信 / 支付宝）需 {money(cnyTotal, 'CNY')}（今日汇率 {effectiveRate}）</div>
            )}
            {currency === 'CNY' && effectiveRate === null && (
              <div className="banner error">今天还没有录入汇率，暂时不能用人民币结算</div>
            )}
            <PaymentFields storeId={store.id} currency={currency} amountDue={total} value={payment} onChange={onPayment} />
            <button type="button" className="btn lg block hide-mobile" disabled={busy || cart.length === 0} onClick={submit}>
              <Icon name="check" />{busy ? '提交中…' : `确认收款 ${missingPrice ? '' : money(receivedAmount(payment, total), currency)}`}
            </button>
          </section>
        </div>
      </div>

      {/* 手机：固定在底部的合计与提交 */}
      {cart.length > 0 && (
        <div className="bottom-bar mobile-only">
          <div className="spread">
            <div>
              <div className="xs muted">{count} 本 · 应收</div>
              <div className="money-lg" style={{ fontSize: 24 }}>{missingPrice ? '—' : money(total, currency)}</div>
            </div>
            {payment.method
              ? <button type="button" className="btn lg" disabled={busy} onClick={submit}>{busy ? '提交中…' : '确认收款'}</button>
              : <button type="button" className="btn lg" onClick={() => payRef.current?.scrollIntoView({ behavior: 'smooth' })}>去收款</button>}
          </div>
        </div>
      )}
      {cart.length > 0 && <div className="mobile-only" style={{ height: 90 }} />}

      {memberChoices && <MemberChooser members={memberChoices} onPick={pickMember} onClose={() => setMemberChoices(null)} />}
      {bookChoices && <BookChooser books={bookChoices} onPick={(b) => { setBookChoices(null); addBook(b) }} onClose={() => setBookChoices(null)} />}

      {result && (
        <Modal title="收款成功" onClose={reset} dismissible>
          <div className="center stack" style={{ gap: 6 }}>
            <div style={{ color: 'var(--green)' }}><Icon name="check" size={48} /></div>
            <div className="money-lg">{money(result.total, result.currency)}</div>
            <div className="small muted">单号 {result.sale_no}{result.member_price_applied ? ' · 会员价' : ''}</div>
            {Number(result.tip) > 0 && <div className="banner ok" style={{ justifyContent: 'center' }}>实收 {money(result.amount_received, result.currency)}，小费 {money(result.tip, result.currency)}</div>}
          </div>
          <button type="button" className="btn lg block" autoFocus onClick={reset}>下一单</button>
        </Modal>
      )}
    </div>
  )
}
