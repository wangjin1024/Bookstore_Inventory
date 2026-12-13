/** 按 ISBN 从公开书目数据自动填写书名 / 作者 / 出版社（Google Books，失败时试 Open Library）。找不到时返回 null。 */
export interface BookInfo { title: string; author: string | null; publisher: string | null }

export async function fetchBookInfo(isbn13: string): Promise<BookInfo | null> {
  try {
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
  } catch { /* 忽略，试下一个来源 */ }
  try {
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
  } catch { /* 忽略 */ }
  return null
}
