import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/session'
import { errorMessage } from '../lib/errors'
import { formatDateTime } from '../lib/format'
import type { MyStoreApplication } from '../lib/types'
import { Icon } from '../components/Icon'
import { Loading } from '../components/ui'

function Brand({ sub }: { sub: string }) {
  return (
    <div className="stack center" style={{ alignItems: 'center', gap: 10 }}>
      <div className="logo"><Icon name="logo" size={34} stroke={1.8} /></div>
      <h1 className="serif" style={{ fontSize: 28 }}>书店管家</h1>
      <div className="small muted">{sub}</div>
    </div>
  )
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

// ---------------- 登录 ----------------
export function LoginPage() {
  const { session, loading } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [mode, setMode] = useState<'login' | 'forgot'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Loading />
  if (session) return <Navigate to={(location.state as { from?: string } | null)?.from ?? '/'} replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setNotice(null)
    if (mode === 'forgot') {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/change-password`,
      })
      setBusy(false)
      if (error) setError(errorMessage(error))
      else setNotice(`如果 ${email.trim()} 已注册，重置密码的邮件已经发出。点击邮件里的链接即可设置新密码。`)
      return
    }
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (error) setError(errorMessage(error))
    else navigate('/', { replace: true })
  }

  const switchMode = (m: 'login' | 'forgot') => { setMode(m); setError(null); setNotice(null) }

  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub={mode === 'forgot' ? '通过邮件重置密码' : '存货 · 收银 · 会员借阅'} />
        <form className="card stack" onSubmit={submit}>
          <label className="field">账号（邮箱）
            <input className="input" type="email" autoComplete="username" required value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </label>
          {mode === 'login' && (
            <label className="field">密码
              <input className="input" type="password" autoComplete="current-password" required value={password}
                onChange={(e) => setPassword(e.target.value)} />
            </label>
          )}
          {error && <div className="banner error">{error}</div>}
          {notice && <div className="banner ok">{notice}</div>}
          {mode === 'login' ? (
            <>
              <button className="btn lg block" disabled={busy}>{busy ? '登录中…' : '登录'}</button>
              <div className="xs center">
                <a href="#forgot" onClick={(e) => { e.preventDefault(); switchMode('forgot') }}>忘记密码？</a>
                <span className="muted">（店员也可以请店长重置）</span>
              </div>
            </>
          ) : (
            <>
              <button className="btn lg block" disabled={busy}>{busy ? '发送中…' : '发送重置邮件'}</button>
              <button type="button" className="btn ghost" onClick={() => switchMode('login')}>返回登录</button>
            </>
          )}
        </form>
        {mode === 'login' && (
          <div className="card stack center" style={{ gap: 8 }}>
            <div className="small">想用书店管家管理你的书店？</div>
            <Link className="btn outline lg block" to="/register">注册账号，开一家书店</Link>
            <div className="xs muted">提交开店申请，平台审核通过后即可使用</div>
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------- 开店申请表单（注册页、申请页、驳回后重新提交共用） ----------------
export interface ApplicationDraft {
  store_name: string
  owner_name: string
  address: string
  phone: string
  note: string
}

const EMPTY_DRAFT: ApplicationDraft = { store_name: '', owner_name: '', address: '', phone: '', note: '' }

/** 注册时把开店资料存进 user_metadata，邮箱确认后登录可以直接带出 */
function draftFromMetadata(meta: Record<string, unknown> | undefined): ApplicationDraft {
  const raw = (meta?.bookstore_application ?? {}) as Partial<Record<keyof ApplicationDraft, unknown>>
  const pick = (k: keyof ApplicationDraft) => (typeof raw[k] === 'string' ? (raw[k] as string) : '')
  return {
    store_name: pick('store_name'),
    owner_name: pick('owner_name') || (typeof meta?.name === 'string' ? meta.name : ''),
    address: pick('address'),
    phone: pick('phone'),
    note: pick('note'),
  }
}

function validateDraft(d: ApplicationDraft): string | null {
  if (!d.store_name.trim()) return '请填写书店名称'
  if (d.store_name.trim().length > 100) return '书店名称请控制在 100 字以内'
  if (!d.owner_name.trim()) return '请填写你的姓名'
  if (d.note.length > 1000) return '申请说明请控制在 1000 字以内'
  return null
}

async function submitApplication(d: ApplicationDraft) {
  const { error } = await supabase.rpc('apply_for_store', {
    p_store_name: d.store_name.trim(),
    p_owner_name: d.owner_name.trim(),
    p_address: d.address.trim() || null,
    p_phone: d.phone.trim() || null,
    p_note: d.note.trim() || null,
  })
  if (error) throw error
}

function ApplicationFields({ value, onChange }: { value: ApplicationDraft; onChange: (d: ApplicationDraft) => void }) {
  const set = (k: keyof ApplicationDraft) => (e: { target: { value: string } }) => onChange({ ...value, [k]: e.target.value })
  return (
    <>
      <label className="field">书店名称 *<input className="input" value={value.store_name} onChange={set('store_name')} /></label>
      <label className="field">你的姓名 *（成为这家书店的店长）<input className="input" autoComplete="name" value={value.owner_name} onChange={set('owner_name')} /></label>
      <div className="grid2">
        <label className="field">地址<input className="input" value={value.address} onChange={set('address')} /></label>
        <label className="field">联系电话<input className="input" type="tel" value={value.phone} onChange={set('phone')} /></label>
      </div>
      <label className="field">给平台的说明（可选）
        <textarea className="textarea" rows={3} placeholder="简单介绍一下你的书店" value={value.note} onChange={set('note')} />
      </label>
    </>
  )
}

// ---------------- 注册并申请开店 ----------------
export function RegisterPage() {
  const { session, loading, refreshStaff } = useSession()
  const navigate = useNavigate()
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [draft, setDraft] = useState<ApplicationDraft>(EMPTY_DRAFT)
  const [error, setError] = useState<string | null>(null)
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Loading />
  if (session && !busy) return <Navigate to="/" replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const addr = email.trim()
    const invalid = !EMAIL_RE.test(addr) ? '邮箱格式不正确'
      : pw.length < 8 ? '密码至少 8 位'
      : pw !== pw2 ? '两次输入的密码不一致'
      : validateDraft(draft)
    if (invalid) return setError(invalid)
    setBusy(true)
    setError(null)
    try {
      const { data, error } = await supabase.auth.signUp({
        email: addr,
        password: pw,
        options: {
          data: { name: draft.owner_name.trim(), bookstore_application: draft },
          emailRedirectTo: window.location.origin,
        },
      })
      if (error) throw error
      // 开启邮箱确认时，已注册的邮箱不会报错，而是返回一个没有 identities 的用户
      if (data.user && data.user.identities?.length === 0) {
        throw new Error('这个邮箱已经注册过，请直接登录（登录后可以申请开店）')
      }
      if (!data.session) {
        // 需要先确认邮箱：确认并登录后，申请页会带出这里填写的资料
        setSentTo(addr)
        return
      }
      try {
        await submitApplication(draft)
      } catch (err) {
        // 账号已建好；申请页会带出资料，让用户再提交一次
        console.warn('apply_for_store failed after sign up', err)
      }
      await refreshStaff()
      navigate('/', { replace: true })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (sentTo) {
    return (
      <div className="login-wrap">
        <div className="login-box">
          <Brand sub="请查收确认邮件" />
          <div className="card stack">
            <p style={{ margin: 0 }}>确认邮件已发送到 <b>{sentTo}</b>。点击邮件里的链接完成注册，然后登录；你刚填写的开店资料会自动带出，确认后提交给平台审核。</p>
            <Link className="btn outline block" to="/login">去登录</Link>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub="注册账号，开一家自己的书店" />
        <form className="card stack" onSubmit={submit}>
          <div className="card-title" style={{ margin: 0 }}>登录账号</div>
          <label className="field">邮箱
            <input className="input" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <div className="grid2">
            <label className="field">密码（至少 8 位）
              <input className="input" type="password" autoComplete="new-password" required value={pw} onChange={(e) => setPw(e.target.value)} />
            </label>
            <label className="field">再输入一次
              <input className="input" type="password" autoComplete="new-password" required value={pw2} onChange={(e) => setPw2(e.target.value)} />
            </label>
          </div>
          <div className="card-title" style={{ margin: '6px 0 0' }}>书店资料</div>
          <ApplicationFields value={draft} onChange={setDraft} />
          <div className="xs muted">提交后由平台审核，通过后即可使用。平台只审核开店申请，看不到你书店里的书籍、会员和收款等数据。</div>
          {error && <div className="banner error">{error}</div>}
          <button className="btn lg block" disabled={busy}>{busy ? '提交中…' : '注册并提交开店申请'}</button>
          <div className="xs center"><Link to="/login">已有账号？去登录</Link></div>
        </form>
      </div>
    </div>
  )
}

// ---------------- 已登录、还没有书店：申请开店 ----------------
export function ApplyStorePage() {
  const { session, refreshStaff, signOut } = useSession()
  const [draft, setDraft] = useState<ApplicationDraft>(() => draftFromMetadata(session?.user.user_metadata))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const invalid = validateDraft(draft)
    if (invalid) return setError(invalid)
    setBusy(true)
    setError(null)
    try {
      await submitApplication(draft)
      await refreshStaff()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub="申请开店" />
        <form className="card stack" onSubmit={submit}>
          <p className="small" style={{ margin: 0 }}>已登录 <b>{session?.user.email}</b>。填写书店资料并提交，平台审核通过后你就是这家书店的店长。</p>
          <ApplicationFields value={draft} onChange={setDraft} />
          {error && <div className="banner error">{error}</div>}
          <button className="btn lg block" disabled={busy}>{busy ? '提交中…' : '提交开店申请'}</button>
          <button type="button" className="btn ghost" onClick={() => signOut()}>退出登录</button>
        </form>
      </div>
    </div>
  )
}

// ---------------- 书店尚不可用：待审核 / 被驳回 / 已停用 ----------------
export function StoreStatusPage() {
  const { session, refreshStaff, refreshStore, signOut } = useSession()
  const [app, setApp] = useState<MyStoreApplication | null | undefined>(undefined)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<ApplicationDraft>(EMPTY_DRAFT)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc('my_store_application')
    if (error) { setError(errorMessage(error)); setApp(null); return }
    setError(null)
    setApp(((data ?? []) as MyStoreApplication[])[0] ?? null)
  }, [])
  useEffect(() => { load() }, [load])

  const refresh = async () => {
    setBusy(true)
    await Promise.all([load(), refreshStaff(), refreshStore()])
    setBusy(false)
  }

  const startEdit = (a: MyStoreApplication) => {
    setDraft({
      store_name: a.store_name,
      owner_name: draftFromMetadata(session?.user.user_metadata).owner_name,
      address: a.address ?? '',
      phone: a.phone ?? '',
      note: a.application_note ?? '',
    })
    setError(null)
    setEditing(true)
  }

  const resubmit = async (e: FormEvent) => {
    e.preventDefault()
    const invalid = validateDraft(draft)
    if (invalid) return setError(invalid)
    setBusy(true)
    setError(null)
    try {
      await submitApplication(draft)
      setEditing(false)
      await Promise.all([load(), refreshStaff()])
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  if (app === undefined) return <Loading />

  let sub = '书店暂不可用'
  let body: ReactNode
  if (!app) {
    body = <p style={{ margin: 0 }}>{error ?? '找不到你所属的书店，请联系店长。'}</p>
  } else if (app.approval_status === 'pending') {
    sub = '开店申请审核中'
    body = (
      <>
        <p style={{ margin: 0 }}>「<b>{app.store_name}</b>」的开店申请已于 {formatDateTime(app.applied_at)} 提交，正在等待平台审核。审核通过后刷新即可开始使用。</p>
        <span className="badge warn" style={{ alignSelf: 'flex-start' }}>待审核</span>
      </>
    )
  } else if (app.approval_status === 'rejected') {
    sub = '开店申请未通过'
    body = (
      <>
        <p style={{ margin: 0 }}>「<b>{app.store_name}</b>」的开店申请未通过审核。</p>
        {app.review_note && <div className="banner error">原因：{app.review_note}</div>}
        {app.is_applicant
          ? <p className="small muted" style={{ margin: 0 }}>你可以修改资料后重新提交。</p>
          : <p className="small muted" style={{ margin: 0 }}>请联系店长。</p>}
      </>
    )
  } else if (app.store_status === 'active') {
    sub = '开店申请已通过'
    body = <p style={{ margin: 0 }}>「<b>{app.store_name}</b>」已审核通过，刷新即可开始使用。</p>
  } else {
    sub = '书店已停用'
    body = (
      <>
        <p style={{ margin: 0 }}>「<b>{app.store_name}</b>」已于 {formatDateTime(app.disabled_at)} 被平台停用，暂时不能使用。书店数据都还保留着。</p>
        {app.disabled_reason && <div className="banner error">原因：{app.disabled_reason}</div>}
        <p className="small muted" style={{ margin: 0 }}>如有疑问请联系平台运营方；重新启用后刷新即可继续使用。</p>
      </>
    )
  }

  if (editing && app) {
    return (
      <div className="login-wrap">
        <div className="login-box">
          <Brand sub="修改并重新提交开店申请" />
          <form className="card stack" onSubmit={resubmit}>
            {app.review_note && <div className="banner warn">上次未通过的原因：{app.review_note}</div>}
            <ApplicationFields value={draft} onChange={setDraft} />
            {error && <div className="banner error">{error}</div>}
            <button className="btn lg block" disabled={busy}>{busy ? '提交中…' : '重新提交'}</button>
            <button type="button" className="btn ghost" onClick={() => setEditing(false)}>取消</button>
          </form>
        </div>
      </div>
    )
  }

  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub={sub} />
        <div className="card stack">
          {body}
          {app?.approval_status === 'rejected' && app.is_applicant && (
            <button type="button" className="btn lg block" onClick={() => startEdit(app)}>修改并重新提交</button>
          )}
          {(app?.approval_status === 'pending' || app?.approval_status === 'approved') && (
            <button type="button" className="btn lg block" disabled={busy} onClick={refresh}>{busy ? '刷新中…' : '刷新审核状态'}</button>
          )}
          <button type="button" className="btn outline block" onClick={() => signOut()}>退出登录</button>
        </div>
      </div>
    </div>
  )
}

// ---------------- 修改密码（首次登录、邮件重置） ----------------
export function ChangePasswordPage() {
  const { session, staff, loading, refreshStaff, signOut } = useSession()
  const navigate = useNavigate()
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Loading />
  if (!session) return <Navigate to="/login" replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (pw.length < 8) return setError('密码至少 8 位')
    if (pw !== pw2) return setError('两次输入的密码不一致')
    setBusy(true)
    setError(null)
    const { error } = await supabase.auth.updateUser({ password: pw })
    if (error) {
      setBusy(false)
      return setError(errorMessage(error))
    }
    if (staff) {
      await supabase.from('staff').update({ must_change_password: false }).eq('id', staff.id)
      await refreshStaff()
    }
    setBusy(false)
    navigate('/', { replace: true })
  }

  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub={staff?.must_change_password ? '首次登录，请设置新密码' : '设置新密码'} />
        <form className="card stack" onSubmit={submit}>
          <label className="field">新密码（至少 8 位）
            <input className="input" type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
          </label>
          <label className="field">再输入一次
            <input className="input" type="password" autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} />
          </label>
          {error && <div className="banner error">{error}</div>}
          <button className="btn lg block" disabled={busy}>{busy ? '保存中…' : '保存新密码'}</button>
          <button type="button" className="btn ghost" onClick={() => signOut()}>退出登录</button>
        </form>
      </div>
    </div>
  )
}

// ---------------- 无法使用：读取失败 / 账号被停用 ----------------
export function NoAccessPage() {
  const { signOut, session, staff, staffError } = useSession()
  const reason = staffError
    ? <>已登录 {session?.user.email}，但读取账号信息失败：<b>{staffError}</b></>
    : staff && staff.status !== 'active'
      ? <>{session?.user.email} 的书店账号已被停用，请联系店长。</>
      : <>{session?.user.email} 暂时不能使用书店系统。</>
  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub={staffError ? '无法读取账号' : '账号不可用'} />
        <div className="card stack">
          <p style={{ margin: 0 }}>{reason}</p>
          <button className="btn outline block" onClick={() => signOut()}>退出登录</button>
        </div>
      </div>
    </div>
  )
}

export function NotConfiguredPage() {
  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub="尚未配置" />
        <div className="card stack small">
          <p style={{ margin: 0 }}>缺少 Supabase 连接配置。请在 <code>web/.env</code> 中填写：</p>
          <pre style={{ margin: 0, whiteSpace: 'pre-wrap', background: 'var(--sand)', padding: 12, borderRadius: 10 }}>
{`VITE_SUPABASE_URL=https://xxxx.supabase.co
VITE_SUPABASE_ANON_KEY=...`}
          </pre>
          <p style={{ margin: 0 }} className="muted">部署到 Vercel / Netlify 时在项目的环境变量里设置同名变量。</p>
        </div>
      </div>
    </div>
  )
}
