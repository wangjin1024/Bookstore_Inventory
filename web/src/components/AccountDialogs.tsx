import { useState } from 'react'
import { Modal, useToast } from './ui'
import { createStaffAccount, type CreatedAccount } from '../lib/admin'

/** 新建账号后展示登录信息（临时密码只显示这一次） */
export function CredentialsDialog({ title, email, password, existing, onClose }: {
  title: string
  email: string
  password: string | null
  existing?: boolean
  onClose: () => void
}) {
  const toast = useToast()
  const text = `书店管家登录\n网址：${window.location.origin}\n账号：${email}\n临时密码：${password}\n首次登录后请修改密码`
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); toast.ok('已复制，可直接发给对方') } catch { toast.info('复制失败，请手动抄写') }
  }
  return (
    <Modal title={title} onClose={onClose}>
      {existing ? (
        <div className="banner ok">这个邮箱在同一个 Supabase 项目里已有账号，已直接开通书店权限。对方用原来的密码登录即可。</div>
      ) : (
        <>
          <dl className="kv" style={{ fontSize: 16 }}>
            <dt>账号</dt><dd className="bold">{email}</dd>
            <dt>临时密码</dt><dd className="bold serif" style={{ fontSize: 22, letterSpacing: 1 }}>{password}</dd>
          </dl>
          <div className="banner warn">临时密码只显示这一次。对方首次登录后需要修改密码。</div>
          <button type="button" className="btn block" onClick={copy}>复制登录信息</button>
        </>
      )}
      <button type="button" className="btn outline block" onClick={onClose}>完成</button>
    </Modal>
  )
}

/** 添加店员 / 店长（调用 Edge Function） */
export function AddStaffDialog({ storeId, allowOwner, onClose, onDone }: {
  storeId: string
  allowOwner: boolean
  onClose: () => void
  onDone: () => void
}) {
  const toast = useToast()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'owner' | 'staff'>('staff')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<CreatedAccount | null>(null)

  const submit = async () => {
    setBusy(true)
    try {
      setResult(await createStaffAccount({ email: email.trim(), name: name.trim(), role, store_id: storeId }))
      onDone()
    } catch (e) { toast.error(e) } finally { setBusy(false) }
  }

  if (result) {
    return <CredentialsDialog title="账号已创建" email={result.email} password={result.temp_password} existing={result.existing} onClose={onClose} />
  }
  return (
    <Modal title="添加人员" onClose={onClose}>
      <label className="field">姓名<input className="input" value={name} onChange={(e) => setName(e.target.value)} /></label>
      <label className="field">登录邮箱<input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
      {allowOwner && (
        <div className="segmented full">
          <button type="button" className={role === 'staff' ? 'on' : ''} onClick={() => setRole('staff')}>店员</button>
          <button type="button" className={role === 'owner' ? 'on' : ''} onClick={() => setRole('owner')}>店长</button>
        </div>
      )}
      <div className="xs muted">系统会生成临时密码，对方首次登录后修改。店员可以收银、借还书、录书，但不能改价格和书店设置。</div>
      <button type="button" className="btn lg block" disabled={busy || !name.trim() || !email.trim()} onClick={submit}>{busy ? '创建中…' : '创建账号'}</button>
    </Modal>
  )
}
