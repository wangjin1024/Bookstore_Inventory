import type { ReactNode } from 'react'
import { Modal } from './ui'
import { Icon } from './Icon'
import { MEMBER_STATE_LABEL, memberStateBadge } from '../lib/lookup'
import { formatDate, money } from '../lib/format'
import type { BookPrice, MemberOverview } from '../lib/types'

export function MemberBar({ member, onClear, detail }: {
  member: MemberOverview
  onClear?: () => void
  detail?: ReactNode
}) {
  const ok = member.member_state === 'active'
  return (
    <div className="banner" style={{ background: ok ? 'var(--green-soft)' : 'var(--brick-soft)', color: 'var(--ink)', flexWrap: 'nowrap' }}>
      <div className="row" style={{ flex: 1, minWidth: 0 }}>
        <div className="avatar">{member.name.slice(0, 1)}</div>
        <div style={{ minWidth: 0 }}>
          <div>
            <b>{member.name}</b> <span className="small muted">{member.card_no}</span>{' '}
            <span className={`badge ${memberStateBadge(member.member_state)}`}>{MEMBER_STATE_LABEL[member.member_state]}</span>
          </div>
          <div className="xs" style={{ color: 'var(--text-2)' }}>
            有效至 {formatDate(member.expires_at)}{detail ? <> · {detail}</> : null}
          </div>
        </div>
      </div>
      {onClear && (
        <button type="button" className="btn ghost icon-btn" aria-label="移除会员" onClick={onClear}><Icon name="close" /></button>
      )}
    </div>
  )
}

/** 手机号片段匹配到多位会员时选择 */
export function MemberChooser({ members, onPick, onClose }: {
  members: MemberOverview[]
  onPick: (m: MemberOverview) => void
  onClose: () => void
}) {
  return (
    <Modal title="选择会员" onClose={onClose}>
      <div className="list">
        {members.map((m) => (
          <button key={m.id} type="button" className="list-row list-link plain-btn" onClick={() => onPick(m)}>
            <span className="grow"><b>{m.name}</b> <span className="small muted">{m.card_no} · {m.phone}</span></span>
            <span className={`badge ${memberStateBadge(m.member_state)}`}>{MEMBER_STATE_LABEL[m.member_state]}</span>
          </button>
        ))}
      </div>
    </Modal>
  )
}

/** 按书名搜索到多本时选择 */
export function BookChooser({ books, onPick, onClose }: {
  books: BookPrice[]
  onPick: (b: BookPrice) => void
  onClose: () => void
}) {
  return (
    <Modal title="选择书籍" onClose={onClose}>
      <div className="list">
        {books.map((b) => (
          <button key={b.id} type="button" className="list-row list-link plain-btn" onClick={() => onPick(b)}>
            <span className="grow">
              <b>{b.title}</b>
              <div className="xs muted">{b.author ?? '—'} · {b.isbn13}</div>
            </span>
            <span className="right small">
              {money(b.price_sgd, 'SGD')}
              <div className="xs muted">可用 {b.available_qty}</div>
            </span>
          </button>
        ))}
      </div>
    </Modal>
  )
}
