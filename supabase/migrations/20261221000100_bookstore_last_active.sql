-- 书店存货管理系统 · 平台管理员看到每家书店最近一次使用时间
--
-- 平台管理员在「开店审核」页面可以看到每家书店最后一次有人登录 / 使用的时间，用来判断书店是否还在使用。
-- 只给出一个时间，不给出是谁、做了什么：平台管理员仍然看不到书店的人员和经营数据。
--
-- 时间取该店所有人员（店长、店员）中最晚的一个：
--   * auth.users.last_sign_in_at —— 用密码登录（或邮件链接登录）的时间，由 Supabase 自动记录；
--   * bookstore.staff_activity.last_active_at —— 打开 / 切回系统的时间，由前端调用 touch_last_active() 记录。
-- 只看登录时间不够：手机、电脑上保持登录后，可能几个月都不会再登录一次，但每天都在用。

-- ---------------------------------------------------------------------------
-- 人员最近活跃时间：单独一张表，不改 staff（避免每次打开都更新 staff.updated_at）
-- 客户端不能直接读写，只能通过 touch_last_active() 更新自己的记录
-- ---------------------------------------------------------------------------
create table bookstore.staff_activity (
  staff_id       uuid primary key references bookstore.staff (id) on delete cascade,
  last_active_at timestamptz not null default now()
);
alter table bookstore.staff_activity enable row level security;
revoke all on bookstore.staff_activity from public, anon, authenticated;
grant select, insert, update, delete on bookstore.staff_activity to service_role;

-- 记录当前用户正在使用系统。前端在打开、切回页面时调用；5 分钟内重复调用不会再写入。
-- 只记录属于书店的人员（店长、店员），平台管理员和非书店用户调用时什么也不做。
create or replace function bookstore.touch_last_active()
returns void
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return;
  end if;
  if not exists (select 1 from bookstore.staff s where s.id = v_uid and s.store_id is not null) then
    return;
  end if;
  insert into bookstore.staff_activity as a (staff_id, last_active_at)
  values (v_uid, now())
  on conflict (staff_id) do update
    set last_active_at = excluded.last_active_at
    where a.last_active_at < excluded.last_active_at - interval '5 minutes';
end $$;

-- ---------------------------------------------------------------------------
-- 开店申请列表：增加 last_active_at（返回列变了，需要先删除再建）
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
  disabled_reason  text,
  last_active_at   timestamptz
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
           st.status, st.disabled_at, st.disabled_reason,
           (select greatest(max(su.last_sign_in_at), max(sa.last_active_at))
              from bookstore.staff m
              left join auth.users su on su.id = m.id
              left join bookstore.staff_activity sa on sa.staff_id = m.id
             where m.store_id = st.id)
    from bookstore.stores st
    left join bookstore.staff s on s.id = st.applicant_id
    left join auth.users u on u.id = st.applicant_id
    where p_status is null or st.approval_status = p_status
    order by st.applied_at desc;
end $$;

revoke execute on function bookstore.touch_last_active(),
  bookstore.list_store_applications(bookstore.store_approval) from public, anon;
grant execute on function bookstore.touch_last_active(),
  bookstore.list_store_applications(bookstore.store_approval) to authenticated, service_role;
