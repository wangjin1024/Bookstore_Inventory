import { useState, type FormEvent } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useSession } from '../lib/session'
import { errorMessage } from '../lib/errors'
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

export function LoginPage() {
  const { session, loading } = useSession()
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  if (loading) return <Loading />
  if (session) return <Navigate to={(location.state as { from?: string } | null)?.from ?? '/'} replace />

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    setBusy(false)
    if (error) setError(errorMessage(error))
    else navigate('/', { replace: true })
  }

  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub="存货 · 收银 · 会员借阅" />
        <form className="card stack" onSubmit={submit}>
          <label className="field">账号（邮箱）
            <input className="input" type="email" autoComplete="username" required value={email}
              onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field">密码
            <input className="input" type="password" autoComplete="current-password" required value={password}
              onChange={(e) => setPassword(e.target.value)} />
          </label>
          {error && <div className="banner error">{error}</div>}
          <button className="btn lg block" disabled={busy}>{busy ? '登录中…' : '登录'}</button>
          <div className="xs muted center">忘记密码？请联系店长或平台管理员重置</div>
        </form>
      </div>
    </div>
  )
}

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
        <Brand sub={staff?.must_change_password ? '首次登录，请设置新密码' : '修改密码'} />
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

export function NoAccessPage() {
  const { signOut, session, staff, staffError } = useSession()
  const reason = staffError
    ? <>已登录 {session?.user.email}，但读取账号信息失败：<b>{staffError}</b></>
    : staff && staff.status !== 'active'
      ? <>{session?.user.email} 的书店账号已被停用，请联系店长或平台管理员。</>
      : staff
        ? <>{session?.user.email} 所属的书店已停用或不存在，请联系平台管理员。</>
        : <>{session?.user.email} 能登录，但还没有开通书店系统（bookstore.staff 中没有这个账号）。请联系平台管理员。</>
  return (
    <div className="login-wrap">
      <div className="login-box">
        <Brand sub={staffError ? '无法读取账号' : '账号未开通'} />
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
