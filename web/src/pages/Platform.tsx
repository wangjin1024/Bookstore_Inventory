import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/session'
import { errorMessage } from '../lib/errors'
import { formatAgo, formatDateTime, formatDateTimeFull } from '../lib/format'
import type { StoreApplication, StoreApproval } from '../lib/types'
import { PageHeader, Loading, Modal, Segmented, useToast } from '../components/ui'
import { Icon } from '../components/Icon'

const STATUS_LABEL: Record<StoreApproval, string> = { pending: '待审核', approved: '已通过', rejected: '已驳回' }
const STATUS_BADGE: Record<StoreApproval, string> = { pending: 'warn', approved: 'ok', rejected: 'bad' }

/**
 * 平台管理员：审核开店申请，停用 / 启用已通过的书店。
 * 数据来自 bookstore.list_store_applications()，只有申请资料、启用状态和最近使用时间，没有任何书店经营数据；
 * 平台管理员不能进入书店、不能为书店建账号或重置密码。
 */
export function PlatformPage() {
  const { signOut } = useSession()
  const toast = useToast()
  const [tab, setTab] = useState<StoreApproval>('pending')
  const [list, setList] = useState<StoreApplication[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [rejecting, setRejecting] = useState<StoreApplication | null>(null)
  const [disabling, setDisabling] = useState<StoreApplication | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('list_store_applications')
    if (error) { setError(errorMessage(error)); setList([]); return }
    setError(null)
    setList((data ?? []) as StoreApplication[])
  }, [])
  useEffect(() => { load() }, [load])

  const approve = async (a: StoreApplication) => {
    if (!confirm(`通过「${a.store_name}」的开店申请？通过后申请人即可作为店长使用这家书店。`)) return
    setBusyId(a.store_id)
    const { error } = await supabase.rpc('review_store_application', { p_store: a.store_id, p_approve: true })
    setBusyId(null)
    if (error) { toast.error(error); return }
    toast.ok('已通过')
    load()
  }

  const enable = async (a: StoreApplication) => {
    if (!confirm(`重新启用「${a.store_name}」？启用后该店人员可以继续使用。`)) return
    setBusyId(a.store_id)
    const { error } = await supabase.rpc('set_store_status', { p_store: a.store_id, p_active: true })
    setBusyId(null)
    if (error) { toast.error(error); return }
    toast.ok('已启用')
    load()
  }

  const count = (s: StoreApproval) => (list ?? []).filter((a) => a.approval_status === s).length
  const shown = (list ?? []).filter((a) => a.approval_status === tab)

  return (
    <div className="page">
      <PageHeader title="开店审核" sub="审核开店申请，必要时停用书店。平台看不到也不能进入任何书店的数据。"
        actions={<button type="button" className="btn ghost mobile-only" onClick={signOut}><Icon name="logout" />退出</button>} />

      <Segmented label="申请状态" value={tab} onChange={setTab}
        options={(['pending', 'approved', 'rejected'] as StoreApproval[]).map((s) => ({
          value: s, label: list ? `${STATUS_LABEL[s]}（${count(s)}）` : STATUS_LABEL[s],
        }))} />

      {error && <div className="banner error" style={{ marginTop: 12 }}>{error}</div>}

      {!list ? <Loading /> : (
        <div className="grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', marginTop: 12 }}>
          {shown.map((a) => (
            <section key={a.store_id} className="card stack" style={{ gap: 10 }}>
              <div className="spread">
                <div>
                  <div className="serif bold" style={{ fontSize: 18 }}>{a.store_name}</div>
                  <div className="xs muted">申请于 {formatDateTime(a.applied_at)}</div>
                </div>
                {a.approval_status === 'approved'
                  ? <span className={`badge ${a.store_status === 'active' ? 'ok' : 'bad'}`}>{a.store_status === 'active' ? '营业中' : '已停用'}</span>
                  : <span className={`badge ${STATUS_BADGE[a.approval_status]}`}>{STATUS_LABEL[a.approval_status]}</span>}
              </div>
              <dl className="kv small" style={{ margin: 0 }}>
                <dt>申请人</dt><dd>{a.applicant_name ?? '—'}</dd>
                <dt>邮箱</dt><dd>{a.applicant_email ?? '—'}</dd>
                <dt>地址</dt><dd>{a.address ?? '—'}</dd>
                <dt>电话</dt><dd>{a.phone ?? '—'}</dd>
                <dt>最近使用</dt><dd><LastActive ts={a.last_active_at} /></dd>
              </dl>
              {a.application_note && <div className="small" style={{ whiteSpace: 'pre-wrap' }}>{a.application_note}</div>}
              {a.approval_status !== 'pending' && (
                <div className="xs muted">
                  {STATUS_LABEL[a.approval_status]}于 {formatDateTime(a.reviewed_at)}
                  {a.review_note && <>：{a.review_note}</>}
                </div>
              )}
              {a.store_status === 'disabled' && (
                <div className="banner error small">停用于 {formatDateTime(a.disabled_at)}{a.disabled_reason && <>：{a.disabled_reason}</>}</div>
              )}
              {a.approval_status === 'approved' && (
                <div className="row wrap" style={{ gap: 6 }}>
                  {a.store_status === 'active'
                    ? <button type="button" className="btn ghost sm" style={{ color: 'var(--brick)' }} disabled={busyId === a.store_id} onClick={() => setDisabling(a)}>停用书店</button>
                    : <button type="button" className="btn outline sm" disabled={busyId === a.store_id} onClick={() => enable(a)}>重新启用</button>}
                </div>
              )}
              {a.approval_status === 'pending' && (
                <div className="row wrap" style={{ gap: 6 }}>
                  <button type="button" className="btn sm" disabled={busyId === a.store_id} onClick={() => approve(a)}><Icon name="check" size={16} />通过</button>
                  <button type="button" className="btn ghost sm" style={{ color: 'var(--brick)' }} disabled={busyId === a.store_id} onClick={() => setRejecting(a)}>驳回</button>
                </div>
              )}
            </section>
          ))}
          {shown.length === 0 && <div className="card empty">{tab === 'pending' ? '没有待审核的开店申请' : `没有${STATUS_LABEL[tab]}的申请`}</div>}
        </div>
      )}

      {rejecting && <RejectDialog app={rejecting} onClose={() => setRejecting(null)} onDone={load} />}
      {disabling && <DisableDialog app={disabling} onClose={() => setDisabling(null)} onDone={load} />}
    </div>
  )
}

