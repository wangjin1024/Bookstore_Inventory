/** 把 Supabase / PostgREST 错误转成给店员看的中文提示 */
export function errorMessage(err: unknown): string {
  if (!err) return '未知错误'
  const e = err as { message?: string; code?: string; details?: string }
  const msg = e.message ?? String(err)
  if (/Invalid login credentials/i.test(msg)) return '账号或密码错误'
  if (/Email not confirmed/i.test(msg)) return '邮箱尚未确认：请先点击注册确认邮件里的链接，再回来登录'
  if (/User already registered/i.test(msg)) return '这个邮箱已经注册过，请直接登录'
  if (/Signups not allowed|signup is disabled/i.test(msg)) return '注册功能未开启：请在 Supabase 的 Authentication 设置中允许新用户注册'
  if (/Password should be at least/i.test(msg)) return '密码太短，请至少 8 位'
  if (/rate limit/i.test(msg)) return '操作太频繁（例如发送邮件次数过多），请稍后再试'
  if (/Invalid path specified in request URL/i.test(msg)) return 'Supabase 地址不正确：VITE_SUPABASE_URL 只填 https://xxxx.supabase.co，不要带 /rest/v1 等路径，改后重新部署'
  if (/Invalid API key|No API key/i.test(msg)) return 'Supabase 密钥不正确：请检查部署环境变量 VITE_SUPABASE_ANON_KEY 后重新部署'
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return '网络连接失败，请检查网络后重试'
  if (/row-level security|permission denied/i.test(msg)) return '没有权限执行此操作'
  if (e.code === '23505' || /duplicate key/i.test(msg)) {
    if (/isbn13/.test(msg + (e.details ?? ''))) return '本店已有这个 ISBN 的书'
    if (/card_no/.test(msg + (e.details ?? ''))) return '会员卡号已存在'
    if (/phone/.test(msg + (e.details ?? ''))) return '这个手机号已登记过会员'
    return '数据重复，已存在相同记录'
  }
  if (/schema must be one of|Invalid schema/i.test(msg)) {
    return '数据库尚未开放 bookstore schema，请在 Supabase 的 Data API 设置中添加'
  }
  return msg
}
