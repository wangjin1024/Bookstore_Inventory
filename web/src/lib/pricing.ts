import type { Currency } from './types'

// 与数据库 bookstore.unit_price / sgd_from_list 保持一致，只用于界面预览；最终金额以服务端计算为准。
//
// 定价：新币售价 = 人民币标价 × 内部新币转化率（按新币取整步长）
// 收款：用人民币付款时，应收人民币 = 新币应付 × 当日汇率，保留到分

/** 保留 2 位小数（先消除浮点误差） */
export const round2 = (n: number) => Math.round(Math.round(n * 10000) / 100) / 100

export function roundToStep(amount: number, step: number): number {
  return Number((Math.round(amount / step + 1e-9) * step).toFixed(2))
}

/** 人民币标价 → 新币售价 */
export function sgdFromList(listCny: number, factor: number, step: number): number {
  return roundToStep(Number(listCny) * Number(factor), step)
}

/** 新币金额按当日汇率换算成人民币（到分） */
export function sgdToCny(sgd: number, rate: number | null): number | null {
  if (rate === null || rate === undefined) return null
  return round2(Number(sgd) * Number(rate))
}

export function unitPrice(opts: {
  currency: Currency
  isMember: boolean
  priceSgd: number
  noMemberDiscount: boolean
  rate: number | null
  discount: number
  sgdStep: number
}): number | null {
  const { currency, isMember, priceSgd, noMemberDiscount, rate, discount, sgdStep } = opts
  const sgd = isMember && !noMemberDiscount ? roundToStep(Number(priceSgd) * discount, sgdStep) : Number(priceSgd)
  return currency === 'SGD' ? sgd : sgdToCny(sgd, rate)
}

export function feeCny(feeSgd: number, feeCnyFixed: number | null, rate: number | null): number | null {
  if (feeCnyFixed !== null && feeCnyFixed !== undefined) return Number(feeCnyFixed)
  return sgdToCny(feeSgd, rate)
}