const IDLE_DAYS = 30

/** 该店任意人员最近一次登录或打开系统的时间；超过 30 天未使用时标红提醒 */
function LastActive({ ts }: { ts: string | null | undefined }) {
  if (!ts) return <span className="muted">从未使用</span>
  const idle = Date.now() - Date.parse(ts) > IDLE_DAYS * 86400000
  return (
    <span title={formatDateTimeFull(ts)}>
      <span style={idle ? { color: 'var(--brick)', fontWeight: 600 } : undefined}>{formatAgo(ts)}</span>
      <span className="xs muted"> · {formatDateTimeFull(ts)}</span>
    </span>
  )
}

function RejectDialog({ app, onClose, onDone }: { app: StoreApplication; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!note.trim()) { toast.info('请填写驳回原因，申请人会看到'); return }
    setBusy(true)
    const { error } = await supabase.rpc('review_store_application', { p_store: app.store_id, p_approve: false, p_note: note.trim() })
    setBusy(false)
    if (error) { toast.error(error); return }
    toast.ok('已驳回')
    onDone()
    onClose()
  }

  return (
    <Modal title={`驳回「${app.store_name}」`} onClose={onClose}>
      <label className="field">驳回原因（申请人会看到，可修改后重新提交）
        <textarea className="textarea" rows={3} autoFocus value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <button type="button" className="btn lg block" disabled={busy} onClick={submit}>{busy ? '提交中…' : '确认驳回'}</button>
    </Modal>
  )
}

function DisableDialog({ app, onClose, onDone }: { app: StoreApplication; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    if (!reason.trim()) { toast.info('请填写停用原因，该店人员会看到'); return }
    setBusy(true)
    const { error } = await supabase.rpc('set_store_status', { p_store: app.store_id, p_active: false, p_reason: reason.trim() })
    setBusy(false)
    if (error) { toast.error(error); return }
    toast.ok('已停用')
    onDone()
    onClose()
  }

  return (
    <Modal title={`停用「${app.store_name}」`} onClose={onClose}>
      <div className="banner warn">停用后该店店长和店员都不能再使用书店，数据保留，可以随时重新启用。</div>
      <label className="field">停用原因（该店人员会看到）
        <textarea className="textarea" rows={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      <button type="button" className="btn lg block" style={{ background: 'var(--brick)' }} disabled={busy} onClick={submit}>{busy ? '提交中…' : '确认停用'}</button>
    </Modal>
  )
}
