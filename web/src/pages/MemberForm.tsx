import { useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession, useStore } from '../lib/session'
import type { Member } from '../lib/types'
import { PageHeader, Loading, useToast } from '../components/ui'
import { CameraScanner } from '../components/Scanner'
import { MembershipDialog } from '../components/MembershipDialog'
import { Icon } from '../components/Icon'

export function MemberFormPage() {
  const { id } = useParams()
  return <MemberForm key={id ?? 'new'} id={id} />
}

function MemberForm({ id }: { id?: string }) {
  const store = useStore()
  const { isOwner } = useSession()
  const toast = useToast()
  const navigate = useNavigate()
  const isNew = !id

  const [member, setMember] = useState<Member | null>(null)
  const [loading, setLoading] = useState(!isNew)
  const [cardNo, setCardNo] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [limitOverride, setLimitOverride] = useState('')
  const [note, setNote] = useState('')
  const [active, setActive] = useState(true)
  const [expiresAt, setExpiresAt] = useState('')
  const [camera, setCamera] = useState(false)
  const [busy, setBusy] = useState(false)
  const [created, setCreated] = useState<Member | null>(null)

  useEffect(() => {
    if (!id) return
    supabase.from('members').select('*').eq('id', id).maybeSingle().then(({ data }) => {
      const m = data as Member | null
      if (m) {
        setMember(m)
        setCardNo(m.card_no); setName(m.name); setPhone(m.phone); setEmail(m.email ?? '')
        setLimitOverride(m.loan_limit_override === null ? '' : String(m.loan_limit_override))
        setNote(m.note ?? ''); setActive(m.status === 'active'); setExpiresAt(m.expires_at ?? '')
      }
      setLoading(false)
    })
  }, [id])

  const save = async () => {
    if (!name.trim()) { toast.info('请填写姓名'); return }
    if (phone.replace(/\D/g, '').length < 6) { toast.info('请填写正确的手机号'); return }
    const limit = limitOverride.trim() ? Number(limitOverride) : null
    if (limit !== null && (!Number.isInteger(limit) || limit < 1 || limit > 100)) { toast.info('借阅上限需为 1–100 的整数'); return }
    const row = {
      card_no: cardNo.trim().toUpperCase(),
      name: name.trim(),
      phone: phone.trim(),
      email: email.trim() || null,
      loan_limit_override: limit,
      note: note.trim() || null,
    }
    setBusy(true)
    try {
      if (isNew) {
        const { data, error } = await supabase.from('members').insert({ ...row, store_id: store.id }).select('*').single()
        if (error) throw error
        setCreated(data as Member)
        toast.ok(`已登记会员 ${data.name}，卡号 ${data.card_no}`)
      } else {
        const patch: Record<string, unknown> = { ...row, status: active ? 'active' : 'disabled' }
        if (isOwner && (expiresAt || null) !== member!.expires_at) patch.expires_at = expiresAt || null
        const { error } = await supabase.from('members').update(patch).eq('id', id!)
        if (error) throw error
        toast.ok('已保存')
        navigate(`/members/${id}`, { replace: true })
      }
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  if (loading) return <div className="page"><Loading /></div>
  if (!isNew && !member) return <div className="page"><PageHeader title="会员不存在" back="/members" /></div>

  return (
    <div className="page" style={{ maxWidth: 720 }}>
      <PageHeader title={isNew ? '新增会员' : `编辑 ${member!.name}`} back={isNew ? '/members' : `/members/${id}`} />
      <section className="card stack">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="field" style={{ flex: 1 }}>
            <span>会员卡号 <span className="hint">沿用实体卡时扫码或输入；留空自动生成</span></span>
            <input className="input" value={cardNo} placeholder="留空自动生成，如 M000001" onChange={(e) => setCardNo(e.target.value)} />
          </label>
          <button type="button" className="btn dark icon-btn" style={{ height: 46, width: 46 }} aria-label="扫描实体卡" onClick={() => setCamera((c) => !c)}>
            <Icon name={camera ? 'close' : 'scan'} />
          </button>
        </div>
        {camera && <CameraScanner hint="扫描实体会员卡" onCode={(c) => { setCamera(false); setCardNo(c) }} />}
        <div className="grid2">
          <label className="field">姓名 *<input className="input" value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="field">手机号 *<input className="input" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></label>
        </div>
        <div className="grid2">
          <label className="field">邮箱<input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
          <label className="field">
            <span>借阅上限 <span className="hint">留空 = 本店默认 {store.default_loan_limit} 本</span></span>
            <input className="input" inputMode="numeric" value={limitOverride} onChange={(e) => setLimitOverride(e.target.value.replace(/\D/g, ''))} />
          </label>
        </div>
        <label className="field">备注<textarea className="textarea" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        {!isNew && (
          <>
            <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />会员有效（取消 = 停用，不能借书、不享受会员价）</label>
            {isOwner && (
              <label className="field">
                <span>有效期至 <span className="hint">仅店长可手动调整；正常请用「续期」收会费</span></span>
                <input className="input" type="date" value={expiresAt} onChange={(e) => setExpiresAt(e.target.value)} />
              </label>
            )}
          </>
        )}
        {isNew && <div className="small muted">保存后可以马上开卡收会费；有效期由缴费自动生成。</div>}
        <button type="button" className="btn lg block" disabled={busy} onClick={save}>{busy ? '保存中…' : isNew ? '保存会员' : '保存修改'}</button>
      </section>

      {created && (
        <MembershipDialog member={created} title={`为 ${created.name} 开卡`}
          onClose={() => navigate(`/members/${created.id}`, { replace: true })}
          onDone={(r) => { toast.ok(`开卡成功，有效期至 ${r.end_date}`); navigate(`/members/${created.id}`, { replace: true }) }} />
      )}
    </div>
  )
}
