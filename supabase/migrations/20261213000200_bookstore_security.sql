-- 书店存货管理系统 · 权限、RLS 与数据保护触发器
--
-- 原则：
-- 1. anon 角色对 bookstore 无任何权限；只有已登录且在 bookstore.staff 中为 active 的用户可访问。
-- 2. 书店管理员只能读写本店数据；平台管理员（super_admin）可访问所有书店。
-- 3. 库存数量、收款、销售、借阅等账务数据不允许客户端直接写，只能通过
--    20261213000300_bookstore_functions.sql 中的 RPC 函数完成（保证原子性和校验）。

-- ---------------------------------------------------------------------------
-- 身份辅助函数（security definer：在 RLS 中读取 staff 表时不受 RLS 递归影响）
-- ---------------------------------------------------------------------------
create or replace function bookstore.my_staff_role()
returns bookstore.staff_role
language sql stable security definer set search_path = ''
as $$
  select s.role
  from bookstore.staff s
  left join bookstore.stores st on st.id = s.store_id
  where s.id = auth.uid()
    and s.status = 'active'
    and (s.role = 'super_admin' or st.status = 'active')
$$;

create or replace function bookstore.my_store_id()
returns uuid
language sql stable security definer set search_path = ''
as $$
  select s.store_id
  from bookstore.staff s
  join bookstore.stores st on st.id = s.store_id
  where s.id = auth.uid()
    and s.status = 'active'
    and st.status = 'active'
$$;

create or replace function bookstore.is_super_admin()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(bookstore.my_staff_role() = 'super_admin', false)
$$;

