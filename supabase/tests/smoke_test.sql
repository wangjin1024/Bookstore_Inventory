-- 本地冒烟测试：在 stub_supabase.sql + 全部迁移之后执行。
-- 覆盖：多店隔离、角色权限、计价、扫码卖书、小费、作废、开卡续期、借书、还书、押金、逾期拦截、存储路径。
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
--   store A = 1111...  store B = 2222...
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000a1', 'super@test'),
  ('00000000-0000-0000-0000-0000000000a2', 'owner-a@test'),
  ('00000000-0000-0000-0000-0000000000a3', 'staff-a@test'),
  ('00000000-0000-0000-0000-0000000000a4', 'owner-b@test'),
  ('00000000-0000-0000-0000-0000000000a5', 'other-app@test');

-- 初始化平台管理员（在 Supabase SQL 编辑器中执行一次）
insert into bookstore.staff (id, name, role, must_change_password)
values ('00000000-0000-0000-0000-0000000000a1', '平台管理员', 'super_admin', false);

\echo '== 平台管理员：创建书店与管理员'
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
insert into bookstore.stores (id, name) values
  ('11111111-1111-1111-1111-111111111111', '小树书店'),
  ('22222222-2222-2222-2222-222222222222', '南洋书房');
insert into bookstore.staff (id, store_id, name, role) values
  ('00000000-0000-0000-0000-0000000000a2', '11111111-1111-1111-1111-111111111111', '林店长', 'owner'),
  ('00000000-0000-0000-0000-0000000000a3', '11111111-1111-1111-1111-111111111111', '阿明', 'staff'),
  ('00000000-0000-0000-0000-0000000000a4', '22222222-2222-2222-2222-222222222222', '郑老师', 'owner');
select test.eq((select count(*) from bookstore.stores), 2::bigint, '平台管理员能看到所有书店');
reset role;

\echo '== 隔离：其他应用的用户、anon'
select test.login('00000000-0000-0000-0000-0000000000a5');
set role authenticated;
select test.eq((select count(*) from bookstore.stores), 0::bigint, '共用 auth 的其他应用用户看不到书店数据');
select test.expect_error($$insert into bookstore.stores (name) values ('x')$$, '%row-level security%');
reset role;
set role anon;
select test.expect_error('select * from bookstore.books', '%permission denied%');
reset role;

\echo '== A 店店长：设置、汇率、会费方案、书籍'
select test.login('00000000-0000-0000-0000-0000000000a2');
set role authenticated;
update bookstore.stores set member_discount_rate = 0.9, default_deposit = 5
 where id = '11111111-1111-1111-1111-111111111111';
select test.expect_error($$update bookstore.stores set status = 'disabled' where id = '11111111-1111-1111-1111-111111111111'$$, '%平台管理员%');
select test.eq((select count(*) from bookstore.stores), 1::bigint, '店长只能看到自己的书店');
select bookstore.set_today_rate('11111111-1111-1111-1111-111111111111', 5.30);
insert into bookstore.membership_plans (id, store_id, name, duration_months, fee_sgd) values
  ('33333333-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '年卡', 12, 30);
insert into bookstore.books (id, store_id, isbn13, title, author, price_sgd) values
  ('b0000000-0000-0000-0000-000000000001', '11111111-1111-1111-1111-111111111111', '978-7-5404-8764-5', '云边有个小卖部', '张嘉佳', 25.00),
  ('b0000000-0000-0000-0000-000000000002', '11111111-1111-1111-1111-111111111111', '9787208171305', '置身事内', '兰小欢', 32.00),
  ('b0000000-0000-0000-0000-000000000004', '11111111-1111-1111-1111-111111111111', '9787506365437', '活着', '余华', 20.00);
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
update bookstore.books set price_cny_override = 160 where id = 'b0000000-0000-0000-0000-000000000002';

\echo '== 计价'
select test.eq((select price_cny from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 132::numeric, '人民币价 25×5.30=132.5 向下取整为 132');
select test.eq((select member_price_sgd from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 22.50::numeric, '新币会员价 9 折');
select test.eq((select member_price_cny from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 118::numeric, '人民币会员价 132×0.9=118.8 向下取整');
select test.eq((select price_cny from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000002'), 160::numeric, '人民币手动定价优先');
select test.eq((select member_price_sgd from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000003'), 18.00::numeric, '不参与折扣的书会员价 = 原价');
select test.eq((select available_qty from bookstore.book_prices where id = 'b0000000-0000-0000-0000-000000000001'), 6, '可用数');
reset role;

\echo '== A 店店员：权限限制'
select test.login('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select test.expect_error($$update bookstore.books set price_sgd = 1 where id = 'b0000000-0000-0000-0000-000000000001'$$, '%店员不能修改价格%');
select test.expect_error($$update bookstore.books set stock_qty = 99 where id = 'b0000000-0000-0000-0000-000000000001'$$, '%permission denied%');
select test.expect_error($$select bookstore.set_today_rate('11111111-1111-1111-1111-111111111111', 9)$$, '%只有店长%');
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
select test.eq((select (r->>'total')::numeric from sale2), 264::numeric, '非会员人民币 132×2');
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

\echo '== 停用书店后，该店管理员失去访问'
select test.login('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
update bookstore.stores set status = 'disabled' where id = '22222222-2222-2222-2222-222222222222';
reset role;
select test.login('00000000-0000-0000-0000-0000000000a4');
set role authenticated;
select test.eq((select count(*) from bookstore.stores), 0::bigint, '停用书店的店长看不到任何数据');
reset role;

\echo 'ALL TESTS PASSED'
