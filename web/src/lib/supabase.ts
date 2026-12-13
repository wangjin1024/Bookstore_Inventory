import { createClient } from '@supabase/supabase-js'

/** 清理环境变量：去掉首尾空格和误粘的引号 */
const clean = (v: string | undefined) => v?.trim().replace(/^['"]|['"]$/g, '').trim() || undefined

/**
 * 只保留 https://xxxx.supabase.co 这一段。
 * 常见误填：API 设置页里的 https://xxxx.supabase.co/rest/v1/ ——多出的路径会让登录报
 * “Invalid path specified in request URL”。
 */
function normalizeUrl(raw: string | undefined): string | undefined {
  const v = clean(raw)
  if (!v) return undefined
  try {
    return new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`).origin
  } catch {
    return v
  }
}

const url = normalizeUrl(import.meta.env.VITE_SUPABASE_URL as string | undefined)
const anonKey = clean(import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)

export const isConfigured = Boolean(url && anonKey)

// 所有表都在独立 schema `bookstore` 中（与同项目其他应用隔离）
export const supabase = createClient(url ?? 'http://localhost', anonKey ?? 'missing', {
  db: { schema: 'bookstore' },
  auth: { persistSession: true, autoRefreshToken: true },
})

export const RECEIPTS_BUCKET = 'bookstore-receipts'
export const ASSETS_BUCKET = 'bookstore-assets'
