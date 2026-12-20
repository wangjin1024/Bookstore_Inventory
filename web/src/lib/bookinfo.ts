import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js'
import { supabase } from './supabase'

/**
 * 按 ISBN 从公开书目数据自动填写书名 / 作者 / 出版社。
 * 数据源：国家图书馆（经 Edge Function bookstore-isbn，免费）、Google Books、Open Library。
 * 中国大陆出版的书（978-7 开头）先查国图，其他书最后才查国图。
 * 每个数据源的结果都记在 trace 里，显示在页面上，便于判断哪一步出了问题。
 */
export interface BookInfo { title: string; author: string | null; publisher: string | null }

export interface BookInfoResult {
  info: BookInfo | null
  /** 实际填写用的数据源名称 */
  source: string | null
  /** 每个数据源的查询情况，例如「国图：未找到」 */
  trace: string[]
}

interface Source { name: string; run: (isbn13: string) => Promise<BookInfo | null> }

const NLC: Source = { name: '国图', run: fromNlc }
const GOOGLE: Source = { name: 'Google', run: fromGoogle }
const OPEN_LIBRARY: Source = { name: 'Open Library', run: fromOpenLibrary }

export async function fetchBookInfo(isbn13: string): Promise<BookInfoResult> {
  const sources = isbn13.startsWith('9787') ? [NLC, GOOGLE, OPEN_LIBRARY] : [GOOGLE, OPEN_LIBRARY, NLC]
  const trace: string[] = []
  for (const s of sources) {
    try {
      const info = await s.run(isbn13)
      if (info?.title) {
        trace.push(`${s.name}：找到`)
        return { info, source: s.name, trace }
      }
      trace.push(`${s.name}：未找到`)
    } catch (e) {
      trace.push(`${s.name}：${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { info: null, source: null, trace }
}

/** 中国国家图书馆：查询失败时抛出带原因的错误 */
async function fromNlc(isbn13: string): Promise<BookInfo | null> {
  const { data, error } = await supabase.functions.invoke('bookstore-isbn', { body: { isbn: isbn13 } })
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const res = error.context as Response
      if (res.status === 404) throw new Error('函数 bookstore-isbn 未部署（404）')
      const j = await res.json().catch(() => null)
      throw new Error(`函数返回 ${res.status}${j?.error ? `：${j.error}` : ''}`)
    }
    if (error instanceof FunctionsRelayError) throw new Error(`Supabase 转发失败：${error.message}`)
    if (error instanceof FunctionsFetchError) {
      throw new Error('连不上函数 bookstore-isbn（请确认已部署，且函数设置里已关闭 Verify JWT）')
    }
    throw new Error(error.message)
  }
  if (!data?.found) throw new Error(`未找到${data?.reason ? `（${data.reason}）` : ''}`)
  return { title: data.title, author: data.author ?? null, publisher: data.publisher ?? null }
}

async function fromGoogle(isbn13: string): Promise<BookInfo | null> {
  const key = (import.meta.env.VITE_GOOGLE_BOOKS_API_KEY as string | undefined)?.trim()
  const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn13}${key ? `&key=${encodeURIComponent(key)}` : ''}`)
  if (r.status === 429) throw new Error(key ? '查询次数超限（HTTP 429），请稍后再试' : '免费查询次数超限（HTTP 429），可配置 Google Books API key')
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const j = await r.json()
  const v = j.items?.[0]?.volumeInfo
  if (!v?.title) return null
  return {
    title: [v.title, v.subtitle].filter(Boolean).join('：'),
    author: v.authors?.join('、') ?? null,
    publisher: v.publisher ?? null,
  }
}

async function fromOpenLibrary(isbn13: string): Promise<BookInfo | null> {
  const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn13}&format=json&jscmd=data`)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const j = await r.json()
  const v = j[`ISBN:${isbn13}`]
  if (!v?.title) return null
  return {
    title: v.title,
    author: v.authors?.map((a: { name: string }) => a.name).join('、') ?? null,
    publisher: v.publishers?.[0]?.name ?? null,
  }
}
