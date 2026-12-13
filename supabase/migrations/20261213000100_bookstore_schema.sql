-- 书店存货管理系统 · 表结构
-- 所有对象放在独立 schema `bookstore` 中，与同一 Supabase 项目里的其他应用隔离。
-- 对应 docs/PRD.md v0.3 第 5 节数据模型。

create schema if not exists bookstore;

-- ---------------------------------------------------------------------------
-- 枚举
-- ---------------------------------------------------------------------------
create type bookstore.currency as enum ('SGD', 'CNY');
create type bookstore.staff_role as enum ('super_admin', 'owner', 'staff');   -- 平台管理员 / 店长 / 店员
create type bookstore.record_status as enum ('active', 'disabled');
create type bookstore.book_status as enum ('listed', 'unlisted');             -- 上架 / 下架
create type bookstore.payment_method as enum ('paynow', 'bank_transfer', 'wechat', 'alipay', 'cash', 'other');
create type bookstore.payment_type as enum (
  'sale',            -- 销售收款
  'membership_fee',  -- 会费收款
  'deposit_collect', -- 押金收取
  'deposit_refund',  -- 押金退还
  'deposit_deduct'   -- 押金扣除（转收入）
);
create type bookstore.payment_direction as enum ('in', 'out');
create type bookstore.reconcile_status as enum ('unchecked', 'confirmed', 'questioned');
create type bookstore.stock_movement_type as enum (
  'receive',      -- 入库
  'sale',         -- 销售
  'void_return',  -- 作废回补
  'adjust',       -- 盘点/损坏/丢失等手动调整
  'lend',         -- 借出（在借数 +1）
  'return',       -- 归还（在借数 −1）
  'lost'          -- 借出后丢失（在借数 −1，库存 −1）
);
create type bookstore.sale_status as enum ('completed', 'voided');
create type bookstore.loan_status as enum ('borrowed', 'returned', 'lost');

