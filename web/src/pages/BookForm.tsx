import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import { normalizeIsbn } from '../lib/isbn'
import { fetchBookInfo } from '../lib/bookinfo'
import { findBookByIsbn } from '../lib/lookup'
import { roundToStep, sgdFromList, sgdToCny } from '../lib/pricing'
import { formatDateTime, money } from '../lib/format'
import type { BookPrice, Currency, StockMovement } from '../lib/types'
import { PageHeader, Loading, Modal, Segmented, parseAmount, useToast } from '../components/ui'
import { CameraScanner } from '../components/Scanner'
import { Icon } from '../components/Icon'

interface FormState {
  isbn: string
  title: string
  author: string
  publisher: string
  costPrice: string
  costCurrency: Currency
  /** 人民币标价 */
  listCny: string
  /** 手动设定新币价（不跟随标价 × 转化率） */
  sgdManual: boolean
  priceSgd: string
  noMemberDiscount: boolean
  depositCustom: boolean
  deposit: string
  note: string
  listed: boolean
  initialQty: string
}

const blank = (isbn = ''): FormState => ({
  isbn, title: '', author: '', publisher: '', costPrice: '', costCurrency: 'SGD', listCny: '',
  sgdManual: false, priceSgd: '', noMemberDiscount: false, depositCustom: false, deposit: '',
  note: '', listed: true, initialQty: '1',
})

const fromBook = (b: BookPrice): FormState => ({
  isbn: b.isbn13, title: b.title, author: b.author ?? '', publisher: b.publisher ?? '',
  costPrice: b.cost_price === null ? '' : String(b.cost_price), costCurrency: b.cost_currency,
  listCny: b.list_price_cny === null ? '' : String(b.list_price_cny),
  // 以前录入、没有人民币标价的书，保留原来的新币价
  sgdManual: b.price_sgd_manual || b.list_price_cny === null,
  priceSgd: String(b.price_sgd),
  noMemberDiscount: b.no_member_discount, depositCustom: b.deposit_override !== null,
  deposit: b.deposit_override === null ? '' : String(b.deposit_override),
  note: b.note ?? '', listed: b.status === 'listed', initialQty: '0',
})

const MOVE_LABEL: Record<StockMovement['type'], string> = {
  receive: '入库', sale: '销售', void_return: '作废退回', adjust: '盘点调整', lend: '借出', return: '归还', lost: '丢失',
}

/** 新增 → 保存后跳到编辑页时，用 key 让页面状态重新初始化 */
export function BookFormPage() {
  const { id } = useParams()
  return <BookForm key={id ?? 'new'} id={id} />
}

