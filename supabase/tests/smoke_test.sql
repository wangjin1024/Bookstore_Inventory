-- 本地冒烟测试：在 stub_supabase.sql + 全部迁移之后执行。
-- 覆盖：自助开店与平台审核、平台停用书店、平台管理员无权访问书店数据、多店隔离、角色权限、计价、扫码卖书、小费、作废、开卡续期、借书、还书、押金、逾期拦截、存储路径。
\set ON_ERROR_STOP on
\set QUIET on
\o /dev/null

create schema test;
grant usage on schema test to anon, authenticated;

create function test.login(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text, false);
end $$;

create function test.expect_error(p_sql text, p_like text) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm not like p_like then
      raise exception 'FAIL: expected error like "%" but got "%"', p_like, sqlerrm;
    end if;
    raise notice 'ok  (expected error) %', sqlerrm;
    return;
  end;
  raise exception 'FAIL: expected error like "%" but succeeded: %', p_like, p_sql;
end $$;

create function test.eq(p_actual anyelement, p_expected anyelement, p_label text) returns void
language plpgsql as $$
begin
  if p_actual is distinct from p_expected then
    raise exception 'FAIL: % — expected %, got %', p_label, p_expected, p_actual;
  end if;
  raise notice 'ok  %', p_label;
end $$;

grant execute on all functions in schema test to anon, authenticated;

-- 固定 ID
--   a1 平台管理员  a2 A 店店长  a3 A 店店员  a4 B 店店长  a5 同项目其他应用的用户
--   a6 新申请开店（通过）  a7 新申请开店（驳回后重新提交）
--   store A = 1111...  store B = 2222...
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'super@test'),
  ('00000000-0000-0000-0000-0000000000a2', 'owner-a@test'),
  ('00000000-0000-0000-0000-0000000000a3', 'staff-a@test'),
  ('00000000-0000-0000-0000-0000000000a4', 'owner-b@test'),
  ('00000000-0000-0000-0000-0000000000a5', 'other-app@test'),
  ('00000000-0000-0000-0000-0000000000a6', 'new-a@test'),
  ('00000000-0000-0000-0000-0000000000a7', 'new-b@test');

-- 初始化平台管理员（在 Supabase SQL 编辑器中执行一次）
insert into bookstore.staff (id, name, role, must_change_password)
values ('00000000-0000-0000-0000-0000000000a1', '平台管理员', 'super_admin', false);

\echo '== 初始化：两家已审核通过的书店（相当于升级前已有的书店）'
insert into bookstore.stores (id, name, approval_status) values
  ('11111111-1111-1111-1111-111111111111', '小树书店', 'approved'),
  ('22222222-2222-2222-2222-222222222222', '南洋书房', 'approved');
insert into bookstore.staff (id, store_id, name, role) values
  ('00000000-0000-0000-0000-0000000000a2', '11111111-1111-1111-1111-111111111111', '林店长', 'owner'),
  ('00000000-0000-0000-0000-0000000000a3', '11111111-1111-1111-1111-111111111111', '阿明', 'staff'),
  ('00000000-0000-0000-0000-0000000000a4', '22222222-2222-2222-2222-222222222222', '郑老师', 'owner');

\echo '== 隔离：其他应用的用户、anon'
select test.login('00000000-0000-0000-0000-0000000000a5');
set role authenticated;
select test.eq((select count(*) from bookstore.stores), 0::bigint, '共用 auth 的其他应用用户看不到书店数据');
select test.expect_error($$insert into bookstore.stores (name) values ('x')$$, '%permission denied%');
reset role;
set role anon;
select test.expect_error('select * from bookstore.books', '%permission denied%');
reset role;

\echo '== A 店店长：设置、汇率、会费方案、书籍'
select test.login('00000000-0000-0000-0000-0000000000a2');
set role authenticated;
update bookstore.stores set member_discount_rate = 0.9, default_deposit = 5
 where id = '11111111-1111-1111-1111-111111111111';