-- ---------------------------------------------------------------------------
-- 书店（含业务设置）
-- ---------------------------------------------------------------------------
create table bookstore.stores (
  id                        uuid primary key default gen_random_uuid(),
  name                      text not null check (length(trim(name)) > 0),
  address                   text,
  phone                     text,
  logo_path                 text,
  timezone                  text not null default 'Asia/Singapore',
  payment_info              text,                       -- 收款方式说明（PayNow 号码等）
  payment_qr_paths          text[] not null default '{}',
  status                    bookstore.record_status not null default 'active',
  -- 价格设置
  member_discount_rate      numeric(4,3) not null default 1.000
                              check (member_discount_rate > 0 and member_discount_rate <= 1),
  sgd_rounding_step         numeric(4,2) not null default 0.01
                              check (sgd_rounding_step in (0.01, 0.05, 0.10)),
  -- 人民币一律向下取整到 1 元（PRD D11），不做成设置项
  -- 借阅设置
  default_loan_days         int not null default 14 check (default_loan_days between 1 and 365),
  default_loan_limit        int not null default 3 check (default_loan_limit between 1 and 100),
  default_deposit           numeric(12,2) not null default 0 check (default_deposit >= 0),
  deposit_currency          bookstore.currency not null default 'SGD',
  block_borrow_when_overdue boolean not null default true,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 管理员（与 auth.users 一一对应）
-- 同一 Supabase 项目的其他应用也共用 auth.users，只有在本表中且状态为 active
-- 的用户才能访问书店数据。
-- ---------------------------------------------------------------------------
create table bookstore.staff (
  id                    uuid primary key references auth.users (id) on delete cascade,
  store_id              uuid references bookstore.stores (id) on delete restrict,
  name                  text not null,
  role                  bookstore.staff_role not null default 'staff',
  status                bookstore.record_status not null default 'active',
  must_change_password  boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  -- 平台管理员不属于任何书店；店长、店员必须属于一家书店
  constraint staff_store_matches_role check (
    (role = 'super_admin' and store_id is null) or
    (role <> 'super_admin' and store_id is not null)
  )
);
create index staff_store_idx on bookstore.staff (store_id);

-- ---------------------------------------------------------------------------
-- 每日汇率（店长每天开店手动录入）
-- ---------------------------------------------------------------------------
create table bookstore.exchange_rates (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references bookstore.stores (id) on delete cascade,
  rate_date   date not null,
  sgd_to_cny  numeric(10,4) not null check (sgd_to_cny > 0),
  entered_by  uuid references bookstore.staff (id),
  entered_at  timestamptz not null default now(),
  unique (store_id, rate_date)
);

-- ---------------------------------------------------------------------------
-- 会费方案
-- ---------------------------------------------------------------------------
create table bookstore.membership_plans (
  id               uuid primary key default gen_random_uuid(),
  store_id         uuid not null references bookstore.stores (id) on delete cascade,
  name             text not null,
  duration_months  int not null check (duration_months between 1 and 120),
  fee_sgd          numeric(12,2) not null check (fee_sgd >= 0),
  fee_cny          numeric(12,2) check (fee_cny >= 0),   -- 为空 = 按当日汇率换算并向下取整
  active           boolean not null default true,
  created_at       timestamptz not null default now()
);
create index membership_plans_store_idx on bookstore.membership_plans (store_id);

-- ---------------------------------------------------------------------------
-- 书籍
-- ---------------------------------------------------------------------------
create table bookstore.books (
  id                   uuid primary key default gen_random_uuid(),
  store_id             uuid not null references bookstore.stores (id) on delete cascade,
  isbn13               text not null check (isbn13 ~ '^97[89][0-9]{10}$'),
  title                text not null check (length(trim(title)) > 0),
  author               text,
  publisher            text,
  cost_price           numeric(12,2) check (cost_price >= 0),
  cost_currency        bookstore.currency not null default 'SGD',
  price_sgd            numeric(12,2) not null check (price_sgd >= 0),
  price_cny_override   numeric(12,2) check (price_cny_override >= 0),  -- 为空 = 自动换算
  no_member_discount   boolean not null default false,
  deposit_override     numeric(12,2) check (deposit_override >= 0),    -- 为空 = 书店默认押金
  stock_qty            int not null default 0 check (stock_qty >= 0),  -- 在店实体总数（含借出）
  on_loan_qty          int not null default 0 check (on_loan_qty >= 0),
  cover_path           text,
  note                 text,
  status               bookstore.book_status not null default 'listed',
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (store_id, isbn13),
  constraint books_on_loan_within_stock check (on_loan_qty <= stock_qty)
);
create index books_store_title_idx on bookstore.books (store_id, title);

-- ---------------------------------------------------------------------------
-- 会员
-- ---------------------------------------------------------------------------
create table bookstore.members (
  id                   uuid primary key default gen_random_uuid(),
  store_id             uuid not null references bookstore.stores (id) on delete cascade,
  card_no              text not null,      -- 可沿用实体卡号；留空时由触发器生成 M000001
  name                 text not null,
  phone                text not null,
  email                text,
  joined_at            date not null default current_date,
  expires_at           date,               -- 首次缴会费后才有；为空表示尚未开通
  status               bookstore.record_status not null default 'active',
  loan_limit_override  int check (loan_limit_override between 1 and 100),
  note                 text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (store_id, card_no),
  unique (store_id, phone)
);
create index members_store_name_idx on bookstore.members (store_id, name);

-- ---------------------------------------------------------------------------
-- 收款记录（销售、会费、押金收/退/扣统一记账）
-- ---------------------------------------------------------------------------
create table bookstore.payments (
  id               uuid primary key default gen_random_uuid(),
  store_id         uuid not null references bookstore.stores (id) on delete cascade,
  payment_no       text not null,
  type             bookstore.payment_type not null,
  direction        bookstore.payment_direction not null,
  currency         bookstore.currency not null,
  amount_due       numeric(12,2) not null check (amount_due >= 0),
  amount_received  numeric(12,2) not null check (amount_received >= 0),
  tip_amount       numeric(12,2) generated always as (greatest(amount_received - amount_due, 0)) stored,
  method           bookstore.payment_method,           -- 押金扣除为内部转账，无收款方式
  reference_no     text,
  member_id        uuid references bookstore.members (id),
  fx_rate          numeric(10,4),                       -- 记账时的汇率快照
  reconcile_status bookstore.reconcile_status not null default 'unchecked',
  voided           boolean not null default false,
  void_reason      text,
  note             text,
  operator_id      uuid references bookstore.staff (id),
  created_at       timestamptz not null default now(),
  unique (store_id, payment_no),
  constraint payments_received_covers_due check (
    direction = 'out' or amount_received >= amount_due
  ),
  constraint payments_method_required check (
    type = 'deposit_deduct' or method is not null
  )
);
create index payments_store_created_idx on bookstore.payments (store_id, created_at desc);
create index payments_member_idx on bookstore.payments (member_id);

create table bookstore.payment_proofs (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references bookstore.stores (id) on delete cascade,
  payment_id    uuid not null references bookstore.payments (id) on delete cascade,
  storage_path  text not null,     -- 存储桶 bookstore-receipts 内的路径：<store_id>/...
  uploaded_at   timestamptz not null default now()
);
create index payment_proofs_payment_idx on bookstore.payment_proofs (payment_id);

-- ---------------------------------------------------------------------------
-- 开卡 / 续期记录
-- ---------------------------------------------------------------------------
create table bookstore.memberships (
  id           uuid primary key default gen_random_uuid(),
  store_id     uuid not null references bookstore.stores (id) on delete cascade,
  member_id    uuid not null references bookstore.members (id) on delete cascade,
  plan_id      uuid references bookstore.membership_plans (id),
  start_date   date not null,
  end_date     date not null,
  payment_id   uuid references bookstore.payments (id),
  operator_id  uuid references bookstore.staff (id),
  created_at   timestamptz not null default now(),
  check (end_date >= start_date)
);
create index memberships_member_idx on bookstore.memberships (member_id);

-- ---------------------------------------------------------------------------
-- 销售单
-- ---------------------------------------------------------------------------
create table bookstore.sales (
  id                      uuid primary key default gen_random_uuid(),
  store_id                uuid not null references bookstore.stores (id) on delete cascade,
  sale_no                 text not null,
  member_id               uuid references bookstore.members (id),
  currency                bookstore.currency not null,
  fx_rate_snapshot        numeric(10,4),
  discount_rate_snapshot  numeric(4,3),
  total_amount            numeric(12,2) not null check (total_amount >= 0),
  payment_id              uuid references bookstore.payments (id),
  status                  bookstore.sale_status not null default 'completed',
  void_reason             text,
  voided_by               uuid references bookstore.staff (id),
  voided_at               timestamptz,
  operator_id             uuid references bookstore.staff (id),
  created_at              timestamptz not null default now(),
  unique (store_id, sale_no)
);
create index sales_store_created_idx on bookstore.sales (store_id, created_at desc);

create table bookstore.sale_items (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references bookstore.stores (id) on delete cascade,
  sale_id     uuid not null references bookstore.sales (id) on delete cascade,
  book_id     uuid not null references bookstore.books (id),
  qty         int not null check (qty > 0),
  unit_price  numeric(12,2) not null check (unit_price >= 0),  -- 成交单价快照
  is_member_price boolean not null default false
);
create index sale_items_sale_idx on bookstore.sale_items (sale_id);

-- ---------------------------------------------------------------------------
-- 借阅
-- ---------------------------------------------------------------------------
create table bookstore.loans (
  id                  uuid primary key default gen_random_uuid(),
  store_id            uuid not null references bookstore.stores (id) on delete cascade,
  member_id           uuid not null references bookstore.members (id),
  book_id             uuid not null references bookstore.books (id),
  borrowed_at         timestamptz not null default now(),
  due_date            date not null,
  returned_at         timestamptz,
  status              bookstore.loan_status not null default 'borrowed',
  deposit_amount      numeric(12,2) not null default 0 check (deposit_amount >= 0),
  deposit_currency    bookstore.currency not null,
  deposit_deducted    numeric(12,2) not null default 0 check (deposit_deducted >= 0),
  deduct_reason       text,
  deposit_payment_id  uuid references bookstore.payments (id),
  lend_operator_id    uuid references bookstore.staff (id),
  return_operator_id  uuid references bookstore.staff (id),
  check (deposit_deducted <= deposit_amount)
);
create index loans_store_status_idx on bookstore.loans (store_id, status, due_date);
create index loans_member_status_idx on bookstore.loans (member_id, status);
create index loans_book_status_idx on bookstore.loans (book_id, status);

-- ---------------------------------------------------------------------------
-- 库存变动
-- ---------------------------------------------------------------------------
create table bookstore.stock_movements (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references bookstore.stores (id) on delete cascade,
  book_id       uuid not null references bookstore.books (id),
  type          bookstore.stock_movement_type not null,
  stock_change  int not null default 0,     -- 库存数量变化
  loan_change   int not null default 0,     -- 在借数变化
  reason        text,
  ref_table     text,
  ref_id        uuid,
  operator_id   uuid references bookstore.staff (id),
  created_at    timestamptz not null default now()
);
create index stock_movements_book_idx on bookstore.stock_movements (book_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 单号计数器（S20261213-0001 等）
-- ---------------------------------------------------------------------------
create table bookstore.doc_counters (
  store_id  uuid not null references bookstore.stores (id) on delete cascade,
  prefix    text not null,
  day       date not null,   -- 会员卡号计数用固定日期 1970-01-01
  last_no   int not null default 0,
  primary key (store_id, prefix, day)
);