function BookForm({ id }: { id?: string }) {
  const [params] = useSearchParams()
  const store = useStore()
  const { effectiveRate, staff } = useSession()
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const isNew = !id
  /** 保存后回到进来之前的页面（书籍列表、收银、借书等）；直接打开链接时回书籍列表 */
  const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate('/books', { replace: true }))
  const canEditPrice = isNew || staff?.role !== 'staff'

  const [book, setBook] = useState<BookPrice | null>(null)
  const [form, setForm] = useState<FormState>(() => blank(normalizeIsbn(params.get('isbn') ?? '') ?? ''))
  const [loading, setLoading] = useState(!isNew)
  const [busy, setBusy] = useState(false)
  const [camera, setCamera] = useState(false)
  const [lookingUp, setLookingUp] = useState(false)
  /** 上次自动填写时各数据源的查询情况 */
  const [lookupTrace, setLookupTrace] = useState<string[] | null>(null)
  const [existing, setExisting] = useState<BookPrice | null>(null)
  const [moves, setMoves] = useState<StockMovement[]>([])
  const [stockDialog, setStockDialog] = useState<'receive' | 'adjust' | null>(null)

  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }))

  const load = useCallback(async () => {
    if (!id) return
    const [b, m] = await Promise.all([
      supabase.from('book_prices').select('*').eq('id', id).maybeSingle(),
      supabase.from('stock_movements').select('*').eq('book_id', id).order('created_at', { ascending: false }).limit(30),
    ])
    if (b.data) {
      setBook(b.data as BookPrice)
      setForm(fromBook(b.data as BookPrice))
    }
    setMoves((m.data ?? []) as StockMovement[])
    setLoading(false)
  }, [id])
  useEffect(() => { load() }, [load])

  // 新书：ISBN 输完整后检查是否已存在，并尝试自动填写书目
  const isbn13 = normalizeIsbn(form.isbn)
  useEffect(() => {
    if (!isNew || !isbn13) { setExisting(null); return }
    let alive = true
    findBookByIsbn(store.id, isbn13).then((b) => { if (alive) setExisting(b) }).catch(() => {})
    return () => { alive = false }
  }, [isNew, isbn13, store.id])

  const autofill = async () => {
    if (!isbn13) { toast.info('请先输入正确的 ISBN'); return }
    setLookingUp(true)
    setLookupTrace(null)
    const { info, source, trace } = await fetchBookInfo(isbn13)
    setLookingUp(false)
    setLookupTrace(trace)
    if (!info) { toast.info('没有查到这本书的资料，请手动填写'); return }
    setForm((f) => ({ ...f, title: f.title || info.title, author: f.author || (info.author ?? ''), publisher: f.publisher || (info.publisher ?? '') }))
    toast.ok(`已从${source}自动填写书名、作者、出版社，请核对`)
  }

  useEffect(() => {
    if (isNew && isbn13 && !form.title && !existing) autofill()
    // 只在 ISBN 变化时自动查一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isbn13])

  // 价格预览
  const factor = Number(store.sgd_per_cny)
  const step = Number(store.sgd_rounding_step)
  const listCny = parseAmount(form.listCny)
  const autoSgd = listCny === null ? null : sgdFromList(listCny, factor, step)
  const sgd = form.sgdManual ? parseAmount(form.priceSgd) : autoSgd
  const cny = sgd === null ? null : sgdToCny(sgd, effectiveRate)
  const discount = Number(store.member_discount_rate)
  const memberSgd = sgd === null ? null : form.noMemberDiscount ? sgd : roundToStep(sgd * discount, step)
  const memberCny = memberSgd === null ? null : sgdToCny(memberSgd, effectiveRate)
  const deposit = form.depositCustom ? parseAmount(form.deposit) ?? 0 : Number(store.default_deposit)

  const save = async () => {
    if (!isbn13) { toast.info('ISBN 不正确，请检查'); return }
    if (!form.title.trim()) { toast.info('请填写书名'); return }
    if (sgd === null) { toast.info(form.sgdManual ? '请填写新币售价' : '请填写人民币标价'); return }
    const row = {
      isbn13,
      title: form.title.trim(),
      author: form.author.trim() || null,
      publisher: form.publisher.trim() || null,
      note: form.note.trim() || null,
      status: form.listed ? 'listed' : 'unlisted',
      ...(canEditPrice ? {
        cost_price: parseAmount(form.costPrice),
        cost_currency: form.costCurrency,
        list_price_cny: listCny,
        price_sgd: sgd,
        price_sgd_manual: form.sgdManual,
        no_member_discount: form.noMemberDiscount,
        deposit_override: form.depositCustom ? (parseAmount(form.deposit) ?? 0) : null,
      } : {}),
    }
    setBusy(true)
    try {
      if (isNew) {
        const { data, error } = await supabase.from('books').insert({ ...row, store_id: store.id }).select('id').single()
        if (error) throw error
        const qty = Math.floor(Number(form.initialQty) || 0)
        if (qty > 0) {
          const { error: e2 } = await supabase.rpc('receive_stock', { p_book: data.id, p_qty: qty, p_cost_price: parseAmount(form.costPrice), p_note: '新书入库' })
          if (e2) throw e2
        }
        toast.ok(`已保存《${row.title}》${qty > 0 ? `，入库 ${qty} 本` : ''}`)
        goBack()
      } else {
        const { error } = await supabase.from('books').update(row).eq('id', id!)
        if (error) throw error
        toast.ok(`已保存《${row.title}》`)
        goBack()
      }
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  if (loading) return <div className="page"><Loading /></div>
  if (!isNew && !book) return <div className="page"><PageHeader title="书籍不存在" back="/books" /></div>

  return (
    <div className="page">
      <PageHeader title={isNew ? '新增书籍' : book!.title} back="/books"
        sub={!isNew ? `ISBN ${book!.isbn13}` : '扫描书背条码可自动填写 ISBN 和书目'} />

      <div className="split">
        <div className="split-main stack">
          <section className="card stack">
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <label className="field" style={{ flex: 1 }}>ISBN *
                <input className="input" inputMode="numeric" value={form.isbn} placeholder="978…"
                  onChange={(e) => set({ isbn: e.target.value })} />
              </label>
              <button type="button" className="btn dark icon-btn" style={{ height: 46, width: 46 }} aria-label="扫码" onClick={() => setCamera((c) => !c)}>
                <Icon name={camera ? 'close' : 'scan'} />
              </button>
              {isNew && <button type="button" className="btn outline" style={{ height: 46 }} disabled={lookingUp} onClick={autofill}>{lookingUp ? '查询中…' : '自动填写'}</button>}
            </div>
            {camera && <CameraScanner hint="扫描书背 ISBN" onCode={(c) => { setCamera(false); set({ isbn: c }) }} />}
            {form.isbn && !isbn13 && <div className="small danger-text">ISBN 格式或校验位不正确</div>}
            {isNew && lookupTrace && <div className="xs muted">书目查询：{lookupTrace.join(' · ')}</div>}
            {existing && (
              <div className="banner warn">
                <span>本店已有《{existing.title}》（库存 {existing.stock_qty}）</span>
                <a href={`/books/${existing.id}`} onClick={(e) => { e.preventDefault(); navigate(`/books/${existing.id}`, { replace: true }) }}>去入库</a>
              </div>
            )}
            <label className="field">书名 *<input className="input" value={form.title} onChange={(e) => set({ title: e.target.value })} /></label>
            <div className="grid2">
              <label className="field">作者<input className="input" value={form.author} onChange={(e) => set({ author: e.target.value })} /></label>
              <label className="field">出版社<input className="input" value={form.publisher} onChange={(e) => set({ publisher: e.target.value })} /></label>
            </div>
          </section>

          <section className="card stack">
            <div className="spread">
              <div className="card-title" style={{ margin: 0 }}>价格</div>
              {!canEditPrice && <span className="badge neutral">店员不能修改价格</span>}
            </div>
            <div className="grid2">
              <label className="field">进货价
                <input className="input" inputMode="decimal" value={form.costPrice} disabled={!canEditPrice} onChange={(e) => set({ costPrice: e.target.value })} />
              </label>
              <div className="field">进货币种
                <Segmented value={form.costCurrency} full onChange={(v) => canEditPrice && set({ costCurrency: v })}
                  options={[{ value: 'SGD', label: '新币' }, { value: 'CNY', label: '人民币' }]} />
              </div>
            </div>
            <div className="grid2">
              <label className="field">人民币标价 ¥{form.sgdManual ? '' : ' *'}
                <input className="input strong" inputMode="decimal" value={form.listCny} disabled={!canEditPrice} placeholder="如 20" onChange={(e) => set({ listCny: e.target.value })} />
              </label>
              <label className="field">
                <span>新币售价 S$ <span className="hint">{form.sgdManual ? '手动设定' : `= 标价 × 内部转化率 ${factor}`}</span></span>
                {form.sgdManual
                  ? <input className="input strong" inputMode="decimal" value={form.priceSgd} disabled={!canEditPrice} onChange={(e) => set({ priceSgd: e.target.value })} />
                  : <input className="input strong" readOnly value={autoSgd === null ? '—' : autoSgd.toFixed(2)} />}
              </label>
            </div>
            <label className="check"><input type="checkbox" checked={form.sgdManual} disabled={!canEditPrice}
              onChange={(e) => set({ sgdManual: e.target.checked, priceSgd: e.target.checked && sgd !== null ? sgd.toFixed(2) : form.priceSgd })} />手动设定新币价（不跟随人民币标价和转化率）</label>
            <div className="small muted">
              客人付人民币时按当日汇率收：{sgd === null ? '—' : effectiveRate
                ? <b className="money" style={{ color: 'var(--ink)' }}>{money(sgd, 'SGD')} × {effectiveRate} = {money(cny, 'CNY')}</b>
                : '尚未录入今日汇率'}
            </div>
            <label className="check"><input type="checkbox" checked={form.noMemberDiscount} disabled={!canEditPrice}
              onChange={(e) => set({ noMemberDiscount: e.target.checked })} />不参与会员折扣（特价书、寄售书等）</label>
            <div className="banner ok">
              <span>会员价（{Math.round(discount * 100) / 10} 折）：<b>{money(memberSgd, 'SGD')}</b> · 今日人民币 <b>{money(memberCny, 'CNY')}</b></span>
            </div>
          </section>

          <section className="card stack">
            <div className="card-title" style={{ margin: 0 }}>借阅与其他</div>
            <label className="check"><input type="checkbox" checked={form.depositCustom} disabled={!canEditPrice}
              onChange={(e) => set({ depositCustom: e.target.checked })} />单独设定这本书的押金（默认 {money(store.default_deposit, store.deposit_currency)}）</label>
            {form.depositCustom && (
              <label className="field">押金（{store.deposit_currency === 'SGD' ? 'S$' : '¥'}，可填 0）
                <input className="input" inputMode="decimal" value={form.deposit} disabled={!canEditPrice} onChange={(e) => set({ deposit: e.target.value })} />
              </label>
            )}
            <div className="small muted">借出这本书时收押金 <b>{money(deposit, store.deposit_currency)}</b></div>
            <label className="field">备注<textarea className="textarea" value={form.note} onChange={(e) => set({ note: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={form.listed} onChange={(e) => set({ listed: e.target.checked })} />在售（取消后不能销售和借出）</label>
          </section>
        </div>

        <div className="split-side stack">
          {isNew ? (
            <section className="card stack">
              <label className="field">首次入库数量
                <input className="input strong" inputMode="numeric" value={form.initialQty} onChange={(e) => set({ initialQty: e.target.value.replace(/\D/g, '') })} />
              </label>
              <button type="button" className="btn lg block" disabled={busy} onClick={save}><Icon name="check" />{busy ? '保存中…' : '保存并入库'}</button>
            </section>
          ) : (
            <>
              <section className="card stack">
                <div className="grid3 center">
                  <div className="stat">库存<b>{book!.stock_qty}</b></div>
                  <div className="stat">在借<b>{book!.on_loan_qty}</b></div>
                  <div className="stat">可用<b className={book!.available_qty <= 1 ? 'danger-text' : ''}>{book!.available_qty}</b></div>
                </div>
                <div className="grid2">
                  <button type="button" className="btn" onClick={() => setStockDialog('receive')}><Icon name="plus" />入库</button>
                  <button type="button" className="btn outline" onClick={() => setStockDialog('adjust')}>盘点调整</button>
                </div>
                <button type="button" className="btn lg block dark" disabled={busy} onClick={save}>{busy ? '保存中…' : '保存修改'}</button>
              </section>
              <section className="card">
                <div className="card-title">库存变动</div>
                <div className="list">
                  {moves.map((m) => (
                    <div key={m.id} className="list-row small">
                      <span className="grow">{MOVE_LABEL[m.type]}{m.reason ? <span className="xs muted"> · {m.reason}</span> : null}<div className="xs muted">{formatDateTime(m.created_at, store.timezone)}</div></span>
                      <span className="right nowrap">
                        {m.stock_change !== 0 && <span className={m.stock_change > 0 ? 'ok-text' : 'danger-text'}>库存 {m.stock_change > 0 ? '+' : ''}{m.stock_change}</span>}
                        {m.loan_change !== 0 && <div className="xs muted">在借 {m.loan_change > 0 ? '+' : ''}{m.loan_change}</div>}
                      </span>
                    </div>
                  ))}
                  {moves.length === 0 && <div className="small muted">还没有变动记录</div>}
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      {stockDialog && book && (
        <StockDialog book={book} mode={stockDialog} onClose={() => setStockDialog(null)} onDone={() => { setStockDialog(null); load() }} />
      )}
    </div>
  )
}

function StockDialog({ book, mode, onClose, onDone }: { book: BookPrice; mode: 'receive' | 'adjust'; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [qty, setQty] = useState(mode === 'receive' ? '1' : '')
  const [cost, setCost] = useState(book.cost_price === null ? '' : String(book.cost_price))
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    const n = Math.trunc(Number(qty))
    setBusy(true)
    try {
      const { error } = mode === 'receive'
        ? await supabase.rpc('receive_stock', { p_book: book.id, p_qty: n, p_cost_price: parseAmount(cost), p_note: reason.trim() || null })
        : await supabase.rpc('adjust_stock', { p_book: book.id, p_change: n, p_reason: reason.trim() })
      if (error) throw error
      toast.ok(mode === 'receive' ? `已入库 ${n} 本` : `库存已调整 ${n > 0 ? '+' : ''}${n}`)
      onDone()
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  return (
    <Modal title={mode === 'receive' ? '入库' : '盘点调整'} onClose={onClose}>
      <div className="small muted">《{book.title}》当前库存 {book.stock_qty}，在借 {book.on_loan_qty}</div>
      {mode === 'receive' ? (
        <div className="grid2">
          <label className="field">入库数量<input className="input strong" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></label>
          <label className="field">本批进货价（选填）<input className="input" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
        </div>
      ) : (
        <label className="field">增减数量（减少填负数，如 -1）
          <input className="input strong" inputMode="text" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d-]/g, ''))} />
        </label>
      )}
      <label className="field">{mode === 'receive' ? '备注（选填）' : '原因 *'}
        <input className="input" value={reason} placeholder={mode === 'adjust' ? '如：盘点少 1 本 / 破损报废' : ''} onChange={(e) => setReason(e.target.value)} />
      </label>
      <button type="button" className="btn lg block" disabled={busy || !Number(qty) || (mode === 'adjust' && !reason.trim())} onClick={submit}>
        {busy ? '提交中…' : '确认'}
      </button>
    </Modal>
  )
}
