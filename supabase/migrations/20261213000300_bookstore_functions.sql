-- 书店存货管理系统 · 计价视图与业务 RPC
--
-- 计价规则（PRD v0.3）：
--   人民币售价 = 手动定价，否则 floor(新币售价 × 当日汇率)            —— 向下取整到 1 元
--   新币会员价 = round(新币售价 × 折扣率, 取整步长)                    —— 步长 0.01/0.05/0.10
--   人民币会员价 = floor(人民币售价 × 折扣率)
--   标记"不参与会员折扣"的书，会员价 = 原价
--   当日未录入汇率时，沿用最近一天的汇率
--
-- 所有 RPC 都是 security definer：在函数内部先校验调用者权限，再完成整笔业务，
-- 库存扣减使用带条件的 UPDATE，防止并发超卖、超借。

-- ---------------------------------------------------------------------------
-- 计价辅助函数
-- ---------------------------------------------------------------------------
create or replace function bookstore.current_rate(p_store uuid)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select r.sgd_to_cny
  from bookstore.exchange_rates r
  where r.store_id = p_store
    and r.rate_date <= bookstore.store_today(p_store)
    and (bookstore.is_trusted_context() or bookstore.can_access_store(p_store))
  order by r.rate_date desc
  limit 1
$$;

create or replace function bookstore.round_to_step(p_amount numeric, p_step numeric)
returns numeric
language sql immutable
as $$
  select round(round(p_amount / p_step) * p_step, 2)
$$;

create or replace function bookstore.price_cny(p_price_sgd numeric, p_override numeric, p_rate numeric)
returns numeric
language sql immutable
as $$
  select coalesce(p_override, floor(p_price_sgd * p_rate))
$$;

-- 单本书在指定币种、会员身份下的成交单价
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
  select case
    when p_currency = 'SGD' and p_is_member and not p_no_member_discount
      then bookstore.round_to_step(p_price_sgd * p_discount, p_sgd_step)
    when p_currency = 'SGD'
      then p_price_sgd
    when p_is_member and not p_no_member_discount
      then floor(bookstore.price_cny(p_price_sgd, p_price_cny_override, p_rate) * p_discount)
    else bookstore.price_cny(p_price_sgd, p_price_cny_override, p_rate)
  end
$$;

-- ---------------------------------------------------------------------------
-- 视图（security_invoker：按调用者的 RLS 过滤）
-- ---------------------------------------------------------------------------

-- 书籍 + 实时计价 + 可用数
create or replace view bookstore.book_prices
with (security_invoker = true) as
select
  b.*,
  b.stock_qty - b.on_loan_qty                                   as available_qty,
  fx.rate                                                       as fx_rate,
  b.price_cny_override is not null                              as price_cny_is_manual,
  bookstore.price_cny(b.price_sgd, b.price_cny_override, fx.rate) as price_cny,
  bookstore.unit_price('SGD', true, b.price_sgd, b.price_cny_override, b.no_member_discount,
                       fx.rate, s.member_discount_rate, s.sgd_rounding_step) as member_price_sgd,
  bookstore.unit_price('CNY', true, b.price_sgd, b.price_cny_override, b.no_member_discount,
                       fx.rate, s.member_discount_rate, s.sgd_rounding_step) as member_price_cny,
  coalesce(b.deposit_override, s.default_deposit)               as deposit_amount,
  s.deposit_currency
from bookstore.books b
join bookstore.stores s on s.id = b.store_id
cross join lateral (select bookstore.current_rate(b.store_id) as rate) fx;

-- 会员 + 状态 + 借阅情况
create or replace view bookstore.member_overview
with (security_invoker = true) as
select
  m.*,
  case
    when m.status = 'disabled' then 'disabled'
    when m.expires_at is null then 'no_membership'
    when m.expires_at < bookstore.store_today(m.store_id) then 'expired'
    else 'active'
  end                                                   as member_state,
  coalesce(m.loan_limit_override, s.default_loan_limit) as loan_limit,
  coalesce(l.active_loans, 0)                           as active_loans,
  coalesce(l.overdue_loans, 0)                          as overdue_loans,
  coalesce(l.deposit_held, 0)                           as deposit_held
