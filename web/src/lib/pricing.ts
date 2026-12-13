import type { Currency } from './types'

// 与数据库 bookstore.unit_price 保持一致，只用于界面预览；最终金额以服务端计算为准。

/** 先按 4 位小数消除浮点误差，再向下取整 */
const floorSafe = (n: number) => Math.floor(Math.round(n * 10000) / 10000)

export function priceCny(priceSgd: number, override: number | null, rate: number | null): number | null {
  if (override !== null && override !== undefined) return Number(override)
  if (rate === null || rate === undefined) return null
  return floorSafe(Number(priceSgd) * Number(rate))
}

export function roundToStep(amount: number, step: number): number {
  return Number((Math.round(amount / step + 1e-9) * step).toFixed(2))
}

export function unitPrice(opts: {
  currency: Currency
  isMember: boolean
  priceSgd: number
  priceCnyOverride: number | null
  noMemberDiscount: boolean
  rate: number | null
  discount: number
  sgdStep: number
}): number | null {
  const { currency, isMember, priceSgd, priceCnyOverride, noMemberDiscount, rate, discount, sgdStep } = opts
  const useMember = isMember && !noMemberDiscount
  if (currency === 'SGD') {
    return useMember ? roundToStep(Number(priceSgd) * discount, sgdStep) : Number(priceSgd)
  }
  const cny = priceCny(priceSgd, priceCnyOverride, rate)
  if (cny === null) return null
  return useMember ? floorSafe(cny * discount) : cny
}

export function feeCny(feeSgd: number, feeCnyOverride: number | null, rate: number | null): number | null {
  return priceCny(feeSgd, feeCnyOverride, rate)
}