-- 当前用户能否访问某家书店的数据
create or replace function bookstore.can_access_store(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select bookstore.is_super_admin()
      or (p_store is not null and p_store = bookstore.my_store_id())
$$;

-- 当前用户是否为某家书店的店长（或平台管理员）
create or replace function bookstore.is_store_owner(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select bookstore.is_super_admin()
      or (p_store is not null
          and p_store = bookstore.my_store_id()
          and bookstore.my_staff_role() = 'owner')
$$;

-- 写入是否来自可信来源，可信时不受下面"客户端直接写"的限制：
--   * service_role、SQL 编辑器（postgres）等非 anon/authenticated 角色；
--   * 本 schema 的业务 RPC：它们在开头执行 bookstore._mark_trusted()，设置事务级标记。
-- 判断依据是请求设置的数据库角色（PostgREST 用 SET ROLE），而不是 current_user：
-- 在 security definer 函数里 current_user 会变成函数属主，不能代表真实调用者。
-- 客户端无法通过 PostgREST 调用 pg_catalog.set_config，因此不能伪造这个标记。
create or replace function bookstore.is_trusted_context()
returns boolean
language sql stable
as $$
  select coalesce(current_setting('bookstore.trusted', true), '') = 'on'
      or coalesce(nullif(current_setting('role', true), 'none'), current_user::text)
           not in ('anon', 'authenticated')
$$;

create or replace function bookstore._mark_trusted()
returns void
language sql volatile
as $$
  select set_config('bookstore.trusted', 'on', true);
$$;

-- ---------------------------------------------------------------------------
-- 通用触发器
-- ---------------------------------------------------------------------------
create or replace function bookstore.tg_set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger stores_updated_at  before update on bookstore.stores  for each row execute function bookstore.tg_set_updated_at();
create trigger staff_updated_at   before update on bookstore.staff   for each row execute function bookstore.tg_set_updated_at();
create trigger books_updated_at   before update on bookstore.books   for each row execute function bookstore.tg_set_updated_at();
create trigger members_updated_at before update on bookstore.members for each row execute function bookstore.tg_set_updated_at();

-- ---------------------------------------------------------------------------
-- ISBN：接受 ISBN-10 / ISBN-13（可含连字符和空格），校验后统一存为 ISBN-13
-- ---------------------------------------------------------------------------
create or replace function bookstore.normalize_isbn(p_isbn text)
returns text
language plpgsql immutable
as $$
declare
  s      text := upper(regexp_replace(coalesce(p_isbn, ''), '[^0-9Xx]', '', 'g'));
  core   text;
  v_sum  int := 0;
  d      int;
  i      int;
begin
  if length(s) = 10 and s ~ '^[0-9]{9}[0-9X]$' then
    for i in 1..10 loop
      d := case when substr(s, i, 1) = 'X' then 10 else substr(s, i, 1)::int end;
      v_sum := v_sum + d * (11 - i);
    end loop;
    if v_sum % 11 <> 0 then
      raise exception 'ISBN 校验位错误：%', p_isbn using errcode = '22023';
    end if;
    core := '978' || substr(s, 1, 9);
  elsif length(s) = 13 and s ~ '^[0-9]{13}$' then
    core := substr(s, 1, 12);
  else
    raise exception 'ISBN 格式错误：%', p_isbn using errcode = '22023';
  end if;

  v_sum := 0;
  for i in 1..12 loop
    v_sum := v_sum + substr(core, i, 1)::int * (case when i % 2 = 1 then 1 else 3 end);
  end loop;
  d := (10 - v_sum % 10) % 10;

  if length(s) = 13 and d <> substr(s, 13, 1)::int then
    raise exception 'ISBN 校验位错误：%', p_isbn using errcode = '22023';
  end if;
  return core || d::text;
end $$;

-- ---------------------------------------------------------------------------
-- 单号与会员卡号生成
-- ---------------------------------------------------------------------------
create or replace function bookstore.store_today(p_store uuid)
returns date
language sql stable security definer set search_path = ''
as $$
  select (now() at time zone coalesce(
            (select timezone from bookstore.stores where id = p_store),
            'Asia/Singapore'))::date
$$;

-- 生成如 S20261213-0001 的单号（按书店、前缀、书店当地日期递增）
create or replace function bookstore._next_doc_no(p_store uuid, p_prefix text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_day date := bookstore.store_today(p_store);
  v_no  int;
begin
  insert into bookstore.doc_counters as c (store_id, prefix, day, last_no)
  values (p_store, p_prefix, v_day, 1)
  on conflict (store_id, prefix, day) do update set last_no = c.last_no + 1
  returning last_no into v_no;
  return p_prefix || to_char(v_day, 'YYYYMMDD') || '-' || lpad(v_no::text, 4, '0');
end $$;

-- 生成如 M000001 的会员卡号，跳过已被手动录入占用的号码
create or replace function bookstore._next_card_no(p_store uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_no   int;
  v_card text;
begin
  loop
    insert into bookstore.doc_counters as c (store_id, prefix, day, last_no)
    values (p_store, 'M', date '1970-01-01', 1)
    on conflict (store_id, prefix, day) do update set last_no = c.last_no + 1
    returning last_no into v_no;
    v_card := 'M' || lpad(v_no::text, 6, '0');
    exit when not exists (
      select 1 from bookstore.members where store_id = p_store and card_no = v_card
    );
  end loop;
  return v_card;
end $$;

-- ---------------------------------------------------------------------------
-- 数据保护触发器
-- ---------------------------------------------------------------------------

-- 书店：只有平台管理员可以启用/停用书店
create or replace function bookstore.tg_stores_guard()
returns trigger language plpgsql as $$
begin
  if not bookstore.is_trusted_context() and not bookstore.is_super_admin()
     and new.status is distinct from old.status then
    raise exception '只有平台管理员可以启用或停用书店' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger stores_guard before update on bookstore.stores
  for each row execute function bookstore.tg_stores_guard();

-- 管理员：非平台管理员不能修改任何人的角色和所属书店
create or replace function bookstore.tg_staff_guard()
returns trigger language plpgsql as $$
begin
  if not bookstore.is_trusted_context() and not bookstore.is_super_admin()
     and (new.role is distinct from old.role or new.store_id is distinct from old.store_id) then
    raise exception '只有平台管理员可以修改角色或所属书店' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger staff_guard before update on bookstore.staff
  for each row execute function bookstore.tg_staff_guard();

-- 书籍：统一 ISBN；店员不能修改已有书籍的价格（PRD S-7）
create or replace function bookstore.tg_books_guard()
returns trigger language plpgsql as $$
begin
  new.isbn13 := bookstore.normalize_isbn(new.isbn13);
  if tg_op = 'UPDATE'
     and not bookstore.is_trusted_context()
     and bookstore.my_staff_role() = 'staff'
     and (new.price_sgd          is distinct from old.price_sgd
       or new.price_cny_override is distinct from old.price_cny_override
       or new.no_member_discount is distinct from old.no_member_discount
       or new.cost_price         is distinct from old.cost_price
       or new.deposit_override   is distinct from old.deposit_override) then
    raise exception '店员不能修改价格，请联系店长' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger books_guard before insert or update on bookstore.books
  for each row execute function bookstore.tg_books_guard();

-- 会员：卡号留空则自动生成；店员不能直接改有效期（续期须走会费流程）
create or replace function bookstore.tg_members_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.card_no := upper(trim(coalesce(new.card_no, '')));
  if new.card_no = '' then
    new.card_no := bookstore._next_card_no(new.store_id);
  end if;
  new.phone := trim(new.phone);

  if tg_op = 'INSERT' and new.expires_at is not null
     and not bookstore.is_trusted_context()
     and not bookstore.is_store_owner(new.store_id) then
    raise exception '有效期由开卡缴费生成，店员不能直接设置' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.expires_at is distinct from old.expires_at
     and not bookstore.is_trusted_context()
     and not bookstore.is_store_owner(new.store_id) then
    raise exception '只有店长可以手动调整会员有效期' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger members_guard before insert or update on bookstore.members
  for each row execute function bookstore.tg_members_guard();

-- ---------------------------------------------------------------------------
-- 权限（GRANT）
-- ---------------------------------------------------------------------------
revoke all on schema bookstore from public, anon;
revoke all on all tables in schema bookstore from public, anon, authenticated;
revoke all on all functions in schema bookstore from public, anon;
alter default privileges in schema bookstore revoke all on tables from public, anon;
alter default privileges in schema bookstore revoke execute on functions from public, anon;

grant usage on schema bookstore to authenticated, service_role;
grant all on all tables in schema bookstore to service_role;
grant all on all functions in schema bookstore to service_role;
grant select on all tables in schema bookstore to authenticated;
revoke select on bookstore.doc_counters from authenticated;

-- 允许客户端直接写的表和列（其余列只能通过 RPC 修改）
grant insert on bookstore.stores to authenticated;
grant update (name, address, phone, logo_path, timezone, payment_info, payment_qr_paths, status,
              member_discount_rate, sgd_rounding_step, default_loan_days, default_loan_limit,
              default_deposit, deposit_currency, block_borrow_when_overdue)
  on bookstore.stores to authenticated;

grant insert on bookstore.staff to authenticated;
grant update (name, role, store_id, status, must_change_password) on bookstore.staff to authenticated;

grant insert on bookstore.membership_plans to authenticated;
grant update (name, duration_months, fee_sgd, fee_cny, active) on bookstore.membership_plans to authenticated;

grant insert on bookstore.books to authenticated;
grant update (isbn13, title, author, publisher, cost_price, cost_currency, price_sgd,
              price_cny_override, no_member_discount, deposit_override, cover_path, note, status)
  on bookstore.books to authenticated;

grant insert on bookstore.members to authenticated;
grant update (card_no, name, phone, email, expires_at, status, loan_limit_override, note)
  on bookstore.members to authenticated;

grant update (reconcile_status, note) on bookstore.payments to authenticated;

grant execute on function bookstore.my_staff_role(), bookstore.my_store_id(),
  bookstore.is_super_admin(), bookstore.can_access_store(uuid), bookstore.is_store_owner(uuid),
  bookstore.is_trusted_context(), bookstore.normalize_isbn(text), bookstore.store_today(uuid)
  to authenticated;
-- 以下划线开头的函数只供内部使用，不授权给 authenticated
revoke execute on function bookstore._next_doc_no(uuid, text), bookstore._next_card_no(uuid),
  bookstore._mark_trusted() from authenticated;

-- ---------------------------------------------------------------------------
-- 行级安全（RLS）
-- ---------------------------------------------------------------------------
alter table bookstore.stores            enable row level security;
alter table bookstore.staff             enable row level security;
alter table bookstore.exchange_rates    enable row level security;
alter table bookstore.membership_plans  enable row level security;
alter table bookstore.books             enable row level security;
alter table bookstore.members           enable row level security;
alter table bookstore.payments          enable row level security;
alter table bookstore.payment_proofs    enable row level security;
alter table bookstore.memberships       enable row level security;
alter table bookstore.sales             enable row level security;
alter table bookstore.sale_items        enable row level security;
alter table bookstore.loans             enable row level security;
alter table bookstore.stock_movements   enable row level security;
alter table bookstore.doc_counters      enable row level security;  -- 无策略 = 客户端不可访问

-- stores
create policy stores_select on bookstore.stores for select to authenticated
  using (bookstore.can_access_store(id));
create policy stores_insert on bookstore.stores for insert to authenticated
  with check (bookstore.is_super_admin());
create policy stores_update on bookstore.stores for update to authenticated
  using (bookstore.is_store_owner(id)) with check (bookstore.is_store_owner(id));

-- staff
create policy staff_select on bookstore.staff for select to authenticated
  using (id = auth.uid() or bookstore.is_super_admin() or store_id = bookstore.my_store_id());
create policy staff_insert on bookstore.staff for insert to authenticated
  with check (
    bookstore.is_super_admin()
    or (role = 'staff' and store_id = bookstore.my_store_id() and bookstore.is_store_owner(store_id))
  );
create policy staff_update on bookstore.staff for update to authenticated
  using (id = auth.uid() or bookstore.is_super_admin()
         or (store_id = bookstore.my_store_id() and bookstore.is_store_owner(store_id)))
  with check (id = auth.uid() or bookstore.is_super_admin()
         or (store_id = bookstore.my_store_id() and bookstore.is_store_owner(store_id)));

-- exchange_rates：只读，录入走 set_today_rate()
create policy exchange_rates_select on bookstore.exchange_rates for select to authenticated
  using (bookstore.can_access_store(store_id));

-- membership_plans：店长维护
create policy plans_select on bookstore.membership_plans for select to authenticated
  using (bookstore.can_access_store(store_id));
create policy plans_insert on bookstore.membership_plans for insert to authenticated
  with check (bookstore.is_store_owner(store_id));
create policy plans_update on bookstore.membership_plans for update to authenticated
  using (bookstore.is_store_owner(store_id)) with check (bookstore.is_store_owner(store_id));

-- books：本店管理员可新增和编辑；新增时库存必须为 0，入库走 receive_stock()
create policy books_select on bookstore.books for select to authenticated
  using (bookstore.can_access_store(store_id));
create policy books_insert on bookstore.books for insert to authenticated
  with check (bookstore.can_access_store(store_id) and stock_qty = 0 and on_loan_qty = 0);
create policy books_update on bookstore.books for update to authenticated
  using (bookstore.can_access_store(store_id)) with check (bookstore.can_access_store(store_id));

-- members
create policy members_select on bookstore.members for select to authenticated
  using (bookstore.can_access_store(store_id));
create policy members_insert on bookstore.members for insert to authenticated
  with check (bookstore.can_access_store(store_id));
create policy members_update on bookstore.members for update to authenticated
  using (bookstore.can_access_store(store_id)) with check (bookstore.can_access_store(store_id));

-- payments：只读；店长可修改对账状态
create policy payments_select on bookstore.payments for select to authenticated
  using (bookstore.can_access_store(store_id));
create policy payments_update on bookstore.payments for update to authenticated
  using (bookstore.is_store_owner(store_id)) with check (bookstore.is_store_owner(store_id));

-- 其余账务表：只读
create policy payment_proofs_select  on bookstore.payment_proofs  for select to authenticated using (bookstore.can_access_store(store_id));
create policy memberships_select     on bookstore.memberships     for select to authenticated using (bookstore.can_access_store(store_id));
create policy sales_select           on bookstore.sales           for select to authenticated using (bookstore.can_access_store(store_id));
create policy sale_items_select      on bookstore.sale_items      for select to authenticated using (bookstore.can_access_store(store_id));
create policy loans_select           on bookstore.loans           for select to authenticated using (bookstore.can_access_store(store_id));
create policy stock_movements_select on bookstore.stock_movements for select to authenticated using (bookstore.can_access_store(store_id));
