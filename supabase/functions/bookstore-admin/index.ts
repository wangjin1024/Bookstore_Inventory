// Edge Function：bookstore-admin
// 前端用 anon key 不能创建 Auth 账号，这个函数用 service role 代为完成：
//   create_staff   —— 创建登录账号（或绑定已有账号）并写入 bookstore.staff
//   reset_password —— 重置店员 / 店长的密码，返回新的临时密码
//
// 权限与数据库 RLS 一致：只有店长可以调用，且只能为本店创建店员、重置本店店员的密码。
// 书店审核通过且未停用时才可用。平台管理员不能调用（它只能审核开店申请，不能接触书店的人员和数据）。
// 店长本人忘记密码时，在登录页用「忘记密码」通过邮件重置。
//
// 部署：supabase functions deploy bookstore-admin（或在控制台 Edge Functions 页面新建同名函数并粘贴本文件）
import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

/** 易读的临时密码：去掉 0/O/1/l/I 等容易看错的字符 */
function tempPassword(len = 10): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
  const bytes = crypto.getRandomValues(new Uint8Array(len))
  return Array.from(bytes, (b) => chars[b % chars.length]).join('')
}

interface Staff { id: string; store_id: string | null; name: string; role: 'super_admin' | 'owner' | 'staff'; status: string }
interface Store { id: string; status: string; approval_status: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    const url = Deno.env.get('SUPABASE_URL')!
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const db = admin.schema('bookstore')

    // 1. 调用者身份
    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
    const { data: userData, error: userErr } = await admin.auth.getUser(jwt)
    if (userErr || !userData.user) throw new HttpError(401, '请先登录')

    const { data: caller } = await db.from('staff').select('*').eq('id', userData.user.id).maybeSingle<Staff>()
    if (!caller || caller.status !== 'active') throw new HttpError(403, '没有书店系统的权限')
    if (caller.role !== 'owner' || !caller.store_id) throw new HttpError(403, '只有店长可以管理本店账号')
    const { data: myStore } = await db.from('stores').select('id, status, approval_status')
      .eq('id', caller.store_id).maybeSingle<Store>()
    if (!myStore || myStore.status !== 'active' || myStore.approval_status !== 'approved') {
      throw new HttpError(403, '书店尚未审核通过或已停用')
    }

    const body = await req.json().catch(() => ({}))

    // 2. 创建账号
    if (body.action === 'create_staff') {
      const email = String(body.email ?? '').trim().toLowerCase()
      const name = String(body.name ?? '').trim()
      const role = 'staff'
      const storeId = caller.store_id
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new HttpError(400, '邮箱格式不正确')
      if (!name) throw new HttpError(400, '请填写姓名')
      if (body.store_id && body.store_id !== storeId) throw new HttpError(403, '只能为本店添加店员')

      const password = tempPassword()
      let userId: string
      let existing = false
      const created = await admin.auth.admin.createUser({
        email, password, email_confirm: true, app_metadata: { bookstore: true },
      })
      if (created.data.user) {
        userId = created.data.user.id
      } else if (/already|registered|exists/i.test(created.error?.message ?? '')) {
        // 同项目其他应用已有这个账号：直接绑定，不改对方的密码
        const found = await findUserByEmail(admin, email)
        if (!found) throw new HttpError(400, created.error!.message)
        userId = found
        existing = true
        const { data: bound } = await db.from('staff').select('id').eq('id', userId).maybeSingle()
        if (bound) throw new HttpError(400, '这个邮箱已经是书店系统的账号')
      } else {
        throw new HttpError(400, created.error?.message ?? '创建账号失败')
      }

      const { error: insErr } = await db.from('staff').insert({
        id: userId, store_id: storeId, name, role, must_change_password: !existing,
      })
      if (insErr) {
        if (!existing) await admin.auth.admin.deleteUser(userId)
        throw new HttpError(400, insErr.message)
      }
      return json({ user_id: userId, email, existing, temp_password: existing ? null : password })
    }

    // 3. 重置密码
    if (body.action === 'reset_password') {
      const { data: target } = await db.from('staff').select('*').eq('id', String(body.staff_id ?? '')).maybeSingle<Staff>()
      if (!target || target.role === 'super_admin') throw new HttpError(404, '找不到这个账号')
      if (target.store_id !== caller.store_id || target.role !== 'staff') {
        throw new HttpError(403, '店长只能重置本店店员的密码')
      }
      const password = tempPassword()
      const { data: updated, error } = await admin.auth.admin.updateUserById(target.id, { password })
      if (error) throw new HttpError(400, error.message)
      await db.from('staff').update({ must_change_password: true }).eq('id', target.id)
      return json({ user_id: target.id, email: updated.user?.email ?? null, temp_password: password })
    }

    throw new HttpError(400, '未知操作')
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500
    return json({ error: e instanceof Error ? e.message : String(e) }, status)
  }
})

async function findUserByEmail(admin: ReturnType<typeof createClient>, email: string): Promise<string | null> {
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) return null
    const u = data.users.find((x) => x.email?.toLowerCase() === email)
    if (u) return u.id
    if (data.users.length < 1000) return null
  }
  return null
}
