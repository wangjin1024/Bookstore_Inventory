import { useEffect, useState } from 'react'
import { NavLink, Outlet, Link } from 'react-router-dom'
import { Icon, type IconName } from './Icon'
import { RateDialog } from './RateDialog'
import { useSession } from '../lib/session'

interface NavItem { to: string; label: string; icon: IconName; extra?: boolean; desktopOnly?: boolean }

const STORE_NAV: NavItem[] = [
  { to: '/', label: '首页', icon: 'home' },
  { to: '/cashier', label: '收银', icon: 'cashier' },
  { to: '/loans', label: '借还', icon: 'loans' },
  { to: '/books', label: '书籍', icon: 'book' },
  { to: '/members', label: '会员', icon: 'member' },
  { to: '/records', label: '记录', icon: 'records', desktopOnly: true },
  { to: '/settings', label: '设置', icon: 'settings', desktopOnly: true },
]

export function Layout() {
  const { staff, store, isSuperAdmin, isOwner, rateReady, todayRate, effectiveRate, effectiveRateDate, today, signOut } = useSession()
  const [rateOpen, setRateOpen] = useState(false)

  // 店长每天第一次打开时，若今日未录入汇率，弹出录入窗口（当天关掉后不再自动弹出）
  useEffect(() => {
    if (!store || !isOwner || !rateReady || todayRate) return
    const key = `bookstore.rateAsked.${store.id}.${today}`
    if (sessionStorage.getItem(key)) return
    sessionStorage.setItem(key, '1')
    setRateOpen(true)
  }, [store, isOwner, rateReady, todayRate, today])

  const nav = store ? STORE_NAV : []

  return (
    <div className="app">
      <nav className="nav" aria-label="主导航">
        <div className="nav-brand">
          <div className="logo" style={{ width: 34, height: 34, borderRadius: 9 }}><Icon name="logo" size={20} stroke={1.8} /></div>
          <div>
            <div className="serif bold">{store?.name ?? '书店管家'}</div>
            <div className="xs">{staff?.name} · {staff?.role === 'super_admin' ? '平台管理员' : staff?.role === 'owner' ? '店长' : '店员'}</div>
          </div>
        </div>
        {nav.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'} className={n.desktopOnly ? 'nav-desktop-only' : undefined}>
            <Icon name={n.icon} />{n.label}
          </NavLink>
        ))}
        {isSuperAdmin && (
          <NavLink to="/platform" className={store ? 'nav-desktop-only' : undefined}><Icon name="store" />书店列表</NavLink>
        )}
        <a href="#logout" className="nav-extra nav-desktop-only" onClick={(e) => { e.preventDefault(); signOut() }}>
          <Icon name="logout" />退出
        </a>
      </nav>
      <main className="main">
        {store && rateReady && !todayRate && (
          <div className="page" style={{ paddingBottom: 0 }}>
            <div className="banner warn">
              <span>
                今日汇率未录入
                {effectiveRate !== null ? `，暂用 ${effectiveRateDate} 的 ${effectiveRate}` : '，人民币价格暂时无法计算'}
              </span>
              {isOwner && <a href="#rate" onClick={(e) => { e.preventDefault(); setRateOpen(true) }}>立即录入</a>}
            </div>
          </div>
        )}
        <Outlet />
      </main>
      {rateOpen && store && <RateDialog onClose={() => setRateOpen(false)} />}
    </div>
  )
}

/** 手机上「记录」「设置」「退出」不在底部栏，放在首页底部 */
export function MobileMoreLinks() {
  const { signOut, isSuperAdmin } = useSession()
  return (
    <div className="card stack" style={{ gap: 0, padding: '4px 16px' }}>
      <Link to="/records" className="list-row list-link"><Icon name="records" /><span className="grow">收款记录与每日汇总</span></Link>
      <Link to="/settings" className="list-row list-link"><Icon name="settings" /><span className="grow">书店设置</span></Link>
      {isSuperAdmin && <Link to="/platform" className="list-row list-link"><Icon name="store" /><span className="grow">书店列表（平台管理）</span></Link>}
      <a href="#logout" className="list-row list-link" onClick={(e) => { e.preventDefault(); signOut() }}>
        <Icon name="logout" /><span className="grow">退出登录</span>
      </a>
    </div>
  )
}
