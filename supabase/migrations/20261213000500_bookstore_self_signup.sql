-- 书店存货管理系统 · 自助注册开店 + 平台审核
--
-- 变更：
-- 1. 任何人都可以注册账号并提交开店申请（apply_for_store），申请人自动成为该店店长。
-- 2. 书店需经平台管理员审核通过（approval_status = 'approved'）后才能使用。
-- 3. 平台管理员只能查看开店申请的基本信息并审核（list_store_applications /
--    review_store_application），不能进入任何书店、不能读写任何书店数据（书籍、会员、
--    收款、凭据文件、人员等），也不能为书店创建账号或重置密码。
--
-- 已经执行过前四个迁移的项目，直接执行本文件即可升级；原有书店自动视为已审核通过。

-- ---------------------------------------------------------------------------
-- 书店审核字段
-- ---------------------------------------------------------------------------
create type bookstore.store_approval as enum ('pending', 'approved', 'rejected');  -- 待审核 / 已通过 / 已驳回

alter table bookstore.stores
  add column approval_status  bookstore.store_approval not null default 'approved',  -- 先让已有书店都为已通过
  add column applicant_id     uuid references auth.users (id) on delete set null,
  add column application_note text check (length(application_note) <= 1000),
  add column applied_at       timestamptz not null default now(),
  add column reviewed_at      timestamptz,
  add column reviewed_by      uuid references auth.users (id) on delete set null,
  add column review_note      text check (length(review_note) <= 1000);

update bookstore.stores set applied_at = created_at;
alter table bookstore.stores alter column approval_status set default 'pending';      -- 新书店默认待审核
create index stores_approval_idx on bookstore.stores (approval_status, applied_at desc);

-- ---------------------------------------------------------------------------
-- 身份辅助函数：只有审核通过且未停用的书店才算“可访问”；平台管理员不再拥有任何书店的访问权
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
    and (s.role = 'super_admin'
         or (st.status = 'active' and st.approval_status = 'approved'))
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
    and st.approval_status = 'approved'
$$;

