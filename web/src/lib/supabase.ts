import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

export const isConfigured = Boolean(url && anonKey)

// 所有表都在独立 schema `bookstore` 中（与同项目其他应用隔离）
export const supabase = createClient(url ?? 'http://localhost', anonKey ?? 'missing', {
  db: { schema: 'bookstore' },
  auth: { persistSession: true, autoRefreshToken: true },
})

export const RECEIPTS_BUCKET = 'bookstore-receipts'
export const ASSETS_BUCKET = 'bookstore-assets'
