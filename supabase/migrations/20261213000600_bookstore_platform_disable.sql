-- 书店存货管理系统 · 平台管理员停用 / 启用书店
--
-- 平台管理员除了审核开店申请，还可以停用、重新启用已审核通过的书店（例如违规）。
-- 停用必须填写原因，该店店长、店员登录后能看到。
-- 平台管理员仍然看不到、也不能进入任何书店的数据：停用只改书店的启用状态，
-- 通过 set_store_status() 完成，列表仍来自 list_store_applications()（只有申请资料 + 启用状态）。
-- 另外：平台管理员账号调用 apply_for_store() 时给出明确提示（不能开店）。

alter table bookstore.stores
  add column disabled_at     timestamptz,
  add column disabled_reason text check (length(disabled_reason) <= 1000);

-- 停用相关字段同样只能由 RPC 或后台 SQL 修改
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
       or new.review_note      is distinct from old.review_note
       or new.disabled_at      is distinct from old.disabled_at
       or new.disabled_reason  is distinct from old.disabled_reason) then
    raise exception '书店的启用状态和审核信息不能直接修改' using errcode = '42501';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 停用 / 启用（仅平台管理员，仅限已审核通过的书店）
-- ---------------------------------------------------------------------------
create or replace function bookstore.set_store_status(
  p_store  uuid,
  p_active boolean,
  p_reason text default null
)
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  v_store  bookstore.stores;
begin
  if not bookstore.is_super_admin() then
    raise exception '只有平台管理员可以停用或启用书店' using errcode = '42501';
  end if;
  if p_active is null then
    raise exception '请选择停用或启用' using errcode = '22023';
  end if;
  if not p_active and v_reason is null then
    raise exception '停用时请填写原因，该店人员会看到' using errcode = '22023';
  end if;
  if length(coalesce(v_reason, '')) > 1000 then
    raise exception '原因请控制在 1000 字以内' using errcode = '22023';
  end if;

  select * into v_store from bookstore.stores where id = p_store for update;
  if not found then
    raise exception '书店不存在' using errcode = '22023';
  end if;
  if v_store.approval_status <> 'approved' then
    raise exception '只能停用或启用已审核通过的书店' using errcode = '22023';
  end if;
  if v_store.status = (case when p_active then 'active' else 'disabled' end)::bookstore.record_status then
    raise exception '%', case when p_active then '书店已经是启用状态' else '书店已经停用' end using errcode = '22023';
  end if;

  perform bookstore._mark_trusted();
  update bookstore.stores
     set status = (case when p_active then 'active' else 'disabled' end)::bookstore.record_status,
         disabled_at = case when p_active then null else now() end,
         disabled_reason = case when p_active then null else v_reason end
   where id = p_store;
end $$;

-- ---------------------------------------------------------------------------
-- 申请开店：平台管理员账号不能开店（给出明确提示；想开店请用另一个邮箱注册）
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

  if v_staff.role = 'super_admin' then
    raise exception '平台管理员账号不能开店，请用另一个邮箱注册后申请' using errcode = '42501';
  end if;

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

-- ---------------------------------------------------------------------------
-- 列表与自己的申请状态：增加启用状态和停用原因（返回列变了，需要先删除再建）
-- ---------------------------------------------------------------------------
drop function bookstore.list_store_applications(bookstore.store_approval);
create function bookstore.list_store_applications(p_status bookstore.store_approval default null)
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
  applicant_email  text,
  store_status     bookstore.record_status,
  disabled_at      timestamptz,
  disabled_reason  text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not bookstore.is_super_admin() then
    raise exception '只有平台管理员可以查看开店申请' using errcode = '42501';
  end if;
  return query
    select st.id, st.name, st.address, st.phone, st.application_note, st.approval_status,
           st.review_note, st.applied_at, st.reviewed_at, s.name, u.email::text,
           st.status, st.disabled_at, st.disabled_reason
    from bookstore.stores st
    left join bookstore.staff s on s.id = st.applicant_id
    left join auth.users u on u.id = st.applicant_id
    where p_status is null or st.approval_status = p_status
    order by st.applied_at desc;
end $$;

drop function bookstore.my_store_application();
create function bookstore.my_store_application()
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
  is_applicant     boolean,
  disabled_at      timestamptz,
  disabled_reason  text
)
language sql stable security definer set search_path = ''
as $$
  select st.id, st.name, st.address, st.phone, st.application_note, st.approval_status,
         st.status, st.review_note, st.applied_at, st.reviewed_at, st.applicant_id = s.id,
         st.disabled_at, st.disabled_reason
  from bookstore.staff s
  join bookstore.stores st on st.id = s.store_id
  where s.id = auth.uid()
$$;

revoke execute on function bookstore.set_store_status(uuid, boolean, text),
  bookstore.list_store_applications(bookstore.store_approval),
  bookstore.my_store_application() from public, anon;
grant execute on function bookstore.set_store_status(uuid, boolean, text),
  bookstore.list_store_applications(bookstore.store_approval),
  bookstore.my_store_application() to authenticated, service_role;
