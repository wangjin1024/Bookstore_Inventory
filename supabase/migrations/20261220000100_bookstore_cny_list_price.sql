-- 书店存货管理系统 · 人民币标价 + 内部新币转化率 + 按当日汇率收人民币（PRD v0.6 · D21）
--
-- 新的计价方式：
--   1. 定价：店长录入「人民币标价」，书店设一个「内部新币转化率」（默认 0.5）
--      新币售价 = 人民币标价 × 内部新币转化率，按书店的新币取整步长取整
--      例：标价 ¥20 × 0.5 = S$10.00
--      个别书可以勾选「手动设定新币价」，不跟随转化率
--   2. 结账：新币价是唯一的售价；用人民币付款（微信、支付宝等）时
--      应收人民币 = 新币应付 × 当日汇率，保留到分（不再向下取整到元）
--      例：S$10.00 × 5.01 = ¥50.10
--      人民币会员价 = 新币会员价 × 当日汇率
--   3. 取消每本书单独的「人民币售价」，统一按当日汇率换算
--
-- 本文件可以重复执行。

-- ---------------------------------------------------------------------------
-- 1. 新字段
-- ---------------------------------------------------------------------------
alter table bookstore.stores
  add column if not exists sgd_per_cny numeric(6,4) not null default 0.5;
alter table bookstore.stores drop constraint if exists stores_sgd_per_cny_check;
alter table bookstore.stores
  add constraint stores_sgd_per_cny_check check (sgd_per_cny > 0 and sgd_per_cny <= 10);
comment on column bookstore.stores.sgd_per_cny is '内部新币转化率：新币售价 = 人民币标价 × 此值';

alter table bookstore.books
  add column if not exists list_price_cny numeric(12,2),
  add column if not exists price_sgd_manual boolean not null default false;
alter table bookstore.books drop constraint if exists books_list_price_cny_check;
alter table bookstore.books
  add constraint books_list_price_cny_check check (list_price_cny >= 0);
comment on column bookstore.books.list_price_cny is '人民币标价（定价用，实际收人民币按当日汇率换算）';
comment on column bookstore.books.price_sgd_manual is '为 true 时新币售价手动设定，不跟随人民币标价和转化率';

-- 取消每本书单独的人民币售价
update bookstore.books set price_cny_override = null where price_cny_override is not null;
alter table bookstore.books drop constraint if exists books_no_cny_override;
alter table bookstore.books
  add constraint books_no_cny_override check (price_cny_override is null);

grant update (sgd_per_cny) on bookstore.stores to authenticated;
grant update (list_price_cny, price_sgd_manual) on bookstore.books to authenticated;

-- ---------------------------------------------------------------------------
-- 2. 计价函数（签名不变，旧的 p_override 参数不再使用）
-- ---------------------------------------------------------------------------
create or replace function bookstore.price_cny(p_price_sgd numeric, p_override numeric, p_rate numeric)
returns numeric
language sql immutable
as $$
  select round(p_price_sgd * p_rate, 2)
$$;

create or replace function bookstore.unit_price(
  p_currency bookstore.currency,
  p_is_member boolean,
  p_price_sgd numeric,
  p_price_cny_override numeric,
  p_no_member_discount boolean,
  p_rate numeric,
  p_discount numeric,
  p_sgd_step numeric
)
returns numeric
language sql immutable
as $$
  with sgd as (
    select case
      when p_is_member and not p_no_member_discount
        then bookstore.round_to_step(p_price_sgd * p_discount, p_sgd_step)
      else p_price_sgd
    end as v
  )
  select case when p_currency = 'SGD' then sgd.v else round(sgd.v * p_rate, 2) end
  from sgd
$$;

create or replace function bookstore.sgd_from_list(p_list_cny numeric, p_factor numeric, p_step numeric)
returns numeric
language sql immutable
as $$
  select bookstore.round_to_step(p_list_cny * p_factor, p_step)
$$;

-- ---------------------------------------------------------------------------
-- 3. 新币售价自动跟随人民币标价
-- ---------------------------------------------------------------------------
-- 店员不能改价格：加上新的两个价格字段
create or replace function bookstore.tg_books_guard()
returns trigger language plpgsql as $$
begin
  new.isbn13 := bookstore.normalize_isbn(new.isbn13);
  if tg_op = 'UPDATE'
     and not bookstore.is_trusted_context()
     and bookstore.my_staff_role() = 'staff'
     and (new.price_sgd          is distinct from old.price_sgd
       or new.list_price_cny     is distinct from old.list_price_cny
       or new.price_sgd_manual   is distinct from old.price_sgd_manual
       or new.price_cny_override is distinct from old.price_cny_override
       or new.no_member_discount is distinct from old.no_member_discount
       or new.cost_price         is distinct from old.cost_price
       or new.deposit_override   is distinct from old.deposit_override) then
    raise exception '店员不能修改价格，请联系店长' using errcode = '42501';
  end if;
  return new;
end $$;

-- 触发器名排在 books_guard 之后执行
create or replace function bookstore.tg_books_price()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_store bookstore.stores;
begin
  if new.list_price_cny is not null and not new.price_sgd_manual then
    select * into v_store from bookstore.stores where id = new.store_id;
    new.price_sgd := bookstore.sgd_from_list(new.list_price_cny, v_store.sgd_per_cny,
                                             v_store.sgd_rounding_step);
  end if;
  return new;
