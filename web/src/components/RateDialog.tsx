import { useState } from 'react'
import { Modal, useToast, parseAmount } from './ui'
import { Icon } from './Icon'
import { useSession, useStore } from '../lib/session'
import { supabase } from '../lib/supabase'
import { sgdToCny } from '../lib/pricing'

export const GOOGLE_RATE_URL = 'https://www.google.com/search?q=SGD+to+CNY'

/** 每日开店录入今日汇率（店长） */
export function RateDialog({ onClose }: { onClose: () => void }) {
  const store = useStore()
  const { effectiveRate, effectiveRateDate, todayRate, refreshRate, today } = useSession()
  const toast = useToast()
  const [value, setValue] = useState(todayRate ? String(todayRate.sgd_to_cny) : '')
  const [saving, setSaving] = useState(false)
  const rate = parseAmount(value)

  const save = async () => {
    if (!rate || rate <= 0) return toast.error('请输入有效的汇率')
    if (effectiveRate && Math.abs(rate - effectiveRate) / effectiveRate > 0.1
        && !confirm(`新汇率 ${rate} 与上次的 ${effectiveRate} 相差超过 10%，确定吗？`)) return
    setSaving(true)
    const { error } = await supabase.rpc('set_today_rate', { p_store: store.id, p_sgd_to_cny: rate })
    setSaving(false)
    if (error) return toast.error(error)
    await refreshRate()
    toast.ok(`今日汇率已更新：1 新币 = ${rate} 人民币`)
    onClose()
  }

  return (
    <Modal title="录入今日汇率" onClose={onClose}>
      <div className="xs bold danger-text">每日开店 · {today}</div>
      {effectiveRate !== null && (
        <div className="banner" style={{ background: 'var(--bg)' }}>
          <span>{effectiveRateDate === today ? '今日已录入' : `上次（${effectiveRateDate}）`}：<b>1 新币 = {effectiveRate} 人民币</b></span>
        </div>
      )}
      <label className="field">今日汇率
        <div className="row">
          <span className="nowrap">1 新币 =</span>
          <input className="input strong" inputMode="decimal" autoFocus value={value}
            onChange={(e) => setValue(e.target.value)} placeholder="5.30" />
          <span className="nowrap">人民币</span>
        </div>
      </label>
      <a href={GOOGLE_RATE_URL} target="_blank" rel="noreferrer" className="row small bold" style={{ minHeight: 40 }}>
        打开 Google 汇率查看 <Icon name="external" size={16} />
      </a>
      {rate ? (
        <div className="small muted">换算预览（保留到分）：<span className="money" style={{ color: 'var(--ink)' }}>S$10.00 → ¥{sgdToCny(10, rate)?.toFixed(2)}</span></div>
      ) : null}
      <button type="button" className="btn lg block" disabled={saving} onClick={save}>
        {saving ? '保存中…' : '确认，今日生效'}
      </button>
      <div className="xs muted center">店员无权修改；未录入时沿用最近一天的汇率。当前书店：{store.name}</div>
    </Modal>
  )
}
