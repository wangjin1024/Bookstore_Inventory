import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import JsBarcode from 'jsbarcode'
import QRCode from 'qrcode'
import { supabase } from '../lib/supabase'
import { useStore } from '../lib/session'
import { MEMBER_STATE_LABEL, memberStateBadge } from '../lib/lookup'
import { PAYMENT_TYPE_LABEL, METHOD_LABEL, formatDate, formatDateTime, money } from '../lib/format'
import type { LoanOverview, MemberOverview, Payment } from '../lib/types'
import { PageHeader, Loading, Modal, useToast } from '../components/ui'
import { MembershipDialog } from '../components/MembershipDialog'
import { Icon } from '../components/Icon'

export function MemberDetailPage() {
  const { id } = useParams()
  const store = useStore()
  const toast = useToast()
  const [m, setM] = useState<MemberOverview | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [loans, setLoans] = useState<LoanOverview[]>([])
  const [payments, setPayments] = useState<Payment[]>([])
  const [renew, setRenew] = useState(false)

  const load = useCallback(async () => {
    const [a, b, c] = await Promise.all([
      supabase.from('member_overview').select('*').eq('id', id!).maybeSingle(),
      supabase.from('loan_overview').select('*').eq('member_id', id!).order('borrowed_at', { ascending: false }).limit(50),
      supabase.from('payments').select('*').eq('member_id', id!).order('created_at', { ascending: false }).limit(50),
    ])
    setM(a.data as MemberOverview | null)
    setLoans((b.data ?? []) as LoanOverview[])
    setPayments((c.data ?? []) as Payment[])
    setLoaded(true)
  }, [id])
  useEffect(() => { load() }, [load])

  if (!loaded) return <div className="page"><Loading /></div>
  if (!m) return <div className="page"><PageHeader title="会员不存在" back="/members" /></div>

  const current = loans.filter((l) => l.status === 'borrowed')
  const history = loans.filter((l) => l.status !== 'borrowed')

  return (
    <div className="page">
      <PageHeader title={m.name} back="/members" sub={`${m.phone}${m.email ? ` · ${m.email}` : ''}`}
        actions={<>
          <Link to={`/members/${m.id}/edit`} className="btn outline"><Icon name="edit" />编辑</Link>
          {m.member_state !== 'disabled' && <button type="button" className="btn" onClick={() => setRenew(true)}>{m.expires_at ? '续期' : '开卡'}</button>}
        </>} />

      <div className="split">
        <div className="split-side stack">
          <MemberCard member={m} storeName={store.name} />
        </div>

        <div className="split-main stack">
          <section className="grid-auto">
            <div className="stat">状态<b><span className={`badge ${memberStateBadge(m.member_state)}`} style={{ fontSize: 14 }}>{MEMBER_STATE_LABEL[m.member_state]}</span></b></div>
            <div className="stat">在借 / 上限<b>{m.active_loans} / {m.loan_limit}</b></div>
            <div className="stat">逾期<b className={m.overdue_loans ? 'danger-text' : ''}>{m.overdue_loans}</b></div>
            <div className="stat">未退押金<b>{money(m.deposit_held, store.deposit_currency)}</b></div>
          </section>
          {m.member_state === 'expired' && <div className="banner error">会员已于 {m.expires_at} 过期：不能借书，买书按原价</div>}
          {m.member_state === 'no_membership' && <div className="banner warn">尚未开卡缴费：点右上角「开卡」</div>}

          <section className="card">
            <div className="card-title">在借（{current.length}）</div>
            <div className="list">
              {current.map((l) => (
                <div key={l.id} className="list-row small">
                  <span className="grow"><b>《{l.title}》</b><div className="xs muted">借于 {formatDate(l.borrowed_at)} · 应还 {formatDate(l.due_date)} · 押金 {money(l.deposit_amount, l.deposit_currency)}</div></span>
                  {l.is_overdue ? <span className="badge warn">逾期 {l.overdue_days} 天</span> : <span className="badge ok">在借</span>}
                </div>
              ))}
              {current.length === 0 && <div className="small muted">没有在借的书</div>}
            </div>
            {current.length > 0 && <Link to="/loans?tab=return" className="small bold">去还书</Link>}
          </section>

          <section className="card">
            <div className="card-title">收付记录</div>
            <div className="list">
              {payments.map((p) => (
                <div key={p.id} className="list-row small">
                  <span className="grow">
                    {PAYMENT_TYPE_LABEL[p.type]} <span className="xs muted">{p.payment_no}</span>
                    {p.voided && <span className="badge bad" style={{ marginLeft: 6 }}>已作废</span>}
                    <div className="xs muted">{formatDateTime(p.created_at, store.timezone)}{p.method ? ` · ${METHOD_LABEL[p.method]}` : ''}</div>
                  </span>
                  <span className={`money nowrap${p.voided ? ' strike muted' : ''}`}>{p.direction === 'out' ? '−' : ''}{money(p.amount_due, p.currency)}</span>
                </div>
              ))}
              {payments.length === 0 && <div className="small muted">暂无记录</div>}
            </div>
          </section>

          {history.length > 0 && (
            <section className="card">
              <div className="card-title">借阅历史</div>
              <div className="list">
                {history.map((l) => (
                  <div key={l.id} className="list-row small">
                    <span className="grow">《{l.title}》<div className="xs muted">{formatDate(l.borrowed_at)} → {formatDate(l.returned_at)}{Number(l.deposit_deducted) > 0 ? ` · 扣押金 ${money(l.deposit_deducted, l.deposit_currency)}（${l.deduct_reason ?? ''}）` : ''}</div></span>
                    {l.status === 'lost' ? <span className="badge bad">丢失</span> : <span className="badge neutral">已还</span>}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {renew && (
        <MembershipDialog member={m} onClose={() => setRenew(false)}
          onDone={(r) => { setRenew(false); toast.ok(`已收会费 ${money(r.fee, r.currency)}，有效期至 ${r.end_date}`); load() }} />
      )}
    </div>
  )
}

/** 画出会员卡图片（PNG） */
async function renderCardPng(member: MemberOverview, storeName: string): Promise<Blob> {
  // 等网页字体加载完，避免图片里的中文用了替代字体
  await document.fonts?.ready
  const W = 900, H = 560
  const c = document.createElement('canvas')
  c.width = W; c.height = H
  const g = c.getContext('2d')!
  g.fillStyle = '#2e5a47'
  g.beginPath(); g.roundRect(0, 0, W, H, 36); g.fill()
  g.fillStyle = '#fffcf6'
  g.font = '700 34px "Noto Serif SC", serif'
  g.fillText(storeName, 48, 78)
  g.font = '400 24px "Noto Sans SC", sans-serif'
  g.fillText('会员卡', 48, 118)
  g.font = '700 64px "Noto Serif SC", serif'
  g.fillText(member.card_no, 48, 220)
  g.font = '400 28px "Noto Sans SC", sans-serif'
  g.fillText(`${member.name}  ·  有效期至 ${member.expires_at ?? '未开通'}`, 48, 272)
  // 条码
  const bc = document.createElement('canvas')
  JsBarcode(bc, member.card_no, { format: 'CODE128', displayValue: false, margin: 10, height: 110, width: 3, background: '#fffcf6' })
  g.fillStyle = '#fffcf6'
  g.beginPath(); g.roundRect(40, 318, 590, 190, 16); g.fill()
  g.drawImage(bc, 50, 328, 570, 170)
  // 二维码
  const qc = document.createElement('canvas')
  await QRCode.toCanvas(qc, member.card_no, { margin: 1, width: 190 })
  g.beginPath(); g.roundRect(660, 318, 200, 190, 16); g.fill()
  g.drawImage(qc, 665, 318, 190, 190)
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
  if (!blob) throw new Error('生成图片失败')
  return blob
}

/** 电子会员卡：卡号、有效期、条码、二维码；可分享（存到手机、发微信等）或打印 */
function MemberCard({ member, storeName }: { member: MemberOverview; storeName: string }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const toast = useToast()
  const [qr, setQr] = useState('')
  /** 预先生成好图片：分享必须在点击时立即调用，不能先等图片生成（Safari 会拒绝） */
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const fileName = `会员卡-${member.card_no}.png`

  useEffect(() => {
    if (svgRef.current) {
      JsBarcode(svgRef.current, member.card_no, { format: 'CODE128', displayValue: false, margin: 0, height: 60, width: 2 })
    }
    QRCode.toDataURL(member.card_no, { margin: 0, width: 200 }).then(setQr)
  }, [member.card_no])

  useEffect(() => {
    let alive = true
    setFile(null)
    renderCardPng(member, storeName)
      .then((blob) => { if (alive) setFile(new File([blob], fileName, { type: 'image/png' })) })
      .catch((e) => { if (alive) toast.error(e) })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [member.card_no, member.name, member.expires_at, storeName])

  /** 用 data: 地址显示图片：微信内置浏览器长按 blob: 图片无法保存 */
  const showPreview = (f: File) => {
    const reader = new FileReader()
    reader.onload = () => setPreview(String(reader.result))
    reader.readAsDataURL(f)
  }

  const canShareFile = (f: File) => typeof navigator.canShare === 'function' && navigator.canShare({ files: [f] })

  /** 手机上打开系统分享（可存到相册、发微信等）；不支持时显示图片，长按保存或下载 */
  const share = async () => {
    if (!file) return
    if (canShareFile(file)) {
      try {
        await navigator.share({ files: [file], title: `${storeName}会员卡`, text: `${member.name}的会员卡 ${member.card_no}` })
        return
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return // 用户取消
        // 其他错误：改为显示图片
      }
    }
    showPreview(file)
  }

  const download = () => {
    if (!preview) return
    const a = document.createElement('a')
    a.href = preview
    a.download = fileName
    a.click()
  }

  return (
    <div className="stack">
      <div className="member-card print-area">
        <div className="spread">
          <div><div className="serif bold" style={{ fontSize: 17 }}>{storeName}</div><div className="xs" style={{ opacity: .8 }}>会员卡</div></div>
          <span className="badge" style={{ background: 'rgba(255,252,246,.18)', color: 'var(--paper)' }}>{MEMBER_STATE_LABEL[member.member_state]}</span>
        </div>
        <div className="card-no">{member.card_no}</div>
        <div className="small">{member.name} · 有效期至 <b>{member.expires_at ?? '未开通'}</b></div>
        <div className="row" style={{ alignItems: 'stretch' }}>
          <div className="barcode" style={{ flex: 1 }}><svg ref={svgRef} role="img" aria-label={`条码 ${member.card_no}`} /></div>
          {qr && <img className="qr" src={qr} alt={`二维码 ${member.card_no}`} />}
        </div>
      </div>
      <div className="grid2 no-print">
        <button type="button" className="btn outline" disabled={!file} onClick={share}><Icon name="share" />{file ? '分享' : '生成中…'}</button>
        <button type="button" className="btn outline" onClick={() => window.print()}><Icon name="print" />打印</button>
      </div>
      <div className="xs muted no-print">点「分享」可以存到手机相册，或直接发微信给会员；借书时出示即可扫码。</div>
      {preview && (
        <Modal title="会员卡图片" onClose={() => setPreview(null)}>
          <img src={preview} alt={`会员卡 ${member.card_no}`} style={{ width: '100%', borderRadius: 12 }} />
          <div className="small muted center">手机上长按图片，可以保存到相册或发送给朋友</div>
          <button type="button" className="btn outline block" onClick={download}><Icon name="download" />下载图片</button>
        </Modal>
      )}
    </div>
  )
}