end $$;
drop trigger if exists books_price on bookstore.books;
create trigger books_price before insert or update on bookstore.books
  for each row execute function bookstore.tg_books_price();

-- 店长修改转化率或取整步长时，重新计算所有跟随标价的书
create or replace function bookstore.tg_stores_reprice()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update bookstore.books b
     set price_sgd = bookstore.sgd_from_list(b.list_price_cny, new.sgd_per_cny, new.sgd_rounding_step)
   where b.store_id = new.id
     and b.list_price_cny is not null
     and not b.price_sgd_manual
     and b.price_sgd is distinct from
         bookstore.sgd_from_list(b.list_price_cny, new.sgd_per_cny, new.sgd_rounding_step);
  return null;
end $$;
drop trigger if exists stores_reprice on bookstore.stores;
create trigger stores_reprice after update of sgd_per_cny, sgd_rounding_step on bookstore.stores
  for each row
  when (new.sgd_per_cny is distinct from old.sgd_per_cny
     or new.sgd_rounding_step is distinct from old.sgd_rounding_step)
  execute function bookstore.tg_stores_reprice();

-- ---------------------------------------------------------------------------
-- 4. 书籍计价视图：加入人民币标价，人民币价按当日汇率换算到分
-- ---------------------------------------------------------------------------
drop view if exists bookstore.book_prices;
create view bookstore.book_prices
with (security_invoker = true) as
select
  b.*,
  b.stock_qty - b.on_loan_qty                                   as available_qty,
  fx.rate                                                       as fx_rate,
  s.sgd_per_cny                                                 as sgd_per_cny,
  bookstore.price_cny(b.price_sgd, null, fx.rate)               as price_cny,
  bookstore.unit_price('SGD', true, b.price_sgd, null, b.no_member_discount,
                       fx.rate, s.member_discount_rate, s.sgd_rounding_step) as member_price_sgd,
  bookstore.unit_price('CNY', true, b.price_sgd, null, b.no_member_discount,
                       fx.rate, s.member_discount_rate, s.sgd_rounding_step) as member_price_cny,
  coalesce(b.deposit_override, s.default_deposit)               as deposit_amount,
  s.deposit_currency
from bookstore.books b
join bookstore.stores s on s.id = b.store_id
cross join lateral (select bookstore.current_rate(b.store_id) as rate) fx;

grant select on bookstore.book_prices to authenticated;
grant select on bookstore.book_prices to service_role;

-- ---------------------------------------------------------------------------
-- 5. 会费：人民币按当日汇率换算到分（方案里写了固定人民币会费的仍按方案）
-- ---------------------------------------------------------------------------
create or replace function bookstore.purchase_membership(
  p_member uuid,
  p_plan uuid,
  p_currency bookstore.currency,
  p_method bookstore.payment_method,
  p_amount_received numeric default null,
  p_reference_no text default null,
  p_proof_paths text[] default '{}'
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_member   bookstore.members;
  v_plan     bookstore.membership_plans;
  v_today    date;
  v_start    date;
  v_end      date;
  v_rate     numeric;
  v_fee      numeric;
  v_no       text;
  v_payment  uuid;
  v_ms_id    uuid;
  v_received numeric;
begin
  perform bookstore._mark_trusted();
  select * into v_member from bookstore.members where id = p_member for update;
  perform bookstore._assert_access(v_member.store_id);
  if v_member.status = 'disabled' then
    raise exception '会员已停用' using errcode = '22023';
  end if;

  select * into v_plan from bookstore.membership_plans
   where id = p_plan and store_id = v_member.store_id and active;
  if not found then
    raise exception '会费方案不存在或已停用' using errcode = '22023';
  end if;

  v_today := bookstore.store_today(v_member.store_id);
  v_start := case when v_member.expires_at >= v_today then v_member.expires_at + 1 else v_today end;
  v_end   := (v_start + make_interval(months => v_plan.duration_months))::date - 1;

  v_rate := bookstore.current_rate(v_member.store_id);
  if p_currency = 'SGD' then
    v_fee := v_plan.fee_sgd;
  else
    if v_plan.fee_cny is null and v_rate is null then
      raise exception '尚未录入汇率，无法用人民币收会费' using errcode = '22023';
    end if;
    v_fee := coalesce(v_plan.fee_cny, round(v_plan.fee_sgd * v_rate, 2));
  end if;

  v_received := coalesce(p_amount_received, v_fee);
  v_no := bookstore._next_doc_no(v_member.store_id, 'F');
  v_payment := bookstore._insert_payment(v_member.store_id, v_no, 'membership_fee', 'in', p_currency,
    v_fee, v_received, p_method, p_reference_no, p_member, v_rate, p_proof_paths);

  insert into bookstore.memberships (store_id, member_id, plan_id, start_date, end_date, payment_id, operator_id)
  values (v_member.store_id, p_member, p_plan, v_start, v_end, v_payment, auth.uid())
  returning id into v_ms_id;

  update bookstore.members set expires_at = v_end where id = p_member;

  return jsonb_build_object(
    'membership_id', v_ms_id,
    'payment_no', v_no,
    'start_date', v_start,
    'end_date', v_end,
    'currency', p_currency,
    'fee', v_fee,
    'tip', greatest(v_received - v_fee, 0)
  );
end $$;