select test.expect_error($$update bookstore.stores set status = 'disabled' where id = '11111111-1111-1111-1111-111111111111'$$, '%permission denied%');
select test.expect_error($$update bookstore.stores set approval_status = 'pending' where id = '11111111-1111-1111-1111-111111111111'$$, '%permission denied%');
select test.expect_error($$update bookstore.staff set role = 'super_admin' where id = '00000000-0000-0000-0000-0000000000a2'$$, '%permission denied%');
select test.eq((select count(*) from bookstore.stores), 1::bigint, '店长只能看到自己的书店');
select bookstore.set_today_rate('11111111-1111-1111-1111-111111111111', 5.30);
insert into bookstore.membership_plans (id, store_id, name, duration_months, fee_sgd) values
  ('33333333-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '年卡', 12, 30);
insert into bookstore.books (id, store_id, isbn13, title, author, price_sgd) values
  ('b0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '978-7-5404-8764-5', '云边有个小卖部', '张嘉佳', 25.00),
  ('b0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '9787208171305', '置身事内', '兰小欢', 32.00),
  ('b0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '9787506365437', '活着', '余华', 20.00);
update bookstore.books set list_price_cny = 40 where id = 'b0000000-0000-0000-0000-000000000004';
insert into bookstore.books (id, store_id, isbn13, title, list_price_cny) values
  ('b0000000-0000-0000-0000-000000000006', '11111111-1111-1111-1111-111111111111', '9787020002207', '红楼梦', 20);
insert into bookstore.books (id, store_id, isbn13, title, price_sgd, no_member_discount) values
  ('b0000000-0000-0000-0000-000000000003', '11111111-1111-1111-1111-111111111111', '9789814922012', '南洋旧影集', 18.00, true);
insert into bookstore.books (id, store_id, isbn13, title, price_sgd) values
  ('b0000000-0000-0000-0000-000000000005', '11111111-1111-1111-1111-111111111111', '0-306-40615-2', 'ISBN-10 测试书', 10.00);
select test.eq((select isbn13 from bookstore.books where id = 'b0000000-0000-0000-0000-000000000005'), '9780306406157', 'ISBN-10 自动转为 ISBN-13');
select test.eq((select isbn13 from bookstore.books where id = 'b0000000-0000-0000-0000-000000000001'), '9787540487645', 'ISBN 去掉连字符');
select test.expect_error($$insert into bookstore.books (store_id, isbn13, title, price_sgd) values ('11111111-1111-1111-1111-111111111111', '9787540487646', '错', 1)$$, '%校验位错误%');
select test.expect_error($$insert into bookstore.books (store_id, isbn13, title, price_sgd, stock_qty) values ('11111111-1111-1111-1111-111111111111', '9787536692930', '三体', 24, 5)$$, '%row-level security%');
select bookstore.receive_stock('b0000000-0000-0000-0000-000000000001', 6, 14.00, '首批');
select bookstore.receive_stock('b0000000-0000-0000-0000-000000000002', 3);
select bookstore.receive_stock('b0000000-0000-0000-0000-000000000003', 2);
select bookstore.receive_stock('b0000000-0000-0000-0000-000000000004', 2);
select test.expect_error($$update bookstore.books set price_cny_override = 160 where id = 'b0000000-0000-0000-0000-000000000002'$$, '%books_no_cny_override%');

\echo '== 计价'
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000006'), 10.00::numeric, '人民币标价 ¥20 × 内部转化率 0.5 = S$10');
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000004'), 20.00::numeric, '已有书补填标价 ¥40 → S$20');
select test.eq((select price_cny from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000006'), 53.00::numeric, '收人民币 = S$10 × 当日汇率 5.30 = ¥53.00');
select test.eq((select price_cny from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 132.50::numeric, '人民币价 25×5.30=132.50 保留到分');
select test.eq((select member_price_sgd from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 22.50::numeric, '新币会员价 9 折');
select test.eq((select member_price_cny from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 119.25::numeric, '人民币会员价 = 新币会员价 22.50 × 5.30 = 119.25');
update bookstore.stores set sgd_per_cny = 0.6 where id = '11111111-1111-1111-1111-111111111111';
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000006'), 12.00::numeric, '改转化率后跟随标价的书自动重算 ¥20×0.6');
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000001'), 25.00::numeric, '没有标价的书不受转化率影响');
update bookstore.books set price_sgd_manual = true, price_sgd = 9.90 where id = 'b0000000-0000-0000-0000-000000000006';
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000006'), 9.90::numeric, '手动设定新币价');
update bookstore.stores set sgd_per_cny = 0.5 where id = '11111111-1111-1111-1111-111111111111';
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000006'), 9.90::numeric, '手动新币价不跟随转化率');
update bookstore.books set price_sgd_manual = false where id = 'b0000000-0000-0000-0000-000000000006';
select test.eq((select price_sgd from bookstore.books where id = 'b0000000-0000-0000-0000-000000000006'), 10.00::numeric, '取消手动后恢复按标价计算');
select test.eq((select member_price_sgd from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000003'), 18.00::numeric, '不参与折扣的书会员价 = 原价');
select test.eq((select available_qty from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 6, '可用数');
reset role;

\echo '== A 店店员：权限限制'
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select test.expect_error($$update bookstore.books set price_sgd = 1 where id = 'b0000000-0000-0000-0000-000000000001'$$, '%店员不能修改价格%');
select test.expect_error($$update bookstore.books set list_price_cny = 1 where id = 'b0000000-0000-0000-0000-000000000004'$$, '%店员不能修改价格%');
update bookstore.stores set sgd_per_cny = 1 where id = '11111111-1111-1111-1111-111111111111';
select test.eq((select sgd_per_cny from bookstore.stores where id = '11111111-1111-1111-1111-111111111111'), 0.5::numeric, '店员不能修改内部转化率');
select test.expect_error($$update bookstore.books set stock_qty = 99 where id = 'b0000000-0000-0000-0000-000000000001'$$, '%permission denied%');
select test.eq((select sgd_to_cny from bookstore.set_today_rate('11111111-1111-1111-1111-111111111111', 5.30)), 5.30::numeric, '店员可以录入今日汇率');
select test.expect_error($$insert into bookstore.staff (id, store_id, name, role) values ('00000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111', 'x', 'staff')$$, '%row-level security%');
update bookstore.books set title = '云边有个小卖部（典藏版）' where id = 'b0000000-0000-0000-0000-000000000001';
select test.eq((select title from bookstore.books where id = 'b0000000-0000-0000-0000-000000000001'), '云边有个小卖部（典藏版）', '店员可以修改非价格字段');

\echo '== 会员：开卡与续期'
insert into bookstore.members (id, store_id, name, phone) values
  ('c0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '陈美玲', '+65 8000 2210');
insert into bookstore.members (id, store_id, card_no, name, phone) values
  ('c0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', 'a-0571', '郑家明', '+65 9000 1186');
select test.eq((select card_no from bookstore.members where id = 'c0000000-0000-0000-0000-000000000001'), 'M000001', '卡号留空自动生成');
select test.eq((select card_no from bookstore.members where id = 'c0000000-0000-0000-0000-000000000002'), 'A-0571', '沿用实体卡号（统一大写）');
select test.expect_error($$update bookstore.members set expires_at = '2030-01-01' where id = 'c0000000-0000-0000-0000-000000000001'$$, '%只有店长%');
select test.expect_error($$select bookstore.purchase_membership('c0000000-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001', 'SGD', 'paynow')$$, '%上传收款凭据%');
select bookstore.purchase_membership('c0000000-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
  'SGD', 'paynow', 30, 'TX123', array['11111111-1111-1111-1111-111111111111/fee-1.jpg']);
select test.eq((select expires_at from bookstore.members where id = 'c0000000-0000-0000-0000-000000000001'),
  ((bookstore.store_today('11111111-1111-1111-1111-111111111111') + interval '12 months')::date - 1), '年卡有效期 = 今天 + 12 个月 − 1 天');
select bookstore.purchase_membership('c0000000-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001', 'CNY', 'cash', 160);
select test.eq((select expires_at from bookstore.members where id = 'c0000000-0000-0000-0000-000000000001'),
  ((bookstore.store_today('11111111-1111-1111-1111-111111111111') + interval '24 months')::date - 1), '未过期续期从原到期日顺延');
select test.eq((select amount_due from bookstore.payments where type = 'membership_fee' and currency = 'CNY'), 159::numeric, '人民币会费 30×5.30=159');
select test.eq((select tip_amount from bookstore.payments where type = 'membership_fee' and currency = 'CNY'), 1::numeric, '会费多付 1 元记为小费');

\echo '== 扫码卖书'
select test.expect_error($$select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'SGD', '[{"book_id":"b0000000-0000-0000-0000-000000000001","qty":1}]', 'paynow')$$, '%上传收款凭据%');
select test.expect_error($$select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'SGD', '[{"book_id":"b0000000-0000-0000-0000-000000000001","qty":1}]', 'cash', 10)$$, '%实收金额不能少于应收%');
select test.expect_error($$select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'SGD', '[{"book_id":"b0000000-0000-0000-0000-000000000003","qty":3}]', 'cash')$$, '%库存不足%');
create temp table sale1 as
select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'SGD',
  '[{"book_id":"b0000000-0000-0000-0000-000000000001","qty":1},
    {"book_id":"b0000000-0000-0000-0000-000000000002","qty":1},
    {"book_id":"b0000000-0000-0000-0000-000000000003","qty":1}]',
  'paynow', 70.00, 'c0000000-0000-0000-0000-000000000001', 'PN-889',
  array['11111111-1111-1111-1111-111111111111/sale-1.jpg']) as r;
select test.eq((select (r->>'total')::numeric from sale1), 69.30, '会员合计 22.50 + 28.80 + 18.00 = 69.30');
select test.eq((select (r->>'tip')::numeric from sale1), 0.70, '实收 70.00，小费 0.70');
select test.eq((select r->>'sale_no' from sale1) like 'S________-0001', true, '单号格式 SYYYYMMDD-0001');
select test.eq((select stock_qty from bookstore.books where id = 'b0000000-0000-0000-0000-000000000001'), 5, '卖出后库存 −1');
select test.eq((select count(*) from bookstore.payment_proofs), 2::bigint, '凭据已记录');
create temp table sale2 as
select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'CNY',
  '[{"book_id":"b0000000-0000-0000-0000-000000000001","qty":2}]', 'cash') as r;
select test.eq((select (r->>'total')::numeric from sale2), 265.00::numeric, '非会员人民币 132.50×2');
select test.expect_error(format('select bookstore.void_sale(%L, %L)', (select (r->>'sale_id') from sale2), '客人退货'), '%只有店长%');
reset role;

\echo '== 店长作废销售单'
select test.login('00000000-0000-0000-0000-0000000000a2');
set role authenticated;
select bookstore.void_sale((select (r->>'sale_id')::uuid from sale2), '客人退货');
select test.eq((select stock_qty from bookstore.books where id = 'b0000000-0000-0000-0000-000000000001'), 5, '作废后库存加回');
select test.eq((select voided from bookstore.payments where payment_no = (select r->>'sale_no' from sale2)), true, '收款记录标记作废');
reset role;

\echo '== 借书与还书'
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select test.expect_error($$select bookstore.lend_books('c0000000-0000-0000-0000-000000000002', array['b0000000-0000-0000-0000-000000000004']::uuid[], 'cash')$$, '%会员已过期%');
create temp table lend1 as
select bookstore.lend_books('c0000000-0000-0000-0000-000000000001',
  array['b0000000-0000-0000-0000-000000000004', 'b0000000-0000-0000-0000-000000000001']::uuid[], 'cash') as r;
select test.eq((select (r->>'deposit_total')::numeric from lend1), 10::numeric, '押金每本 S$5，共 S$10');
select test.eq((select (r->>'due_date')::date from lend1), bookstore.store_today('11111111-1111-1111-1111-111111111111') + 14, '会员有效期充足：应还日期 = 今天 + 14 天');
select test.eq((select on_loan_qty from bookstore.books where id = 'b0000000-0000-0000-0000-000000000004'), 1, '借出后在借数 +1');
select test.eq((select available_qty from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000004'), 1, '借出后可用数 −1');
select test.expect_error($$select bookstore.lend_books('c0000000-0000-0000-0000-000000000001', array['b0000000-0000-0000-0000-000000000002','b0000000-0000-0000-0000-000000000003']::uuid[], 'cash')$$, '%超过借阅上限%');
select test.expect_error($$select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'SGD', '[{"book_id":"b0000000-0000-0000-0000-000000000004","qty":2}]', 'cash')$$, '%库存不足%');

-- 还书：损坏扣 S$2，退 S$3
select bookstore.return_loan(
  (select id from bookstore.loans where book_id = 'b0000000-0000-0000-0000-000000000004' and status = 'borrowed'),
  'cash', 2, '封面破损');
select test.eq((select on_loan_qty from bookstore.books where id = 'b0000000-0000-0000-0000-000000000004'), 0, '归还后在借数 −1');
select test.eq((select amount_due from bookstore.payments where type = 'deposit_refund'), 3::numeric, '退还押金 S$3');
select test.eq((select amount_due from bookstore.payments where type = 'deposit_deduct'), 2::numeric, '扣除押金 S$2 记账');
select test.expect_error(format('select bookstore.return_loan(%L)', (select id from bookstore.loans where book_id = 'b0000000-0000-0000-0000-000000000004')), '%已处理过%');
reset role;

\echo '== 逾期拦截与丢失'
update bookstore.loans set due_date = bookstore.store_today(store_id) - 3 where status = 'borrowed';  -- 模拟逾期（以 postgres 身份）
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select test.eq((select overdue_days from bookstore.loan_overview where status = 'borrowed'), 3, '逾期天数');
select test.eq((select overdue_loans from bookstore.member_overview where id = 'c0000000-0000-0000-0000-000000000001'), 1::bigint, '会员逾期数');
select test.expect_error($$select bookstore.lend_books('c0000000-0000-0000-0000-000000000001', array['b0000000-0000-0000-0000-000000000002']::uuid[], 'cash')$$, '%逾期未还%');
select bookstore.return_loan(
  (select id from bookstore.loans where status = 'borrowed'), 'cash', null, null, true);
select test.eq((select stock_qty from bookstore.books where id = 'b0000000-0000-0000-0000-000000000001'), 4, '丢失后库存 −1');
select test.eq((select status::text from bookstore.loans where book_id = 'b0000000-0000-0000-0000-000000000001'), 'lost', '借阅标记丢失');

\echo '== 每日汇总'
select test.eq((select sum(amount_due) from bookstore.daily_payment_summary where type = 'sale' and currency = 'SGD'), 69.30, '当日新币书款（不含作废）');
select test.eq((select sum(tip_amount) from bookstore.daily_payment_summary where currency = 'SGD'), 0.70, '当日新币小费');

\echo '== 应还日期不晚于会员到期日'
reset role;
update bookstore.members set expires_at = bookstore.store_today(store_id) + 5
 where id = 'c0000000-0000-0000-0000-000000000001';   -- 以 postgres 身份模拟会员 5 天后到期
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
create temp table lend2 as
select bookstore.lend_books('c0000000-0000-0000-0000-000000000001',
  array['b0000000-0000-0000-0000-000000000002']::uuid[], 'cash') as r;
select test.eq((select (r->>'due_date')::date from lend2), bookstore.store_today('11111111-1111-1111-1111-111111111111') + 5, '会员 5 天后到期：应还日期 = 会员到期日');
select test.eq((select due_date from bookstore.loans where id = (select (r->'loan_ids'->>0)::uuid from lend2)),
  bookstore.store_today('11111111-1111-1111-1111-111111111111') + 5, '借阅记录的应还日期同样封顶');
reset role;

\echo '== 存储路径隔离'
reset role;
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
insert into storage.objects (bucket_id, name) values ('bookstore-receipts', '11111111-1111-1111-1111-111111111111/sale-2.jpg');
select test.expect_error($$insert into storage.objects (bucket_id, name) values ('bookstore-receipts', '22222222-2222-2222-2222-222222222222/x.jpg')$$, '%row-level security%');
select test.expect_error($$select bookstore.create_sale('11111111-1111-1111-1111-111111111111', 'SGD', '[{"book_id":"b0000000-0000-0000-0000-000000000002","qty":1}]', 'paynow', null, null, null, array['22222222-2222-2222-2222-222222222222/x.jpg'])$$, '%凭据路径%');
reset role;

\echo '== B 店店长看不到 A 店数据'
select test.login('00000000-0000-0000-0000-0000000000a4');
set role authenticated;
select test.eq((select count(*) from bookstore.books), 0::bigint, 'B 店看不到 A 店书籍');
select test.eq((select count(*) from bookstore.payments), 0::bigint, 'B 店看不到 A 店收款');
select test.eq((select count(*) from storage.objects), 0::bigint, 'B 店看不到 A 店凭据文件');
select test.expect_error($$select bookstore.receive_stock('b0000000-0000-0000-0000-000000000001', 1)$$, '%无权访问%');
select test.eq(bookstore.current_rate('11111111-1111-1111-1111-111111111111'), null::numeric, 'B 店读不到 A 店汇率');
reset role;

\echo '== 自助开店：注册后提交申请'
select test.login('00000000-0000-0000-0000-0000000000a6');
set role authenticated;
select test.expect_error($$select bookstore.apply_for_store('  ', '小周')$$, '%书店名称%');
select test.expect_error($$select bookstore.apply_for_store('周末书屋', '')$$, '%姓名%');
create temp table app6 as
select bookstore.apply_for_store('周末书屋', '小周', '牛车水 1 号', '+65 8888 0001', '想开一家二手书店') as id;
select test.eq((select approval_status::text from bookstore.my_store_application()), 'pending', '申请后为待审核');
select test.eq((select is_applicant from bookstore.my_store_application()), true, '申请人能看到自己的申请');
select test.eq((select role::text from bookstore.staff where id = '00000000-0000-0000-0000-0000000000a6'), 'owner', '申请人成为该店店长');
select test.eq((select must_change_password from bookstore.staff where id = '00000000-0000-0000-0000-0000000000a6'), false, '自己设的密码，不用强制修改');
select test.eq((select count(*) from bookstore.stores), 0::bigint, '待审核的书店还不能使用');
select test.eq(bookstore.my_store_id(), null::uuid, '待审核时没有可访问的书店');
select test.expect_error(format($$insert into bookstore.books (store_id, isbn13, title, price_sgd) values (%L, '9787506365437', 'x', 1)$$, (select id from app6)), '%row-level security%');
select test.expect_error(format('select bookstore.set_today_rate(%L, 5)', (select id from app6)), '%无权访问%');
select test.expect_error($$select bookstore.apply_for_store('另一家', '小周')$$, '%正在审核中%');
select test.expect_error($$select bookstore.list_store_applications()$$, '%只有平台管理员%');
select test.expect_error(format('select bookstore.review_store_application(%L, true)', (select id from app6)), '%只有平台管理员%');
reset role;
select test.login('00000000-0000-0000-0000-0000000000a7');
set role authenticated;
create temp table app7 as select bookstore.apply_for_store('海边书店', '阿海') as id;
reset role;
select test.login('00000000-0000-0000-0000-0000000000a2');
set role authenticated;
select test.expect_error($$select bookstore.apply_for_store('小树二店', '林店长')$$, '%已经开通%');
select test.expect_error($$select bookstore.review_store_application('11111111-1111-1111-1111-111111111111', true)$$, '%只有平台管理员%');
reset role;

\echo '== 平台管理员：只能审核开店申请，不能访问任何书店数据'
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
select test.expect_error($$select bookstore.apply_for_store('平台自营书店', '管理员')$$, '%平台管理员账号不能开店%');
select test.eq((select count(*) from bookstore.list_store_applications('pending')), 2::bigint, '待审核申请 2 个');
select test.eq((select count(*) from bookstore.list_store_applications()), 4::bigint, '全部申请（含已通过的书店）');
select test.eq((select applicant_email from bookstore.list_store_applications('pending') where store_id = (select id from app6)), 'new-a@test', '能看到申请人邮箱');
select test.eq((select applicant_name from bookstore.list_store_applications('pending') where store_id = (select id from app6)), '小周', '能看到申请人姓名');
select test.eq((select count(*) from bookstore.stores), 0::bigint, '平台管理员看不到书店资料与设置');
select test.eq((select count(*) from bookstore.books) + (select count(*) from bookstore.members)
             + (select count(*) from bookstore.payments) + (select count(*) from bookstore.sales)
             + (select count(*) from bookstore.loans) + (select count(*) from bookstore.stock_movements)
             + (select count(*) from bookstore.exchange_rates) + (select count(*) from bookstore.membership_plans)
             + (select count(*) from bookstore.payment_proofs) + (select count(*) from bookstore.memberships),
             0::bigint, '平台管理员看不到书籍、会员、收款、销售、借阅等任何经营数据');
select test.eq((select count(*) from bookstore.book_prices) + (select count(*) from bookstore.member_overview)
             + (select count(*) from bookstore.loan_overview) + (select count(*) from bookstore.daily_payment_summary),
             0::bigint, '平台管理员通过视图也看不到');
select test.eq((select count(*) from bookstore.staff), 1::bigint, '平台管理员只能看到自己的账号');
select test.eq((select count(*) from storage.objects), 0::bigint, '平台管理员看不到凭据文件');
select test.eq(bookstore.current_rate('11111111-1111-1111-1111-111111111111'), null::numeric, '平台管理员读不到书店汇率');
select test.expect_error($$select bookstore.receive_stock('b0000000-0000-0000-0000-000000000001', 1)$$, '%无权访问%');
select test.expect_error($$select bookstore.set_today_rate('11111111-1111-1111-1111-111111111111', 5)$$, '%无权访问%');
select test.expect_error($$insert into bookstore.stores (name) values ('x')$$, '%permission denied%');
select test.expect_error($$update bookstore.stores set status = 'disabled' where id = '22222222-2222-2222-2222-222222222222'$$, '%permission denied%');
select test.expect_error($$insert into bookstore.staff (id, store_id, name, role) values ('00000000-0000-0000-0000-0000000000a5', '11111111-1111-1111-1111-111111111111', 'x', 'staff')$$, '%row-level security%');
select test.expect_error($$insert into storage.objects (bucket_id, name) values ('bookstore-receipts', '11111111-1111-1111-1111-111111111111/x.jpg')$$, '%row-level security%');
select test.expect_error(format('select bookstore.review_store_application(%L, false)', (select id from app7)), '%驳回时请填写原因%');
select bookstore.review_store_application((select id from app6), true);
select bookstore.review_store_application((select id from app7), false, '资料不完整，请补充地址');
select test.expect_error(format('select bookstore.review_store_application(%L, false, %L)', (select id from app6), 'x'), '%已经审核过%');
select test.eq((select count(*) from bookstore.list_store_applications('pending')), 0::bigint, '审核后没有待审核申请');
select test.eq((select count(*) from bookstore.stores), 0::bigint, '审核通过后平台管理员仍然看不到书店资料');
reset role;

\echo '== 审核通过：申请人开始使用书店'
select test.login('00000000-0000-0000-0000-0000000000a6');
set role authenticated;
select test.eq((select count(*) from bookstore.stores), 1::bigint, '审核通过后店长能看到自己的书店');
select test.eq(bookstore.is_store_owner((select id from app6)), true, '申请人是该店店长');
insert into bookstore.books (store_id, isbn13, title, price_sgd)
select id, '9787506365437', '活着', 20 from app6;
select test.eq((select count(*) from bookstore.books), 1::bigint, '新书店只能看到自己的书');
update bookstore.stores set name = '周末书屋·牛车水' where id = (select id from app6);
select test.expect_error($$select bookstore.apply_for_store('第二家', '小周')$$, '%已经开通%');
reset role;

\echo '== 被驳回：看到原因，修改后重新提交'
select test.login('00000000-0000-0000-0000-0000000000a7');
set role authenticated;
select test.eq((select approval_status::text from bookstore.my_store_application()), 'rejected', '申请被驳回');
select test.eq((select review_note from bookstore.my_store_application()), '资料不完整，请补充地址', '申请人能看到驳回原因');
select test.eq((select count(*) from bookstore.stores), 0::bigint, '被驳回的书店不能使用');
select test.eq(bookstore.apply_for_store('海边书店', '阿海', '东海岸路 2 号'), (select id from app7), '重新提交沿用原申请');
select test.eq((select approval_status::text from bookstore.my_store_application()), 'pending', '重新提交后回到待审核');
select test.eq((select review_note from bookstore.my_store_application()), null::text, '重新提交后清空驳回原因');
reset role;

\echo '== 平台管理员停用 / 启用书店'
select test.login('00000000-0000-0000-0000-0000000000a4');
set role authenticated;
select test.expect_error($$select bookstore.set_store_status('22222222-2222-2222-2222-222222222222', false, '自己停用')$$, '%只有平台管理员%');
reset role;
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
select test.expect_error($$select bookstore.set_store_status('22222222-2222-2222-2222-222222222222', false)$$, '%停用时请填写原因%');
select test.expect_error(format('select bookstore.set_store_status(%L, false, %L)', (select id from app7), 'x'), '%已审核通过%');
select test.expect_error($$select bookstore.set_store_status('22222222-2222-2222-2222-222222222222', true)$$, '%已经是启用状态%');
select bookstore.set_store_status('22222222-2222-2222-2222-222222222222', false, '多次投诉，暂停使用');
select test.eq((select store_status::text from bookstore.list_store_applications() where store_id = '22222222-2222-2222-2222-222222222222'), 'disabled', '列表显示已停用');
select test.eq((select disabled_reason from bookstore.list_store_applications() where store_id = '22222222-2222-2222-2222-222222222222'), '多次投诉，暂停使用', '列表显示停用原因');
select test.expect_error($$select bookstore.set_store_status('22222222-2222-2222-2222-222222222222', false, '再停')$$, '%已经停用%');
select test.eq((select count(*) from bookstore.stores), 0::bigint, '停用权限不带来任何书店数据访问');
reset role;

\echo '== 停用书店后，该店管理员失去访问并看到原因'
select test.login('00000000-0000-0000-0000-0000000000a4');
set role authenticated;
select test.eq((select count(*) from bookstore.stores), 0::bigint, '停用书店的店长看不到任何数据');
select test.eq((select store_status::text from bookstore.my_store_application()), 'disabled', '店长看到书店已停用');
select test.eq((select disabled_reason from bookstore.my_store_application()), '多次投诉，暂停使用', '店长看到停用原因');
select test.expect_error($$update bookstore.stores set disabled_reason = null where id = '22222222-2222-2222-2222-222222222222'$$, '%permission denied%');
reset role;

\echo '== 重新启用后恢复访问'
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
select bookstore.set_store_status('22222222-2222-2222-2222-222222222222', true);
reset role;
select test.login('00000000-0000-0000-0000-0000000000a4');
set role authenticated;
select test.eq((select count(*) from bookstore.stores), 1::bigint, '重新启用后店长恢复访问');
select test.eq((select disabled_reason from bookstore.stores), null::text, '启用后清空停用原因');
reset role;

\echo '== 平台管理员看到书店最近使用时间（登录或打开系统，取该店所有人员中最晚的）'
update auth.users set last_sign_in_at = '2026-01-05 10:00+08' where id = '00000000-0000-0000-0000-0000000000a2';
update auth.users set last_sign_in_at = '2026-03-01 09:00+08' where id = '00000000-0000-0000-0000-0000000000a3';
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
select test.eq((select last_active_at from bookstore.list_store_applications() where store_id = '11111111-1111-1111-1111-111111111111'),
               '2026-03-01 09:00+08'::timestamptz, '取店长、店员中最晚的登录时间');
select test.eq((select last_active_at from bookstore.list_store_applications() where store_id = (select id from app7)),
               null::timestamptz, '从没登录过的书店没有使用时间');
select bookstore.touch_last_active();
select test.eq((select last_active_at from bookstore.list_store_applications() where store_id = '11111111-1111-1111-1111-111111111111'),
               '2026-03-01 09:00+08'::timestamptz, '平台管理员自己打开系统不算书店使用');
select test.expect_error($$select * from bookstore.staff_activity$$, '%permission denied%');
reset role;
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select bookstore.touch_last_active();
select test.expect_error($$select * from bookstore.staff_activity$$, '%permission denied%');
select test.expect_error($$insert into bookstore.staff_activity values ('00000000-0000-0000-0000-0000000000a3', now() + interval '1 year')$$, '%permission denied%');
select test.expect_error($$select bookstore.list_store_applications()$$, '%只有平台管理员%');
reset role;
select test.eq((select last_active_at from bookstore.staff_activity where staff_id = '00000000-0000-0000-0000-0000000000a3') > now() - interval '1 minute',
               true, '店员打开系统时记录使用时间');
update bookstore.staff_activity set last_active_at = now() - interval '2 minutes' where staff_id = '00000000-0000-0000-0000-0000000000a3';
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select bookstore.touch_last_active();
reset role;
select test.eq((select last_active_at from bookstore.staff_activity where staff_id = '00000000-0000-0000-0000-0000000000a3') < now() - interval '90 seconds',
               true, '5 分钟内重复打开不再写入');
update bookstore.staff_activity set last_active_at = now() - interval '10 minutes' where staff_id = '00000000-0000-0000-0000-0000000000a3';
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select bookstore.touch_last_active();
reset role;
select test.eq((select last_active_at from bookstore.staff_activity where staff_id = '00000000-0000-0000-0000-0000000000a3') > now() - interval '1 minute',
               true, '超过 5 分钟后再次打开会更新');
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
select test.eq((select last_active_at from bookstore.list_store_applications() where store_id = '11111111-1111-1111-1111-111111111111') > now() - interval '1 minute',
               true, '列表显示店员最近一次打开系统的时间');
select test.eq((select count(*) from bookstore.stores), 0::bigint, '使用时间不带来任何书店数据访问');
reset role;

\echo 'ALL TESTS PASSED'
