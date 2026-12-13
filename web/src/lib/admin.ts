import { FunctionsHttpError } from '@supabase/supabase-js'
import { supabase } from './supabase'

/** 调用 Edge Function bookstore-admin（创建账号 / 重置密码） */
async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke('bookstore-admin', { body })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const res = error.context as Response
      if (res.status === 404) throw new Error('服务端函数 bookstore-admin 尚未部署，请参考 supabase/README.md')
      const j = await res.json().catch(() => null)
      throw new Error(j?.error ?? error.message)
    }
    throw new Error(/Failed to send|fetch|relay/i.test(error.message)
      ? '无法连接服务端函数 bookstore-admin：请确认已在 Supabase 部署（名称必须是 bookstore-admin），并在函数设置中关闭 Verify JWT'
      : error.message)
  }
  return data as T
}

export interface CreatedAccount { user_id: string; email: string; existing: boolean; temp_password: string | null }

export const createStaffAccount = (p: { email: string; name: string; role: 'owner' | 'staff'; store_id: string }) =>
  call<CreatedAccount>({ action: 'create_staff', ...p })

export const resetStaffPassword = (staffId: string) =>
  call<{ user_id: string; email: string | null; temp_password: string }>({ action: 'reset_password', staff_id: staffId })
