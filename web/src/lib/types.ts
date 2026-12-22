// 与 supabase/migrations 中 bookstore schema 对应的类型（手写，只包含前端用到的字段）

export type Currency = 'SGD' | 'CNY'
export type StaffRole = 'super_admin' | 'owner' | 'staff'
export type RecordStatus = 'active' | 'disabled'
export type BookStatus = 'listed' | 'unlisted'
export type PaymentMethod = 'paynow' | 'bank_transfer' | 'wechat' | 'alipay' | 'cash' | 'other'
export type PaymentType =
  | 'sale'
  | 'membership_fee'
  | 'deposit_collect'
  | 'deposit_refund'
  | 'deposit_deduct'
export type LoanStatus = 'borrowed' | 'returned' | 'lost'
export type MemberState = 'active' | 'expired' | 'no_membership' | 'disabled'
/** 开店申请：待审核 / 已通过 / 已驳回 */
export type StoreApproval = 'pending' | 'approved' | 'rejected'

export interface Store {
  id: string
  name: string
  address: string | null
  phone: string | null
  timezone: string
  payment_info: string | null
  payment_qr_paths: string[]
  status: RecordStatus
  member_discount_rate: number
  sgd_rounding_step: number
  /** 内部新币转化率：新币售价 = 人民币标价 × 此值 */
  sgd_per_cny: number
  default_loan_days: number
  default_loan_limit: number
  default_deposit: number
  deposit_currency: Currency
  block_borrow_when_overdue: boolean
  approval_status: StoreApproval
  created_at: string
}

/** bookstore.my_store_application()：当前用户所属书店的申请状态 */
export interface MyStoreApplication {
  store_id: string
  store_name: string
  address: string | null
  phone: string | null
  application_note: string | null
  approval_status: StoreApproval
  store_status: RecordStatus
  review_note: string | null
  applied_at: string
  reviewed_at: string | null
  is_applicant: boolean
  disabled_at: string | null
  disabled_reason: string | null
}

/** bookstore.list_store_applications()：平台管理员审核 / 停用用，只含申请资料和启用状态 */
export interface StoreApplication {
  store_id: string
  store_name: string
  address: string | null
  phone: string | null
  application_note: string | null
  approval_status: StoreApproval
  review_note: string | null
  applied_at: string
  reviewed_at: string | null
  applicant_name: string | null
  applicant_email: string | null
  store_status: RecordStatus
  disabled_at: string | null
  disabled_reason: string | null
  /** 该店任意人员最近一次登录或打开系统的时间；从未使用过为 null */
  last_active_at: string | null
}

export interface Staff {
  id: string
  store_id: string | null
  name: string
  role: StaffRole
  status: RecordStatus
  must_change_password: boolean
  created_at: string
}

export interface ExchangeRate {
  id: string
  store_id: string
  rate_date: string
  sgd_to_cny: number
  entered_by: string | null
  entered_at: string
}

export interface MembershipPlan {
  id: string
  store_id: string
  name: string
  duration_months: number
  fee_sgd: number
  fee_cny: number | null
  active: boolean
}

export interface Book {
  id: string
  store_id: string
  isbn13: string
  title: string
  author: string | null
  publisher: string | null
  cost_price: number | null
  cost_currency: Currency
  price_sgd: number
  /** 人民币标价（定价用） */
  list_price_cny: number | null
  /** 新币价手动设定，不跟随标价 */
  price_sgd_manual: boolean
  no_member_discount: boolean
  deposit_override: number | null
  stock_qty: number
  on_loan_qty: number
  cover_path: string | null
  note: string | null
  status: BookStatus
  created_at: string
}

export interface BookPrice extends Book {
  available_qty: number
  fx_rate: number | null
  sgd_per_cny: number
  price_cny: number | null
  member_price_sgd: number
  member_price_cny: number | null
  deposit_amount: number
  deposit_currency: Currency
}

export interface Member {
  id: string
  store_id: string
  card_no: string
  name: string
  phone: string
  email: string | null
  joined_at: string
  expires_at: string | null
  status: RecordStatus
  loan_limit_override: number | null
  note: string | null
  created_at: string
}

export interface MemberOverview extends Member {
  member_state: MemberState
  loan_limit: number
  active_loans: number
  overdue_loans: number
  deposit_held: number
}

export interface Payment {
  id: string
  store_id: string
  payment_no: string
  type: PaymentType
  direction: 'in' | 'out'
  currency: Currency
  amount_due: number
  amount_received: number
  tip_amount: number
  method: PaymentMethod | null
  reference_no: string | null
  member_id: string | null
  fx_rate: number | null
  reconcile_status: 'unchecked' | 'confirmed' | 'questioned'
  voided: boolean
  void_reason: string | null
  note: string | null
  operator_id: string | null
  created_at: string
}

export interface PaymentProof {
  id: string
  payment_id: string
  storage_path: string
}

export interface Sale {
  id: string
  sale_no: string
  member_id: string | null
  currency: Currency
  total_amount: number
  payment_id: string | null
  status: 'completed' | 'voided'
  void_reason: string | null
  created_at: string
}

export interface LoanOverview {
  id: string
  store_id: string
  member_id: string
  book_id: string
  borrowed_at: string
  due_date: string
  returned_at: string | null
  status: LoanStatus
  deposit_amount: number
  deposit_currency: Currency
  deposit_deducted: number
  deduct_reason: string | null
  title: string
  isbn13: string
  member_name: string
  card_no: string
  member_phone: string
  is_overdue: boolean
  overdue_days: number
}

export interface StockMovement {
  id: string
  book_id: string
  type: 'receive' | 'sale' | 'void_return' | 'adjust' | 'lend' | 'return' | 'lost'
  stock_change: number
  loan_change: number
  reason: string | null
  ref_table: string | null
  ref_id: string | null
  operator_id: string | null
  created_at: string
}

export interface Membership {
  id: string
  member_id: string
  plan_id: string | null
  start_date: string
  end_date: string
  payment_id: string | null
  created_at: string
}

export interface DailySummaryRow {
  store_id: string
  day: string
  type: PaymentType
  direction: 'in' | 'out'
  currency: Currency
  method: PaymentMethod | null
  payment_count: number
  amount_due: number
  amount_received: number
  tip_amount: number
}
