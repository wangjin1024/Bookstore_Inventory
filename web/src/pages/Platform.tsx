import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/session'
import { createStaffAccount, type CreatedAccount } from '../lib/admin'
import { formatDate } from '../lib/format'
import type { Staff, Store } from '../lib/types'
import { PageHeader, Loading, Modal, parseAmount, useToast } from '../components/ui'
import { AddStaffDialog, CredentialsDialog } from '../components/AccountDialogs'
import { Icon } from '../components/Icon'

export function PlatformPage() {
  const { store: current, selectStore, refreshStore, signOut } = useSession()
  const navigate = useNavigate()
  const toast = useToast()
  const [stores, setStores] = useState<Store[] | null>(null)
  const [staff, setStaff] = useState<Staff[]>([])
  const [creating, setCreating] = useState(false)
  const [addTo, setAddTo] = useState<Store | null>(null)

  const load = useCallback(async () => {
    const [s, t] = await Promise.all([
      supabase.from('stores').select('*').order('created_at'),
      supabase.from('staff').select('*').neq('role', 'super_admin').order('role'),
    ])
    setStores((s.data ?? []) as Store[])
    setStaff((t.data ?? []) as Staff[])
  }, [])
  useEffect(() => { load() }, [load])

  const enter = (s: Store) => { selectStore(s.id); navigate('/') }

  const toggle = async (s: Store) => {
    const next = s.status === 'active' ? 'disabled' : 'active'
    if (next === 'disabled' && !confirm(`停用「${s.name}」？停用后该店所有人员都不能登录使用。`)) return
    const { error } = await supabase.from('stores').update({ status: next }).eq('id', s.id)
    if (error) { toast.error(error); return }
    toast.ok(next === 'active' ? '已启用' : '已停用')
    load()
    if (current?.id === s.id) refreshStore()
  }

  return (
    <div className="page">
      <PageHeader title="平台管理 · 书店列表" sub="创建书店和店长账号；进入某家书店即可像店长一样操作"
        actions={<>
          <button type="button" className="btn" onClick={() => setCreating(true)}><Icon name="plus" />创建书店</button>
          <button type="button" className="btn ghost mobile-only" onClick={signOut}><Icon name="logout" />退出</button>
        </>} />

      {!stores ? <Loading /> : (
        <div className="grid-auto" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
          {stores.map((s) => {
            const people = staff.filter((x) => x.store_id === s.id)
            return (
              <section key={s.id} className="card stack" style={{ gap: 10, borderColor: current?.id === s.id ? 'var(--green)' : undefined }}>
                <div className="spread">
                  <div>
                    <div className="serif bold" style={{ fontSize: 18 }}>{s.name}</div>
                    <div className="xs muted">创建于 {formatDate(s.created_at)} · {s.timezone}</div>
                  </div>
                  <span className={`badge ${s.status === 'active' ? 'ok' : 'bad'}`}>{s.status === 'active' ? '营业中' : '已停用'}</span>
                </div>
                <div className="small">
                  {people.length === 0 && <span className="danger-text">还没有店长</span>}
                  {people.map((p) => (
                    <div key={p.id}>{p.name} <span className="xs muted">{p.role === 'owner' ? '店长' : '店员'}{p.status !== 'active' ? ' · 已停用' : ''}</span></div>
                  ))}
                </div>
                <div className="row wrap" style={{ gap: 6 }}>
                  <button type="button" className="btn sm" disabled={s.status !== 'active'} onClick={() => enter(s)}>{current?.id === s.id ? '当前书店' : '进入'}</button>
                  <button type="button" className="btn outline sm" onClick={() => setAddTo(s)}>添加人员</button>
                  <button type="button" className="btn ghost sm" style={{ color: s.status === 'active' ? 'var(--brick)' : undefined }} onClick={() => toggle(s)}>{s.status === 'active' ? '停用' : '启用'}</button>
                </div>
              </section>
            )
          })}
          {stores.length === 0 && <div className="card empty">还没有书店，点右上角「创建书店」</div>}
        </div>
      )}

      {creating && <CreateStoreDialog onClose={() => setCreating(false)} onDone={load} />}
      {addTo && <AddStaffDialog storeId={addTo.id} allowOwner onClose={() => setAddTo(null)} onDone={load} />}
    </div>
  )
}

function CreateStoreDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [discount, setDiscount] = useState('9')
  const [deposit, setDeposit] = useState('0')
  const [ownerName, setOwnerName] = useState('')
  const [ownerEmail, setOwnerEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [account, setAccount] = useState<CreatedAccount | null>(null)

  const submit = async () => {
    const d = parseAmount(discount)
    if (!name.trim()) { toast.info('请填写书店名称'); return }
    if (d === null || d <= 0 || d > 10) { toast.info('会员折扣请填 0–10，如 9 表示 9 折'); return }
    if (Boolean(ownerEmail.trim()) !== Boolean(ownerName.trim())) { toast.info('店长姓名和邮箱需同时填写，或都留空'); return }
    setBusy(true)
    try {
      const { data, error } = await supabase.from('stores').insert({
        name: name.trim(), member_discount_rate: Number((d / 10).toFixed(3)), default_deposit: parseAmount(deposit) ?? 0,
      }).select('id').single()
      if (error) throw error
      onDone()
      if (ownerEmail.trim()) {
        try {
          const acc = await createStaffAccount({ email: ownerEmail.trim(), name: ownerName.trim(), role: 'owner', store_id: data.id })
          setAccount(acc)
          onDone()
          return
        } catch (e) {
          toast.error(`书店已创建，但店长账号创建失败：${e instanceof Error ? e.message : e}。可稍后在书店卡片上「添加人员」。`)
        }
      } else {
        toast.ok('书店已创建')
      }
      onClose()
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  if (account) {
    return <CredentialsDialog title="书店和店长账号已创建" email={account.email} password={account.temp_password} existing={account.existing} onClose={onClose} />
  }
  return (
    <Modal title="创建书店" onClose={onClose}>
      <label className="field">书店名称 *<input className="input" value={name} autoFocus onChange={(e) => setName(e.target.value)} /></label>
      <div className="grid2">
        <label className="field">会员折扣（折）<input className="input" inputMode="decimal" value={discount} onChange={(e) => setDiscount(e.target.value)} /></label>
        <label className="field">每本押金 S$（可为 0）<input className="input" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} /></label>
      </div>
      <div className="card-title" style={{ margin: '6px 0 0' }}>店长账号</div>
      <div className="grid2">
        <label className="field">店长姓名<input className="input" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} /></label>
        <label className="field">登录邮箱<input className="input" type="email" value={ownerEmail} onChange={(e) => setOwnerEmail(e.target.value)} /></label>
      </div>
      <div className="xs muted">系统会生成临时密码，店长首次登录后修改。其他设置（汇率、借期、会费方案）由店长登录后在「设置」里填写。</div>
      <button type="button" className="btn lg block" disabled={busy} onClick={submit}>{busy ? '创建中…' : '创建'}</button>
    </Modal>
  )
}
