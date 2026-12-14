-- 需求变更（2026-12-14）：借书的应还日期不能晚于会员到期日。
-- 应还日期 = least(今天 + 默认借期, 会员到期日)。
-- 只替换 bookstore.lend_books，其余对象不变；已借出的书应还日期不受影响。
-- 在 Supabase SQL Editor 中执行本文件即可（可重复执行）。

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

  -- 应还日期 = 「今天 + 默认借期」与「会员到期日」中更早的一个（会员到期后不再借阅）
  v_due := least(v_today + v_store.default_loan_days, v_member.expires_at);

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