from bookstore.members m
join bookstore.stores s on s.id = m.store_id
left join lateral (
  select
    count(*)                                                          as active_loans,
    count(*) filter (where lo.due_date < bookstore.store_today(lo.store_id)) as overdue_loans,
    sum(lo.deposit_amount)                                            as deposit_held
  from bookstore.loans lo
  where lo.member_id = m.id and lo.status = 'borrowed'
) l on true;

-- 借阅 + 逾期天数
create or replace view bookstore.loan_overview
with (security_invoker = true) as
select
  lo.*,
  b.title, b.isbn13,
  m.name as member_name, m.card_no, m.phone as member_phone,
  lo.status = 'borrowed' and lo.due_date < bookstore.store_today(lo.store_id) as is_overdue,
  case when lo.status = 'borrowed'
       then greatest(bookstore.store_today(lo.store_id) - lo.due_date, 0)
       else 0 end as overdue_days
from bookstore.loans lo
join bookstore.books b   on b.id = lo.book_id
join bookstore.members m on m.id = lo.member_id;

-- 每日汇总（按书店当地日期、类型、币种、收款方式；不含已作废）
create or replace view bookstore.daily_payment_summary
with (security_invoker = true) as
select
  p.store_id,
  (p.created_at at time zone s.timezone)::date as day,
  p.type,
  p.direction,
  p.currency,
  p.method,
  count(*)               as payment_count,
  sum(p.amount_due)      as amount_due,
  sum(p.amount_received) as amount_received,
  sum(p.tip_amount)      as tip_amount
from bookstore.payments p
join bookstore.stores s on s.id = p.store_id
where not p.voided
group by 1, 2, 3, 4, 5, 6;

grant select on bookstore.book_prices, bookstore.member_overview,
  bookstore.loan_overview, bookstore.daily_payment_summary to authenticated;

-- ---------------------------------------------------------------------------
-- 内部辅助
-- ---------------------------------------------------------------------------

-- 校验调用者可以操作该书店；p_owner_only 为 true 时要求店长
create or replace function bookstore._assert_access(p_store uuid, p_owner_only boolean default false)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_store is null or not bookstore.can_access_store(p_store) then
    raise exception '无权访问该书店' using errcode = '42501';
  end if;
  if p_owner_only and not bookstore.is_store_owner(p_store) then
    raise exception '只有店长可以执行此操作' using errcode = '42501';
  end if;
end $$;