-- 只有本店人员可以访问本店数据（平台管理员也不行）
create or replace function bookstore.can_access_store(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(p_store is not null and p_store = bookstore.my_store_id(), false)
$$;

-- 当前用户是否为某家书店的店长
create or replace function bookstore.is_store_owner(p_store uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(p_store is not null
                  and p_store = bookstore.my_store_id()
                  and bookstore.my_staff_role() = 'owner', false)
$$;

-- 存储路径第一段必须是自己的书店
create or replace function bookstore.can_access_storage_path(p_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(split_part(p_name, '/', 1) = bookstore.my_store_id()::text, false)
$$;

-- ---------------------------------------------------------------------------
-- 数据保护触发器
-- ---------------------------------------------------------------------------

-- 书店：启用状态与审核信息只能由审核流程（RPC）或后台 SQL 修改
create or replace function bookstore.tg_stores_guard()
returns trigger language plpgsql as $$
begin
  if not bookstore.is_trusted_context()
     and (new.status           is distinct from old.status
       or new.approval_status  is distinct from old.approval_status
       or new.applicant_id     is distinct from old.applicant_id
       or new.applied_at       is distinct from old.applied_at
       or new.reviewed_at      is distinct from old.reviewed_at
       or new.reviewed_by      is distinct from old.reviewed_by
       or new.review_note      is distinct from old.review_note) then
    raise exception '书店的启用状态和审核信息不能直接修改' using errcode = '42501';
  end if;
  return new;
end $$;

-- 人员：任何客户端都不能修改角色和所属书店
create or replace function bookstore.tg_staff_guard()
returns trigger language plpgsql as $$
begin
  if not bookstore.is_trusted_context()
     and (new.role is distinct from old.role or new.store_id is distinct from old.store_id) then
    raise exception '不能修改角色或所属书店' using errcode = '42501';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 权限：书店只能通过 apply_for_store() 创建；启用状态、角色、所属书店客户端不能改
-- ---------------------------------------------------------------------------
revoke insert on bookstore.stores from authenticated;
revoke update (status) on bookstore.stores from authenticated;
revoke update (role, store_id) on bookstore.staff from authenticated;

drop policy stores_insert on bookstore.stores;

drop policy staff_select on bookstore.staff;
drop policy staff_insert on bookstore.staff;
drop policy staff_update on bookstore.staff;

create policy staff_select on bookstore.staff for select to authenticated
  using (id = auth.uid() or store_id = bookstore.my_store_id());
create policy staff_insert on bookstore.staff for insert to authenticated
  with check (role = 'staff' and bookstore.is_store_owner(store_id));
create policy staff_update on bookstore.staff for update to authenticated
  using (id = auth.uid() or bookstore.is_store_owner(store_id))
  with check (id = auth.uid() or bookstore.is_store_owner(store_id));

-- ---------------------------------------------------------------------------
-- 申请开店（任何已登录用户）
-- 没有书店账号的用户：创建书店（待审核）并成为店长。
-- 申请被驳回的店长：修改资料后重新提交。
-- ---------------------------------------------------------------------------
create or replace function bookstore.apply_for_store(
  p_store_name text,
  p_owner_name text,
  p_address    text default null,
  p_phone      text default null,
  p_note       text default null
)
returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid   uuid := auth.uid();
  v_name  text := trim(coalesce(p_store_name, ''));
  v_owner text := trim(coalesce(p_owner_name, ''));
  v_staff bookstore.staff;
  v_store bookstore.stores;
  v_id    uuid;
begin
  if v_uid is null then
    raise exception '请先登录' using errcode = '42501';
  end if;
  if v_name = '' or length(v_name) > 100 then
    raise exception '请填写书店名称（100 字以内）' using errcode = '22023';
  end if;
  if v_owner = '' or length(v_owner) > 50 then
    raise exception '请填写你的姓名（50 字以内）' using errcode = '22023';
  end if;
  if length(coalesce(p_note, '')) > 1000 then
    raise exception '申请说明请控制在 1000 字以内' using errcode = '22023';
  end if;
  perform bookstore._mark_trusted();

  select * into v_staff from bookstore.staff where id = v_uid for update;

  if not found then
    insert into bookstore.stores (name, address, phone, application_note, approval_status, applicant_id, applied_at)
    values (v_name, nullif(trim(p_address), ''), nullif(trim(p_phone), ''), nullif(trim(p_note), ''),
            'pending', v_uid, now())
    returning id into v_id;
    insert into bookstore.staff (id, store_id, name, role, must_change_password)
    values (v_uid, v_id, v_owner, 'owner', false);
    return v_id;
  end if;

  select * into v_store from bookstore.stores where id = v_staff.store_id for update;

  if v_staff.role = 'owner' and v_store.applicant_id = v_uid and v_store.approval_status = 'rejected' then
    update bookstore.stores
       set name = v_name,
           address = nullif(trim(p_address), ''),
           phone = nullif(trim(p_phone), ''),
           application_note = nullif(trim(p_note), ''),
           approval_status = 'pending',
           applied_at = now(),
           reviewed_at = null,
           reviewed_by = null,
           review_note = null
     where id = v_store.id;
    update bookstore.staff set name = v_owner where id = v_uid;
    return v_store.id;
  end if;

  if v_store.approval_status = 'pending' then
    raise exception '你的开店申请正在审核中，请耐心等待' using errcode = '22023';
  end if;
  raise exception '这个账号已经开通了书店系统，不能再申请新书店' using errcode = '42501';
end $$;

-- 当前用户所属书店的申请 / 审核状态（书店尚未通过、被驳回或停用时，用它显示原因）
create or replace function bookstore.my_store_application()
returns table (
  store_id         uuid,
  store_name       text,
  address          text,
  phone            text,
  application_note text,
  approval_status  bookstore.store_approval,
  store_status     bookstore.record_status,
  review_note      text,
  applied_at       timestamptz,
  reviewed_at      timestamptz,
  is_applicant     boolean
)
language sql stable security definer set search_path = ''
as $$
  select st.id, st.name, st.address, st.phone, st.application_note, st.approval_status,
         st.status, st.review_note, st.applied_at, st.reviewed_at, st.applicant_id = s.id
  from bookstore.staff s
  join bookstore.stores st on st.id = s.store_id
  where s.id = auth.uid()
$$;

-- ---------------------------------------------------------------------------
-- 平台审核（仅平台管理员）：只返回申请资料，不包含任何经营数据
-- ---------------------------------------------------------------------------
create or replace function bookstore.list_store_applications(p_status bookstore.store_approval default null)
returns table (
  store_id         uuid,
  store_name       text,
  address          text,
  phone            text,
  application_note text,
  approval_status  bookstore.store_approval,
  review_note      text,
  applied_at       timestamptz,
  reviewed_at      timestamptz,
  applicant_name   text,
  applicant_email  text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not bookstore.is_super_admin() then
    raise exception '只有平台管理员可以查看开店申请' using errcode = '42501';
  end if;
  return query
    select st.id, st.name, st.address, st.phone, st.application_note, st.approval_status,
           st.review_note, st.applied_at, st.reviewed_at, s.name, u.email::text
    from bookstore.stores st
    left join bookstore.staff s on s.id = st.applicant_id
    left join auth.users u on u.id = st.applicant_id
    where p_status is null or st.approval_status = p_status
    order by st.applied_at desc;
end $$;

create or replace function bookstore.review_store_application(
  p_store   uuid,
  p_approve boolean,
  p_note    text default null
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not bookstore.is_super_admin() then
    raise exception '只有平台管理员可以审核开店申请' using errcode = '42501';
  end if;
  if p_approve is null then
    raise exception '请选择通过或驳回' using errcode = '22023';
  end if;
  if not p_approve and v_note is null then
    raise exception '驳回时请填写原因，申请人会看到' using errcode = '22023';
  end if;
  perform bookstore._mark_trusted();

  update bookstore.stores
     set approval_status = case when p_approve then 'approved' else 'rejected' end::bookstore.store_approval,
         reviewed_at = now(),
         reviewed_by = auth.uid(),
         review_note = v_note
   where id = p_store and approval_status = 'pending';
  if not found then
    raise exception '申请不存在或已经审核过' using errcode = '22023';
  end if;
end $$;

revoke execute on function bookstore.apply_for_store(text, text, text, text, text),
  bookstore.my_store_application(),
  bookstore.list_store_applications(bookstore.store_approval),
  bookstore.review_store_application(uuid, boolean, text) from public, anon;
grant execute on function bookstore.apply_for_store(text, text, text, text, text),
  bookstore.my_store_application(),
  bookstore.list_store_applications(bookstore.store_approval),
  bookstore.review_store_application(uuid, boolean, text) to authenticated, service_role;
