// Edge Function：bookstore-isbn
// 按 ISBN 从中国国家图书馆联机目录（opac.nlc.cn，免费、无需 key）查询书名 / 作者 / 出版社。
// 浏览器不能直接请求国图网站（跨域、且是 http），所以由本函数代查。
//
// 请求：POST { "isbn": "9787506365437" }，需带登录后的 Authorization（防止被当成公开代理）
// 返回：{ "found": true, "title": "...", "author": "...", "publisher": "...", "source": "nlc" }
//       或 { "found": false }
//
// 说明：国图没有公开 API，这里解析的是网页查询结果，网页改版时可能失效；失效时前端会自动
// 改用 Google Books / Open Library。请控制调用频率，只在录入新书时按需查询。
//
// 部署：控制台 Edge Functions → 新建函数 bookstore-isbn → 粘贴本文件 → Deploy → 关闭 Verify JWT
//      或 supabase functions deploy bookstore-isbn --no-verify-jwt

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const NLC_BASE = 'http://opac.nlc.cn/F'
const NLC_HEADERS = {
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
}

export interface NlcBook { title: string; author: string | null; publisher: string | null }

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" }

/** 去掉标签、解码常见实体、压缩空白 */
function cellText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
        return Number.isFinite(code) ? String.fromCodePoint(code) : m
      }
      return ENTITIES[e.toLowerCase()] ?? m
    })
    .replace(/ /g, ' ')
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}

/**
 * 解析国图记录详情页（表格 id="td"，每行两个 class="td1" 单元格：字段名 / 内容；
 * 字段名为空的行是上一字段的续行，例如多位著者）。
 */
export function parseNlcRecord(html: string): NlcBook | null {
  const table = html.match(/<table[^>]*id=["']?td["']?[^>]*>([\s\S]*?)<\/table>/i)
  if (!table) return null

  const fields: Record<string, string[]> = {}
  let prev = ''
  for (const row of table[1].match(/<tr[\s\S]*?<\/tr>/gi) ?? []) {
    const cells = [...row.matchAll(/<td[^>]*class=["']?td1["']?[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => cellText(m[1]))
    if (cells.length !== 2) continue
    const [label, value] = cells
    if (!label && !value) continue
    const key = label || prev
    if (!key) continue
    ;(fields[key] ??= []).push(value)
    prev = key
  }

  const first = (k: string) => fields[k]?.[0] ?? ''
  // 题名与责任：活着 [专著] / 余华著
  const titleResp = first('题名与责任')
  const title = titleResp.split(/\s*\[|\s+\/\s*|\s*\/\s+/)[0].trim()
  if (!title) return null

  // 著者：每行如「余华 著」；没有时从题名与责任的「/」后面取
  const authors = (fields['著者'] ?? [])
    .flatMap((v) => v.split('\n'))
    .map((a) => a.replace(/\s+(著|编著|编|主编|译|等著|撰|绘)\s*$/, '').replace(/\s*\d{4}-?(\d{4})?\s*$/, '').trim())
    .filter(Boolean)
  const respPart = titleResp.includes('/') ? titleResp.slice(titleResp.indexOf('/') + 1).trim() : ''
  const author = authors.length ? [...new Set(authors)].join('、') : respPart || null

  // 出版项：北京 : 作家出版社, 2012
  const pub = first('出版项')
  const publisher = pub.match(/:\s*([^,，:]+?)\s*[,，]/)?.[1]?.trim() ?? pub.match(/:\s*(.+)$/)?.[1]?.trim() ?? null

  return { title, author, publisher: publisher || null }
}

async function fetchText(url: string, signal: AbortSignal): Promise<string> {
  const r = await fetch(url, { headers: NLC_HEADERS, signal, redirect: 'follow' })
  if (!r.ok) throw new Error(`NLC HTTP ${r.status}`)
  return new TextDecoder('utf-8').decode(await r.arrayBuffer())
}

export async function lookupNlc(isbn13: string): Promise<NlcBook | null> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), 12000)
  try {
    // 先打开首页拿到会话地址（与常用插件的做法一致）；拿不到就直接用基础地址
    let base = NLC_BASE
    try {
      const home = await fetchText(NLC_BASE, ctl.signal)
      base = home.match(/http:\/\/opac\.nlc\.cn(?::80)?\/F\/[^\s?"'<>]+/)?.[0] ?? NLC_BASE
    } catch { /* 用基础地址 */ }
    const url = `${base}?func=find-b&find_code=ISB&request=${isbn13}&local_base=NLC01`
    return parseNlcRecord(await fetchText(url, ctl.signal))
  } finally {
    clearTimeout(timer)
  }
}

async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    // 只允许已登录用户调用
    const url = Deno.env.get('SUPABASE_URL')!
    const anon = Deno.env.get('SUPABASE_ANON_KEY')!
    const auth = req.headers.get('Authorization') ?? ''
    const me = await fetch(`${url}/auth/v1/user`, { headers: { Authorization: auth, apikey: anon } })
    if (!me.ok) return json({ error: '请先登录' }, 401)

    const body = await req.json().catch(() => ({}))
    const isbn = String(body.isbn ?? '').replace(/[^0-9]/g, '')
    if (!/^97[89]\d{10}$/.test(isbn)) return json({ error: 'ISBN 格式不正确' }, 400)

    const book = await lookupNlc(isbn)
    return json(book ? { found: true, ...book, source: 'nlc' } : { found: false })
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502)
  }
}

// deno-lint-ignore no-explicit-any
const D = (globalThis as any).Deno
if (D?.serve) D.serve(handler)
