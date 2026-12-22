import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'
import { todayIn } from './format'
import { errorMessage } from './errors'
import type { ExchangeRate, Staff, Store } from './types'

interface SessionState {
  loading: boolean
  session: Session | null
  staff: Staff | null
  /** 读取账号信息失败的原因（如 schema 未开放）；为空表示读取成功 */
  staffError: string | null
  /** 当前操作的书店：店长/店员的所属书店（需审核通过且未停用）；平台管理员始终为空 */
  store: Store | null
  /** 平台管理员：只能审核开店申请，不能进入任何书店 */
  isSuperAdmin: boolean
  /** 已选定书店、但书店资料还在加载中 */
  storeLoading: boolean
  /** 店长 */
  isOwner: boolean
  /** 汇率是否已加载（加载前不要判断“今日未录入”） */
  rateReady: boolean
  /** 今日汇率（今天未录入时为 null） */
  todayRate: ExchangeRate | null
  /** 计价使用的汇率：今天的，否则最近一天的 */
  effectiveRate: number | null
  effectiveRateDate: string | null
  today: string
  refreshStaff: () => Promise<void>
  refreshStore: () => Promise<void>
  refreshRate: () => Promise<void>
  signOut: () => Promise<void>
}

const Ctx = createContext<SessionState | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [authReady, setAuthReady] = useState(false)
  const [staff, setStaff] = useState<Staff | null>(null)
  const [staffLoaded, setStaffLoaded] = useState(false)
  const [staffError, setStaffError] = useState<string | null>(null)
  const [store, setStore] = useState<Store | null>(null)
  const [loadedStoreId, setLoadedStoreId] = useState<string | null>(null)
  const [rates, setRates] = useState<ExchangeRate[]>([])
  const [rateStoreId, setRateStoreId] = useState<string | null>(null)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setAuthReady(true)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])

  const userId = session?.user.id ?? null

  // 只采用最后一次请求的结果：注册后立即提交开店申请时，可能有一次更早的读取晚返回
  const staffSeq = useRef(0)
  const refreshStaff = useCallback(async () => {
    const seq = ++staffSeq.current
    // 现取当前登录用户，避免刚注册 / 登录时回调里拿到旧的 userId
    const { data: auth } = await supabase.auth.getSession()
    const uid = auth.session?.user.id ?? null
    if (!uid) {
      if (seq !== staffSeq.current) return
      setStaff(null)
      setStaffError(null)
      setStaffLoaded(true)
      return
    }
    const { data, error } = await supabase.from('staff').select('*').eq('id', uid).maybeSingle()
    if (seq !== staffSeq.current) return
    setStaffError(error ? errorMessage(error) : null)
    setStaff((data as Staff | null) ?? null)
    setStaffLoaded(true)
  }, [userId])

  useEffect(() => {
    setStaffLoaded(false)
    refreshStaff()
  }, [refreshStaff])

  const isSuperAdmin = staff?.role === 'super_admin'
  const storeId = isSuperAdmin ? null : (staff?.store_id ?? null)

  // 记录本店人员正在使用系统（平台管理员在开店审核页看到书店最近使用时间）。
  // 打开、切回页面时上报；前端 5 分钟内只报一次，服务端也会忽略 5 分钟内的重复记录。失败不影响使用。
  const touchedAt = useRef(0)
  useEffect(() => {
    if (!storeId || !userId) return
    const touch = () => {
      if (document.visibilityState !== 'visible' || Date.now() - touchedAt.current < 5 * 60 * 1000) return
      touchedAt.current = Date.now()
      supabase.rpc('touch_last_active').then(() => undefined, () => undefined)
    }
    touchedAt.current = 0
    touch()
    document.addEventListener('visibilitychange', touch)
    return () => document.removeEventListener('visibilitychange', touch)
  }, [storeId, userId])

  const refreshStore = useCallback(async () => {
    if (!storeId) {
      setStore(null)
      setLoadedStoreId(null)
      return
    }
    const { data } = await supabase.from('stores').select('*').eq('id', storeId).maybeSingle()
    setStore((data as Store | null) ?? null)
    setLoadedStoreId(storeId)
  }, [storeId])

  useEffect(() => {
    refreshStore()
  }, [refreshStore])

  const refreshRate = useCallback(async () => {
    if (!storeId) {
      setRates([])
      setRateStoreId(null)
      return
    }
    const { data } = await supabase
      .from('exchange_rates')
      .select('*')
      .eq('store_id', storeId)
      .order('rate_date', { ascending: false })
      .limit(5)
    setRates((data as ExchangeRate[]) ?? [])
    setRateStoreId(storeId)
  }, [storeId])

  useEffect(() => {
    refreshRate()
  }, [refreshRate])

  const today = todayIn(store?.timezone ?? 'Asia/Singapore')
  const latest = rates.find((r) => r.rate_date <= today) ?? null
  const todayRate = latest && latest.rate_date === today ? latest : null

  const signOut = useCallback(async () => {
    await supabase.auth.signOut()
    setStaff(null)
    setStore(null)
  }, [])

  const value = useMemo<SessionState>(
    () => ({
      loading: !authReady || (Boolean(userId) && !staffLoaded),
      session,
      staff,
      staffError,
      store,
      isSuperAdmin,
      storeLoading: Boolean(storeId) && loadedStoreId !== storeId,
      isOwner: staff?.role === 'owner',
      rateReady: Boolean(storeId) && rateStoreId === storeId,
      todayRate,
      effectiveRate: latest ? Number(latest.sgd_to_cny) : null,
      effectiveRateDate: latest?.rate_date ?? null,
      today,
      refreshStaff,
      refreshStore,
      refreshRate,
      signOut,
    }),
    [authReady, userId, staffLoaded, session, staff, staffError, store, isSuperAdmin, storeId, loadedStoreId, rateStoreId, todayRate, latest, today,
     refreshStaff, refreshStore, refreshRate, signOut],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useSession(): SessionState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useSession must be used inside SessionProvider')
  return v
}

/** 页面中使用：书店一定存在（由路由保护保证） */
export function useStore(): Store {
  const { store } = useSession()
  if (!store) throw new Error('No store selected')
  return store
}
