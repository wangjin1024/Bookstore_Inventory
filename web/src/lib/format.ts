import type { Currency, PaymentMethod, PaymentType } from './types'

export const currencySymbol = (c: Currency) => (c === 'SGD' ? 'S$' : '¥')

/** 金额显示：新币两位小数；人民币整数时不显示小数 */
export function money(amount: number | null | undefined, currency: Currency): string {
  if (amount === null || amount === undefined || Number.isNaN(amount)) return '—'
  const n = Number(amount)
  const neg = n < 0
  const abs = Math.abs(n)
  const text =
    currency === 'CNY' && Number.isInteger(abs)
      ? abs.toLocaleString('zh-CN')
      : abs.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return `${neg ? '−' : ''}${currencySymbol(currency)}${text}`
}

export const METHOD_LABEL: Record<PaymentMethod, string> = {
  paynow: 'PayNow',
  bank_transfer: '银行转账',
  wechat: '微信',
  alipay: '支付宝',
  cash: '现金',
  other: '其他',
}
export const METHODS: PaymentMethod[] = ['paynow', 'bank_transfer', 'wechat', 'alipay', 'cash', 'other']

export const PAYMENT_TYPE_LABEL: Record<PaymentType, string> = {
  sale: '销售',
  membership_fee: '会费',
  deposit_collect: '押金收取',
  deposit_refund: '押金退还',
  deposit_deduct: '押金扣除',
}

/** 指定时区的今天，格式 YYYY-MM-DD */
export function todayIn(timezone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone }).format(new Date())
}

export function formatDate(d: string | null | undefined): string {
  if (!d) return '—'
  return d.slice(0, 10)
}

export function formatDateTime(ts: string | null | undefined, timezone = 'Asia/Singapore'): string {
  if (!ts) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts))
}

/** 带年份的日期时间，如 2026/12/18 14:20 */
export function formatDateTimeFull(ts: string | null | undefined, timezone = 'Asia/Singapore'): string {
  if (!ts) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts))
}

/** 距今多久：刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 4 个月前 / 1 年前 */
export function formatAgo(ts: string, now = Date.now()): string {
  const min = Math.max(0, Math.floor((now - Date.parse(ts)) / 60000))
  if (min < 1) return '刚刚'
  if (min < 60) return `${min} 分钟前`
  const hours = Math.floor(min / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days} 天前`
  if (days < 365) return `${Math.floor(days / 30)} 个月前`
  return `${Math.floor(days / 365)} 年前`
}

export function formatTime(ts: string, timezone = 'Asia/Singapore'): string {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(ts))
}

/** 把 YYYY-MM-DD 在指定时区的一整天换成 UTC 起止时间，用于按日期筛选 timestamptz */
export function dayRangeUtc(day: string, timezone: string): [string, string] {
  // 先估算再修正：找到该时区当天 00:00 对应的 UTC 时间
  const guess = new Date(`${day}T00:00:00Z`)
  const offsetMin = tzOffsetMinutes(guess, timezone)
  const start = new Date(guess.getTime() - offsetMin * 60000)
  const end = new Date(start.getTime() + 24 * 3600 * 1000)
  return [start.toISOString(), end.toISOString()]
}

function tzOffsetMinutes(date: Date, timezone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(date)
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value)
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'))
  return Math.round((asUtc - date.getTime()) / 60000)
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000)
}
