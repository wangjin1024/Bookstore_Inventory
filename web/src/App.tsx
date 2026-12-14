import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import type { ReactNode } from 'react'
import { useSession } from './lib/session'
import { isConfigured } from './lib/supabase'
import { Layout } from './components/Layout'
import { Loading } from './components/ui'
import {
  LoginPage, RegisterPage, ApplyStorePage, StoreStatusPage, ChangePasswordPage, NoAccessPage, NotConfiguredPage,
} from './pages/Auth'
import { HomePage } from './pages/Home'
import { CashierPage } from './pages/Cashier'
import { LoansPage } from './pages/Loans'
import { BooksPage } from './pages/Books'
import { BookFormPage } from './pages/BookForm'
import { MembersPage } from './pages/Members'
import { MemberFormPage } from './pages/MemberForm'
import { MemberDetailPage } from './pages/MemberDetail'
import { RecordsPage } from './pages/Records'
import { SettingsPage } from './pages/Settings'
import { PlatformPage } from './pages/Platform'

/**
 * 已登录 + 已开通 + 已改初始密码。
 * 还没有书店 → 申请开店；书店待审核 / 被驳回 / 已停用 → 显示状态。
 */
function RequireStaff({ children }: { children: ReactNode }) {
  const { loading, session, staff, staffError, store, storeLoading, isSuperAdmin } = useSession()
  const location = useLocation()
  if (loading) return <Loading />
  if (!session) return <Navigate to="/login" replace state={{ from: location.pathname }} />
  if (staffError) return <NoAccessPage />
  if (!staff) return <ApplyStorePage />
  if (staff.status !== 'active') return <NoAccessPage />
  if (staff.must_change_password) return <Navigate to="/change-password" replace />
  if (!isSuperAdmin) {
    if (storeLoading) return <Loading />
    if (!store) return <StoreStatusPage />
  }
  return <>{children}</>
}

/** 书店页面；平台管理员不能进入任何书店，转到开店审核 */
function RequireStore({ children }: { children: ReactNode }) {
  const { store, isSuperAdmin } = useSession()
  if (!store) return isSuperAdmin ? <Navigate to="/platform" replace /> : <Loading />
  return <>{children}</>
}

function RequireSuperAdmin({ children }: { children: ReactNode }) {
  const { isSuperAdmin } = useSession()
  return isSuperAdmin ? <>{children}</> : <Navigate to="/" replace />
}

export function App() {
  if (!isConfigured) return <NotConfiguredPage />
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
      <Route path="/change-password" element={<ChangePasswordPage />} />
      <Route element={<RequireStaff><Layout /></RequireStaff>}>
        <Route path="/platform" element={<RequireSuperAdmin><PlatformPage /></RequireSuperAdmin>} />
        <Route path="/" element={<RequireStore><HomePage /></RequireStore>} />
        <Route path="/cashier" element={<RequireStore><CashierPage /></RequireStore>} />
        <Route path="/loans" element={<RequireStore><LoansPage /></RequireStore>} />
        <Route path="/books" element={<RequireStore><BooksPage /></RequireStore>} />
        <Route path="/books/new" element={<RequireStore><BookFormPage /></RequireStore>} />
        <Route path="/books/:id" element={<RequireStore><BookFormPage /></RequireStore>} />
        <Route path="/members" element={<RequireStore><MembersPage /></RequireStore>} />
        <Route path="/members/new" element={<RequireStore><MemberFormPage /></RequireStore>} />
        <Route path="/members/:id" element={<RequireStore><MemberDetailPage /></RequireStore>} />
        <Route path="/members/:id/edit" element={<RequireStore><MemberFormPage /></RequireStore>} />
        <Route path="/records" element={<RequireStore><RecordsPage /></RequireStore>} />
        <Route path="/settings" element={<RequireStore><SettingsPage /></RequireStore>} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