-- 写一条收款记录及其凭据
create or replace function bookstore._insert_payment(
  p_store uuid,
  p_payment_no text,
  p_type bookstore.payment_type,
  p_direction bookstore.payment_direction,
  p_currency bookstore.currency,
  p_amount_due numeric,
  p_amount_received numeric,
  p_method bookstore.payment_method,
  p_reference_no text,
  p_member uuid,
  p_fx_rate numeric,
  p_proof_paths text[]
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id   uuid;
  v_path text;
begin
  if p_type <> 'deposit_deduct' and p_method is null then
    raise exception '请选择收款方式' using errcode = '22023';
  end if;
  if p_direction = 'in' and p_amount_received < p_amount_due then
    raise exception '实收金额不能少于应收金额' using errcode = '22023';
  end if;
  -- 非现金收款必须上传凭据（PRD P-5）；退款与押金扣除不强制
  if p_direction = 'in' and p_type <> 'deposit_deduct' and p_method <> 'cash'
     and coalesce(array_length(p_proof_paths, 1), 0) = 0 then
    raise exception '非现金收款请上传收款凭据' using errcode = '22023';
  end if;

  insert into bookstore.payments (store_id, payment_no, type, direction, currency, amount_due,
    amount_received, method, reference_no, member_id, fx_rate, operator_id)
  values (p_store, p_payment_no, p_type, p_direction, p_currency, p_amount_due,
    p_amount_received, p_method, nullif(trim(p_reference_no), ''), p_member, p_fx_rate, auth.uid())
  returning id into v_id;

  foreach v_path in array coalesce(p_proof_paths, '{}') loop
    if v_path is null or split_part(v_path, '/', 1) <> p_store::text then
      raise exception '凭据路径必须以书店 ID 开头：%', v_path using errcode = '22023';
    end if;
    insert into bookstore.payment_proofs (store_id, payment_id, storage_path)
    values (p_store, v_id, v_path);
  end loop;
  return v_id;
end $$;

-- 会员当前是否有效（未停用且今天不晚于有效期）
create or replace function bookstore._member_is_valid(p_member bookstore.members)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_member.status = 'active'
     and p_member.expires_at is not null
     and p_member.expires_at >= bookstore.store_today(p_member.store_id)
$$;

-- ---------------------------------------------------------------------------
-- RPC：录入今日汇率（店长）
-- ---------------------------------------------------------------------------
create or replace function bookstore.set_today_rate(p_store uuid, p_sgd_to_cny numeric)
returns bookstore.exchange_rates
language plpgsql security definer set search_path = ''
as $$
declare
  v_row bookstore.exchange_rates;
begin
  perform bookstore._mark_trusted();
  perform bookstore._assert_access(p_store, true);
  if p_sgd_to_cny is null or p_sgd_to_cny <= 0 then
    raise exception '汇率必须大于 0' using errcode = '22023';
  end if;
  insert into bookstore.exchange_rates as r (store_id, rate_date, sgd_to_cny, entered_by)
  values (p_store, bookstore.store_today(p_store), p_sgd_to_cny, auth.uid())
  on conflict (store_id, rate_date) do update
    set sgd_to_cny = excluded.sgd_to_cny, entered_by = excluded.entered_by, entered_at = now()
  returning * into v_row;
  return v_row;
end $$;

-- ---------------------------------------------------------------------------
-- RPC：入库 / 库存调整
-- ---------------------------------------------------------------------------
create or replace function bookstore.receive_stock(
  p_book uuid, p_qty int, p_cost_price numeric default null, p_note text default null
)
returns bookstore.books
language plpgsql security definer set search_path = ''
as $$
declare
  v_book bookstore.books;
begin
  perform bookstore._mark_trusted();
  select * into v_book from bookstore.books where id = p_book;
  perform bookstore._assert_access(v_book.store_id);
  if p_qty is null or p_qty <= 0 then
    raise exception '入库数量必须大于 0' using errcode = '22023';
  end if;

  update bookstore.books
     set stock_qty = stock_qty + p_qty,
         cost_price = coalesce(p_cost_price, cost_price)
   where id = p_book
  returning * into v_book;

  insert into bookstore.stock_movements (store_id, book_id, type, stock_change, reason, operator_id)
  values (v_book.store_id, p_book, 'receive', p_qty,
          concat_ws(' · ', case when p_cost_price is not null then '进货价 ' || p_cost_price end, p_note),
          auth.uid());
  return v_book;
end $$;

create or replace function bookstore.adjust_stock(p_book uuid, p_change int, p_reason text)
returns bookstore.books
language plpgsql security definer set search_path = ''
as $$
declare
  v_book bookstore.books;
begin
  perform bookstore._mark_trusted();
  select * into v_book from bookstore.books where id = p_book;
  perform bookstore._assert_access(v_book.store_id);
  if p_change is null or p_change = 0 then
    raise exception '调整数量不能为 0' using errcode = '22023';
  end if;
  if nullif(trim(p_reason), '') is null then
    raise exception '库存调整必须填写原因' using errcode = '22023';
  end if;

  update bookstore.books
     set stock_qty = stock_qty + p_change
   where id = p_book
     and stock_qty + p_change >= on_loan_qty
  returning * into v_book;
  if not found then
    raise exception '调整后库存不能少于在借数' using errcode = '22023';
  end if;

  insert into bookstore.stock_movements (store_id, book_id, type, stock_change, reason, operator_id)
  values (v_book.store_id, p_book, 'adjust', p_change, trim(p_reason), auth.uid());
  return v_book;
end $$;

-- ---------------------------------------------------------------------------
-- RPC：扫码卖书
--   p_items: [{"book_id": "...", "qty": 1}, ...]
--   p_amount_received 为空时按应收计；多付部分自动记为小费
--   p_proof_paths: 已上传到 bookstore-receipts 的凭据路径（<store_id>/...）
-- ---------------------------------------------------------------------------
create or replace function bookstore.create_sale(
  p_store uuid,
  p_currency bookstore.currency,
  p_items jsonb,
  p_method bookstore.payment_method,
  p_amount_received numeric default null,
  p_member uuid default null,
  p_reference_no text default null,
  p_proof_paths text[] default '{}'
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_store     bookstore.stores;
  v_member    bookstore.members;
  v_is_member boolean := false;
  v_rate      numeric;
  v_sale_id   uuid;
  v_sale_no   text;
  v_total     numeric := 0;
  v_unit      numeric;
  v_item      record;
  v_book      bookstore.books;
  v_payment   uuid;
  v_received  numeric;
begin
  perform bookstore._mark_trusted();
  perform bookstore._assert_access(p_store);
  select * into v_store from bookstore.stores where id = p_store;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception '购物清单为空' using errcode = '22023';
  end if;

  if p_member is not null then
    select * into v_member from bookstore.members where id = p_member and store_id = p_store;
    if not found then
      raise exception '会员不存在' using errcode = '22023';
    end if;
    -- 过期或停用的会员按非会员计价（PRD 3.3）
    v_is_member := bookstore._member_is_valid(v_member);
  end if;

  v_rate := bookstore.current_rate(p_store);

  v_sale_no := bookstore._next_doc_no(p_store, 'S');
  insert into bookstore.sales (store_id, sale_no, member_id, currency, fx_rate_snapshot,
    discount_rate_snapshot, total_amount, operator_id)
  values (p_store, v_sale_no, p_member, p_currency, v_rate,
    case when v_is_member then v_store.member_discount_rate end, 0, auth.uid())
  returning id into v_sale_id;

  -- 同一本书合并数量；按 book_id 排序加锁，避免并发死锁
  for v_item in
    select (e->>'book_id')::uuid as book_id, sum((e->>'qty')::int) as qty
    from jsonb_array_elements(p_items) e
    group by 1
    order by 1
  loop
    if v_item.qty is null or v_item.qty <= 0 then
      raise exception '数量必须大于 0' using errcode = '22023';
    end if;

    update bookstore.books
       set stock_qty = stock_qty - v_item.qty
     where id = v_item.book_id
       and store_id = p_store
       and status = 'listed'
       and stock_qty - on_loan_qty >= v_item.qty
    returning * into v_book;
    if not found then
      select * into v_book from bookstore.books where id = v_item.book_id and store_id = p_store;
      if not found then
        raise exception '本店没有这本书：%', v_item.book_id using errcode = '22023';
      end if;
      raise exception '《%》库存不足，可用 % 本', v_book.title,
        v_book.stock_qty - v_book.on_loan_qty using errcode = '22023';
    end if;

    if p_currency = 'CNY' and v_book.price_cny_override is null and v_rate is null then
      raise exception '尚未录入汇率，无法用人民币结算' using errcode = '22023';
    end if;

    v_unit := bookstore.unit_price(p_currency, v_is_member, v_book.price_sgd,
      v_book.price_cny_override, v_book.no_member_discount, v_rate,
      v_store.member_discount_rate, v_store.sgd_rounding_step);
    v_total := v_total + v_unit * v_item.qty;

    insert into bookstore.sale_items (store_id, sale_id, book_id, qty, unit_price, is_member_price)
    values (p_store, v_sale_id, v_item.book_id, v_item.qty, v_unit,
            v_is_member and not v_book.no_member_discount);

    insert into bookstore.stock_movements (store_id, book_id, type, stock_change, ref_table, ref_id, operator_id)
    values (p_store, v_item.book_id, 'sale', -v_item.qty, 'sales', v_sale_id, auth.uid());
  end loop;

  v_received := coalesce(p_amount_received, v_total);
  v_payment := bookstore._insert_payment(p_store, v_sale_no, 'sale', 'in', p_currency, v_total,
    v_received, p_method, p_reference_no, p_member, v_rate, p_proof_paths);

  update bookstore.sales set total_amount = v_total, payment_id = v_payment where id = v_sale_id;

  return jsonb_build_object(
    'sale_id', v_sale_id,
    'sale_no', v_sale_no,
    'currency', p_currency,
    'total', v_total,
    'amount_received', v_received,
    'tip', greatest(v_received - v_total, 0),
    'member_price_applied', v_is_member
  );
end $$;

-- ---------------------------------------------------------------------------
-- RPC：作废销售单（店长）——库存加回，收款记录标记作废
-- ---------------------------------------------------------------------------
create or replace function bookstore.void_sale(p_sale uuid, p_reason text)
returns bookstore.sales
language plpgsql security definer set search_path = ''
as $$
declare
  v_sale bookstore.sales;
  v_item record;
begin
  perform bookstore._mark_trusted();
  select * into v_sale from bookstore.sales where id = p_sale for update;
  perform bookstore._assert_access(v_sale.store_id, true);
  if v_sale.status = 'voided' then
    raise exception '该销售单已作废' using errcode = '22023';
  end if;
  if nullif(trim(p_reason), '') is null then
    raise exception '作废必须填写原因' using errcode = '22023';
  end if;

  for v_item in select book_id, qty from bookstore.sale_items where sale_id = p_sale order by book_id loop
    update bookstore.books set stock_qty = stock_qty + v_item.qty where id = v_item.book_id;
    insert into bookstore.stock_movements (store_id, book_id, type, stock_change, reason, ref_table, ref_id, operator_id)
    values (v_sale.store_id, v_item.book_id, 'void_return', v_item.qty, trim(p_reason), 'sales', p_sale, auth.uid());
  end loop;

  update bookstore.payments set voided = true, void_reason = trim(p_reason) where id = v_sale.payment_id;
  update bookstore.sales
     set status = 'voided', void_reason = trim(p_reason), voided_by = auth.uid(), voided_at = now()
   where id = p_sale
  returning * into v_sale;
  return v_sale;
end $$;

-- ---------------------------------------------------------------------------
-- RPC：开卡 / 续期并收会费
--   未过期：从原到期日的次日顺延；已过期或首次开卡：从今天起算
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
    v_fee := coalesce(v_plan.fee_cny, floor(v_plan.fee_sgd * v_rate));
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

-- ---------------------------------------------------------------------------
-- RPC：借书
--   p_book_ids：每个元素代表借出一本（同一本书借两本就传两次）
--   押金为 0 时不生成收款记录，p_method 可为空
-- ---------------------------------------------------------------------------
create or replace function bookstore.lend_books(
  p_member uuid,
  p_book_ids uuid[],
  p_method bookstore.payment_method default null,
  p_amount_received numeric default null,
  p_reference_no text default null,
  p_proof_paths text[] default '{}'
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_member    bookstore.members;
  v_store     bookstore.stores;
  v_today     date;
  v_due       date;
  v_limit     int;
  v_active    int;
  v_overdue   int;
  v_book_id   uuid;
  v_book      bookstore.books;
  v_deposit   numeric;
  v_total     numeric := 0;
  v_loan_ids  uuid[] := '{}';
  v_loan_id   uuid;
  v_no        text;
  v_payment   uuid;
  v_received  numeric;
begin
  perform bookstore._mark_trusted();
  -- 锁住会员行，避免同一会员并发借书突破上限
  select * into v_member from bookstore.members where id = p_member for update;
  perform bookstore._assert_access(v_member.store_id);
  select * into v_store from bookstore.stores where id = v_member.store_id;
  v_today := bookstore.store_today(v_store.id);

  if coalesce(array_length(p_book_ids, 1), 0) = 0 then
    raise exception '借出清单为空' using errcode = '22023';
  end if;
  if v_member.status = 'disabled' then
    raise exception '会员已停用' using errcode = '22023';
  end if;
  if v_member.expires_at is null or v_member.expires_at < v_today then
    raise exception '会员已过期，请先续期' using errcode = '22023';
  end if;

  select count(*), count(*) filter (where due_date < v_today)
    into v_active, v_overdue
    from bookstore.loans where member_id = p_member and status = 'borrowed';

  if v_store.block_borrow_when_overdue and v_overdue > 0 then
    raise exception '该会员有 % 本逾期未还，请先归还再借', v_overdue using errcode = '22023';
  end if;

  v_limit := coalesce(v_member.loan_limit_override, v_store.default_loan_limit);
  if v_active + array_length(p_book_ids, 1) > v_limit then
    raise exception '超过借阅上限：已借 % 本，上限 % 本', v_active, v_limit using errcode = '22023';
  end if;

  v_due := v_today + v_store.default_loan_days;

  foreach v_book_id in array (select array_agg(x order by x) from unnest(p_book_ids) x) loop
    update bookstore.books
       set on_loan_qty = on_loan_qty + 1
     where id = v_book_id
       and store_id = v_store.id
       and status = 'listed'
       and stock_qty - on_loan_qty >= 1
    returning * into v_book;
    if not found then
      select * into v_book from bookstore.books where id = v_book_id and store_id = v_store.id;
      if not found then
        raise exception '本店没有这本书：%', v_book_id using errcode = '22023';
      end if;
      raise exception '《%》没有可借的库存', v_book.title using errcode = '22023';
    end if;

    v_deposit := coalesce(v_book.deposit_override, v_store.default_deposit);
    v_total := v_total + v_deposit;

    insert into bookstore.loans (store_id, member_id, book_id, due_date, deposit_amount,
      deposit_currency, lend_operator_id)
    values (v_store.id, p_member, v_book_id, v_due, v_deposit, v_store.deposit_currency, auth.uid())
    returning id into v_loan_id;
    v_loan_ids := v_loan_ids || v_loan_id;

    insert into bookstore.stock_movements (store_id, book_id, type, loan_change, ref_table, ref_id, operator_id)
    values (v_store.id, v_book_id, 'lend', 1, 'loans', v_loan_id, auth.uid());
  end loop;

  if v_total > 0 then
    v_received := coalesce(p_amount_received, v_total);
    v_no := bookstore._next_doc_no(v_store.id, 'D');
    v_payment := bookstore._insert_payment(v_store.id, v_no, 'deposit_collect', 'in',
      v_store.deposit_currency, v_total, v_received, p_method, p_reference_no, p_member,
      bookstore.current_rate(v_store.id), p_proof_paths);
    update bookstore.loans set deposit_payment_id = v_payment where id = any (v_loan_ids);
  end if;

  return jsonb_build_object(
    'loan_ids', to_jsonb(v_loan_ids),
    'due_date', v_due,
    'deposit_total', v_total,
    'deposit_currency', v_store.deposit_currency,
    'payment_no', v_no
  );
end $$;

-- ---------------------------------------------------------------------------
-- RPC：还书（管理员扫码确认）
--   p_deduct：扣除的押金（书籍损坏），余额退还；为空时：丢失 = 全额扣除，否则 = 0
--   p_lost：标记丢失，库存数量 −1
-- ---------------------------------------------------------------------------
create or replace function bookstore.return_loan(
  p_loan uuid,
  p_refund_method bookstore.payment_method default 'cash',
  p_deduct numeric default null,
  p_deduct_reason text default null,
  p_lost boolean default false,
  p_reference_no text default null,
  p_proof_paths text[] default '{}'
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_loan    bookstore.loans;
  v_deduct  numeric;
  v_refund  numeric;
  v_reason  text;
  v_no      text;
  v_rate    numeric;
  v_today   date;
begin
  perform bookstore._mark_trusted();
  select * into v_loan from bookstore.loans where id = p_loan for update;
  perform bookstore._assert_access(v_loan.store_id);
  if v_loan.status <> 'borrowed' then
    raise exception '这条借阅已处理过' using errcode = '22023';
  end if;

  v_deduct := coalesce(p_deduct, case when p_lost then v_loan.deposit_amount else 0 end);
  if v_deduct < 0 or v_deduct > v_loan.deposit_amount then
    raise exception '扣除金额需在 0 到押金 % 之间', v_loan.deposit_amount using errcode = '22023';
  end if;
  v_reason := coalesce(nullif(trim(p_deduct_reason), ''), case when p_lost then '书籍丢失' end);
  if v_deduct > 0 and v_reason is null then
    raise exception '扣除押金必须填写原因' using errcode = '22023';
  end if;
  v_refund := v_loan.deposit_amount - v_deduct;

  update bookstore.books
     set on_loan_qty = on_loan_qty - 1,
         stock_qty = stock_qty - case when p_lost then 1 else 0 end
   where id = v_loan.book_id;

  insert into bookstore.stock_movements (store_id, book_id, type, stock_change, loan_change, reason,
    ref_table, ref_id, operator_id)
  values (v_loan.store_id, v_loan.book_id, case when p_lost then 'lost' else 'return' end::bookstore.stock_movement_type,
    case when p_lost then -1 else 0 end, -1, v_reason, 'loans', p_loan, auth.uid());

  v_rate := bookstore.current_rate(v_loan.store_id);
  if v_refund > 0 then
    v_no := bookstore._next_doc_no(v_loan.store_id, 'D');
    perform bookstore._insert_payment(v_loan.store_id, v_no, 'deposit_refund', 'out',
      v_loan.deposit_currency, v_refund, v_refund, p_refund_method, p_reference_no,
      v_loan.member_id, v_rate, p_proof_paths);
  end if;
  if v_deduct > 0 then
    perform bookstore._insert_payment(v_loan.store_id, bookstore._next_doc_no(v_loan.store_id, 'D'),
      'deposit_deduct', 'in', v_loan.deposit_currency, v_deduct, v_deduct, null, null,
      v_loan.member_id, v_rate, '{}');
  end if;

  v_today := bookstore.store_today(v_loan.store_id);
  update bookstore.loans
     set status = case when p_lost then 'lost' else 'returned' end::bookstore.loan_status,
         returned_at = now(),
         deposit_deducted = v_deduct,
         deduct_reason = v_reason,
         return_operator_id = auth.uid()
   where id = p_loan;

  return jsonb_build_object(
    'loan_id', p_loan,
    'status', case when p_lost then 'lost' else 'returned' end,
    'overdue_days', greatest(v_today - v_loan.due_date, 0),
    'deposit_refunded', v_refund,
    'deposit_deducted', v_deduct,
    'deposit_currency', v_loan.deposit_currency,
    'refund_payment_no', v_no
  );
end $$;

-- ---------------------------------------------------------------------------
-- 授权：只开放业务 RPC 和计价函数，内部函数不开放
-- ---------------------------------------------------------------------------
revoke execute on function bookstore._assert_access(uuid, boolean),
  bookstore._insert_payment(uuid, text, bookstore.payment_type, bookstore.payment_direction,
    bookstore.currency, numeric, numeric, bookstore.payment_method, text, uuid, numeric, text[]),
  bookstore._member_is_valid(bookstore.members)
  from public, anon, authenticated;

grant execute on function
  bookstore.current_rate(uuid),
  bookstore.round_to_step(numeric, numeric),
  bookstore.price_cny(numeric, numeric, numeric),
  bookstore.unit_price(bookstore.currency, boolean, numeric, numeric, boolean, numeric, numeric, numeric),
  bookstore.set_today_rate(uuid, numeric),
  bookstore.receive_stock(uuid, int, numeric, text),
  bookstore.adjust_stock(uuid, int, text),
  bookstore.create_sale(uuid, bookstore.currency, jsonb, bookstore.payment_method, numeric, uuid, text, text[]),
  bookstore.void_sale(uuid, text),
  bookstore.purchase_membership(uuid, uuid, bookstore.currency, bookstore.payment_method, numeric, text, text[]),
  bookstore.lend_books(uuid, uuid[], bookstore.payment_method, numeric, text, text[]),
  bookstore.return_loan(uuid, bookstore.payment_method, numeric, text, boolean, text, text[])
  to authenticated;

grant execute on all functions in schema bookstore to service_role;
