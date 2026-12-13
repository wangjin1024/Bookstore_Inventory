import { supabase } from './supabase'
import { normalizeIsbn } from './isbn'
import type { BookPrice, MemberOverview } from './types'

export type LookupResult =
  | { kind: 'book'; book: BookPrice }
  | { kind: 'book-missing'; isbn: string }
  | { kind: 'members'; members: MemberOverview[] }
  | { kind: 'books'; books: BookPrice[] }
  | { kind: 'none'; code: string }

export async function findBookByIsbn(storeId: string, isbn: string): Promise<BookPrice | null> {
  const { data, error } = await supabase.from('book_prices').select('*')
    .eq('store_id', storeId).eq('isbn13', isbn).maybeSingle()
  if (error) throw error
  return data as BookPrice | null
}

/** PostgREST 的 or/ilike 过滤里逗号、括号、星号有特殊含义，搜索词先清掉 */
export const safeTerm = (s: string) => s.replace(/[,()*%\\:"]/g, ' ').trim()

/** 按卡号精确匹配，或按手机号片段匹配 */
export async function findMembers(storeId: string, code: string): Promise<MemberOverview[]> {
  const raw = code.trim()
  const card = raw.toUpperCase().replace(/[^A-Z0-9-]/g, '')
  const digits = raw.replace(/\D/g, '')
  const ors: string[] = []
  if (card) ors.push(`card_no.eq.${card}`)
  if (digits.length >= 4) ors.push(`phone.ilike.*${digits.slice(-8)}*`)
  if (ors.length === 0) return []
  const { data, error } = await supabase.from('member_overview').select('*')
    .eq('store_id', storeId).or(ors.join(',')).limit(10)
  if (error) throw error
  return (data ?? []) as MemberOverview[]
}

export async function searchBooks(storeId: string, q: string, limit = 12): Promise<BookPrice[]> {
  const t = safeTerm(q)
  if (!t) return []
  const { data, error } = await supabase.from('book_prices').select('*')
    .eq('store_id', storeId)
    .or(`title.ilike.*${t}*,author.ilike.*${t}*,isbn13.ilike.*${t}*`)
    .order('title').limit(limit)
  if (error) throw error
  return (data ?? []) as BookPrice[]
}

/**
 * 扫码 / 输入结果分类：
 * ISBN → 书；否则先按会员卡号 / 手机号找会员；allowTitle 时再按书名找书
 */
export async function lookupCode(storeId: string, code: string, opts: { allowTitle?: boolean } = {}): Promise<LookupResult> {
  const isbn = normalizeIsbn(code)
  if (isbn) {
    const book = await findBookByIsbn(storeId, isbn)
    return book ? { kind: 'book', book } : { kind: 'book-missing', isbn }
  }
  const members = await findMembers(storeId, code)
  if (members.length) return { kind: 'members', members }
  if (opts.allowTitle) {
    const books = await searchBooks(storeId, code)
    if (books.length === 1) return { kind: 'book', book: books[0] }
    if (books.length > 1) return { kind: 'books', books }
  }
  return { kind: 'none', code }
}

export const MEMBER_STATE_LABEL: Record<MemberOverview['member_state'], string> = {
  active: '有效',
  expired: '已过期',
  no_membership: '未开通',
  disabled: '已停用',
}
export const memberStateBadge = (s: MemberOverview['member_state']) =>
  s === 'active' ? 'ok' : s === 'expired' ? 'bad' : 'neutral'
