-- 店员也可以录入 / 修改今日汇率（原来只有店长可以）。
-- 只改权限检查：本店的店长和店员都可以调用；其他书店、平台管理员仍然不行。
create or replace function bookstore.set_today_rate(p_store uuid, p_sgd_to_cny numeric)
returns bookstore.exchange_rates
language plpgsql security definer set search_path = ''
as $$
declare
  v_row bookstore.exchange_rates;
begin
  perform bookstore._mark_trusted();
  perform bookstore._assert_access(p_store);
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
