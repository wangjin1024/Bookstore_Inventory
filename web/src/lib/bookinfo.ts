import { supabase } from './supabase'

/**
 * 按 ISBN 从公开书目数据自动填写书名 / 作者 / 出版社。找不到时返回 null。
 * 数据源：国家图书馆（经 Edge Function bookstore-isbn，免费）、Google Books、Open Library。
 * 中国大陆出版的书（978-7 开头）先查国图，其他书最后才查国图。任何一个数据源失败都会跳过。
 */
export interface BookInfo { title: string; author: string | null; publisher: string | null }

type Source = (isbn13: string) => Promise<BookInfo | null>

export async function fetchBookInfo(isbn13: string): Promise<BookInfo | null> {
  const sources: Source[] = isbn13.startsWith('9787')
    ? [fromNlc, fromGoogle, fromOpenLibrary]
    : [fromGoogle, fromOpenLibrary, fromNlc]
  for (const source of sources) {
    try {
      const info = await source(isbn13)
      if (info?.title) return info
    } catch { /* 试下一个来源 */ }
  }
  return null
}

/** 中国国家图书馆（未部署函数或国图网页改版时直接跳过） */
async function fromNlc(isbn13: string): Promise<BookInfo | null> {
  const { data, error } = await supabase.functions.invoke('bookstore-isbn', { body: { isbn: isbn13 } })
  if (error || !data?.found) return null
  return { title: data.title, author: data.author ?? null, publisher: data.publisher ?? null }
}

async function fromGoogle(isbn13: string): Promise<BookInfo | null> {
  const r = await fetch(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn13}`)
  if (r.ok) {
    const j = await r.json()
    const v = j.items?.[0]?.volumeInfo
    if (v?.title) {
      return {
        title: [v.title, v.subtitle].filter(Boolean).join('：'),
        author: v.authors?.join('、') ?? null,
        publisher: v.publisher ?? null,
      }
    }
  }
  return null
}

async function fromOpenLibrary(isbn13: string): Promise<BookInfo | null> {
  const r = await fetch(`https://openlibrary.org/api/books?bibkeys=ISBN:${isbn13}&format=json&jscmd=data`)
  if (r.ok) {
    const j = await r.json()
    const v = j[`ISBN:${isbn13}`]
    if (v?.title) {
      return {
        title: v.title,
        author: v.authors?.map((a: { name: string }) => a.name).join('、') ?? null,
        publisher: v.publishers?.[0]?.name ?? null,
      }
    }
  }
  return null
}
