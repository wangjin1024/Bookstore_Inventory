import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useStore } from '../lib/session'
import { safeTerm } from '../lib/lookup'
import { normalizeIsbn } from '../lib/isbn'
import { money } from '../lib/format'
import type { BookPrice } from '../lib/types'
import { PageHeader, Loading, Segmented } from '../components/ui'
import { Icon } from '../components/Icon'
import { CameraScanner } from '../components/Scanner'
import { downloadCsv } from '../lib/csv'

type Filter = 'all' | 'low' | 'out' | 'on_loan' | 'unlisted'
const PAGE = 50

export function BooksPage() {
  const store = useStore()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const filter = (params.get('filter') as Filter) || 'all'
  const [q, setQState] = useState(params.get('q') ?? '')
  /** 搜索词同时记在网址里，从书籍详情返回时还在 */
  const setQ = (v: string) => {
    setQState(v)
    const next = new URLSearchParams(params)
    if (v.trim()) next.set('q', v); else next.delete('q')
    setParams(next, { replace: true })
  }
  const [rows, setRows] = useState<BookPrice[] | null>(null)
  const [total, setTotal] = useState(0)
  const [limit, setLimit] = useState(PAGE)
  const [camera, setCamera] = useState(false)

  const setFilter = (f: Filter) => {
    const next = new URLSearchParams(params)
    if (f === 'all') next.delete('filter'); else next.set('filter', f)
    setParams(next, { replace: true })
    setLimit(PAGE)
  }

  const query = () => {
    let s = supabase.from('book_prices').select('*', { count: 'exact' }).eq('store_id', store.id)
    const t = safeTerm(q)
    if (t) {
      const isbn = normalizeIsbn(t)
      s = isbn ? s.eq('isbn13', isbn) : s.or(`title.ilike.*${t}*,author.ilike.*${t}*,publisher.ilike.*${t}*,isbn13.ilike.*${t}*`)
    }
    if (filter === 'low') s = s.eq('status', 'listed').lte('available_qty', 1)
    if (filter === 'out') s = s.eq('status', 'listed').eq('available_qty', 0)
    if (filter === 'on_loan') s = s.gt('on_loan_qty', 0)
    if (filter === 'unlisted') s = s.eq('status', 'unlisted')
    else if (filter === 'all') s = s.eq('status', 'listed')
    return s.order('title')
  }

  useEffect(() => {
    let alive = true
    const t = setTimeout(async () => {
      const { data, count } = await query().limit(limit)
      if (!alive) return
      setRows((data ?? []) as BookPrice[])
      setTotal(count ?? 0)
    }, 250)
    return () => { alive = false; clearTimeout(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.id, q, filter, limit])

  const exportCsv = async () => {
    const { data } = await query().limit(5000)
    const list = (data ?? []) as BookPrice[]
    downloadCsv(`书籍库存-${new Date().toISOString().slice(0, 10)}.csv`,
      ['ISBN', '书名', '作者', '出版社', '进货价', '进货币种', '人民币标价', '新币售价', '今日人民币价', '会员价(新币)', '会员价(人民币)', '不参与折扣', '押金', '库存', '在借', '可用', '状态'],
      list.map((b) => [b.isbn13, b.title, b.author, b.publisher, b.cost_price, b.cost_currency, b.list_price_cny, b.price_sgd, b.price_cny,
        b.member_price_sgd, b.member_price_cny, b.no_member_discount ? '是' : '', b.deposit_amount, b.stock_qty, b.on_loan_qty,
        b.available_qty, b.status === 'listed' ? '在售' : '下架']))
  }

  return (
    <div className="page">
      <PageHeader title="书籍与库存" sub={`共 ${total} 种`}
        actions={<>
          <button type="button" className="btn outline hide-mobile" onClick={exportCsv}><Icon name="download" />导出</button>
          <Link to="/books/new" className="btn"><Icon name="plus" />新增书籍</Link>
        </>} />

      <div className="row wrap">
        <div className="search">
          <Icon name="search" size={18} />
          <input className="input" value={q} onChange={(e) => { setQ(e.target.value); setLimit(PAGE) }} placeholder="书名 / 作者 / 出版社 / ISBN" aria-label="搜索书籍" />
        </div>
        <button type="button" className="btn dark icon-btn" aria-label="扫码查书" style={{ height: 46, width: 46 }} onClick={() => setCamera((c) => !c)}>
          <Icon name={camera ? 'close' : 'scan'} />
        </button>
      </div>
      {camera && <CameraScanner onCode={(c) => { setCamera(false); setQ(c) }} hint="扫描书背 ISBN" />}

      <div style={{ overflowX: 'auto' }}>
        <Segmented value={filter} onChange={setFilter} label="筛选"
          options={[{ value: 'all', label: '在售' }, { value: 'low', label: '低库存' }, { value: 'out', label: '无可用' }, { value: 'on_loan', label: '有借出' }, { value: 'unlisted', label: '已下架' }]} />
      </div>

      {!rows ? <Loading /> : (
        <div className="table-wrap">
          <table className="table responsive">
            <thead>
              <tr><th>书名</th><th>ISBN</th><th className="right">人民币标价</th><th className="right">新币售价</th><th className="right">今日人民币</th><th className="right">会员价</th><th className="right">库存</th><th className="right">在借</th><th className="right">可用</th></tr>
            </thead>
            <tbody>
              {rows.map((b) => (
                <tr key={b.id} className="clickable" onClick={() => navigate(`/books/${b.id}`)}>
                  <td>
                    <Link to={`/books/${b.id}`} className="list-link bold" onClick={(e) => e.stopPropagation()}>{b.title}</Link>
                    <div className="xs muted">{b.author ?? '—'}{b.publisher ? ` · ${b.publisher}` : ''}</div>
                    <div className="xs mobile-only">
                      {b.list_price_cny !== null && <>标价 {money(b.list_price_cny, 'CNY')} · </>}{money(b.price_sgd, 'SGD')} · 可用 <b className={b.available_qty <= 1 ? 'danger-text' : ''}>{b.available_qty}</b> / 库存 {b.stock_qty}
                    </div>
                  </td>
                  <td className="hide-mobile small">{b.isbn13}</td>
                  <td className="hide-mobile right">{money(b.list_price_cny, 'CNY')}</td>
                  <td className="hide-mobile right">{money(b.price_sgd, 'SGD')}{(b.price_sgd_manual || b.list_price_cny === null) && <div className="xs muted">手动</div>}</td>
                  <td className="hide-mobile right muted">{money(b.price_cny, 'CNY')}</td>
                  <td className="hide-mobile right">{b.no_member_discount ? <span className="badge neutral">不打折</span> : money(b.member_price_sgd, 'SGD')}</td>
                  <td className="hide-mobile right">{b.stock_qty}</td>
                  <td className="hide-mobile right">{b.on_loan_qty || ''}</td>
                  <td className="hide-mobile right"><b className={b.available_qty <= 1 ? 'danger-text' : ''}>{b.available_qty}</b></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={9} className="empty">没有符合条件的书 {q && <Link to={`/books/new${normalizeIsbn(q) ? `?isbn=${normalizeIsbn(q)}` : ''}`}>新增一本</Link>}</td></tr>}
            </tbody>
          </table>
        </div>
      )}
      {rows && rows.length < total && (
        <button type="button" className="btn outline" onClick={() => setLimit((l) => l + PAGE)}>加载更多（还有 {total - rows.length} 种）</button>
      )}
    </div>
  )
}
