/** 与数据库 bookstore.normalize_isbn 一致：返回 ISBN-13，无效时返回 null */
export function normalizeIsbn(input: string): string | null {
  const s = input.toUpperCase().replace(/[^0-9X]/g, '')
  let core: string
  if (/^[0-9]{9}[0-9X]$/.test(s)) {
    let sum = 0
    for (let i = 0; i < 10; i++) sum += (s[i] === 'X' ? 10 : Number(s[i])) * (10 - i)
    if (sum % 11 !== 0) return null
    core = '978' + s.slice(0, 9)
  } else if (/^[0-9]{13}$/.test(s) && /^97[89]/.test(s)) {
    core = s.slice(0, 12)
  } else {
    return null
  }
  let sum = 0
  for (let i = 0; i < 12; i++) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3)
  const check = (10 - (sum % 10)) % 10
  if (s.length === 13 && Number(s[12]) !== check) return null
  return core + String(check)
}
