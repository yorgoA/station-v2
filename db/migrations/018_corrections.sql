-- 018_corrections.sql
-- Corrections that work. The manager can correct, with a reason:
--   * the reading of a customer's latest bill: the bill is priced again with its
--     own prices (the kWh price, ampere price and rounding kept on the bill);
--   * a payment recorded in this app: its amount is changed or it is cancelled,
--     and the bills it paid follow;
--   * what a bill loaded from the old system counts as paid.
-- Every correction is kept in the corrections table (before, after, why, who),
-- which cannot be changed afterwards.
--
-- Before this, the manager's "Modify" buttons wrote to bills and payments
-- directly: the bill change was refused by the database, and a payment change
-- left its bill untouched.
--
-- Also fixes use_advances_on_new_bill(): the part of an advance used by a new
-- bill kept today's date instead of the day the money came in, so the owner's
-- "today's cash" counted it on the day the bills were posted.
--
-- Only adds a table and functions, and loosens one guard for the correction
-- function: safe to apply before the app is deployed. Safe to run twice.
--
-- Run manually with psql:
--   psql "$DATABASE_URL" -f 018_corrections.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

-- ==========
-- The history of corrections
-- ==========
create table if not exists corrections (
  id uuid primary key default gen_random_uuid(),
  -- reading: a posted reading; payment: a payment recorded in the app;
  -- paid_amount: what an old-system bill counts as paid.
  kind text not null check (kind in ('reading', 'payment', 'paid_amount')),
  customer_id uuid not null references customers(id) on delete restrict,
  bill_id uuid references bills(id) on delete set null,
  month_key text,
  reason text not null check (length(btrim(reason)) >= 3),
  before jsonb not null,
  after jsonb not null,
  actor_user_id uuid references app_users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_corrections_customer on corrections(customer_id, created_at desc);

alter table corrections enable row level security;

create or replace function block_corrections_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'the history of corrections cannot be changed';
end;
$$;

drop trigger if exists trg_block_corrections_mutation on corrections;
create trigger trg_block_corrections_mutation
before update or delete on corrections
for each row execute function block_corrections_mutation();

-- ==========
-- Bills stay frozen, except for correct_bill_reading() below, which says so
-- for the length of its own update.
-- ==========
create or replace function block_bill_pricing_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'bills cannot be deleted';
  end if;

  if tg_op = 'UPDATE' then
    if current_setting('station.correcting_bill', true) = 'on' then
      return new;
    end if;
    if old.amount is distinct from new.amount
       or old.consumption_kwh is distinct from new.consumption_kwh
       or old.previous_counter is distinct from new.previous_counter
       or old.new_counter is distinct from new.new_counter
       or old.ampere_price_snapshot is distinct from new.ampere_price_snapshot
       or old.kwh_price_snapshot is distinct from new.kwh_price_snapshot
       or old.subtotal_amount is distinct from new.subtotal_amount
       or old.discount_amount is distinct from new.discount_amount
       or old.rounding_step_snapshot is distinct from new.rounding_step_snapshot
    then
      raise exception 'bill pricing fields are immutable once set; only paid_amount/remaining_amount/status may change';
    end if;
  end if;

  return new;
end;
$$;

-- ==========
-- Money of a customer put where a payment would put it: the oldest unpaid
-- bills first, the rest kept as an advance. Same rule as
-- record_customer_payment(); the day, receipt and recorder are the ones given,
-- so money that is moved keeps the day it came in.
-- ==========
create or replace function apply_customer_money(
  p_customer_id uuid,
  p_amount numeric,
  p_received_on date,
  p_group_id uuid,
  p_method text,
  p_receipt_image_url text,
  p_recorded_by_user_id uuid,
  p_notes text,
  p_created_at timestamptz
)
returns jsonb
language plpgsql
as $$
declare
  v_bill bills%rowtype;
  v_left numeric := round(p_amount, 2);
  v_part numeric;
  v_applied jsonb := '[]'::jsonb;
begin
  if v_left is null or v_left <= 0 then
    return jsonb_build_object('applied', v_applied, 'advance', 0);
  end if;

  for v_bill in
    select * from bills
    where customer_id = p_customer_id and remaining_amount > 0
    order by month_key
    for update
  loop
    exit when v_left <= 0;
    v_part := least(v_left, v_bill.remaining_amount);

    update bills
    set paid_amount = paid_amount + v_part,
        remaining_amount = remaining_amount - v_part,
        status = case when remaining_amount - v_part <= 0 then 'paid' else 'unpaid' end
    where id = v_bill.id;

    insert into payments (customer_id, bill_id, amount, payment_date, received_on, group_id,
      method, receipt_image_url, recorded_by_user_id, notes, created_at)
    values (p_customer_id, v_bill.id, v_part, (v_bill.month_key || '-07')::date, p_received_on, p_group_id,
      p_method, p_receipt_image_url, p_recorded_by_user_id, p_notes, coalesce(p_created_at, now()));

    v_applied := v_applied || jsonb_build_object('monthKey', v_bill.month_key, 'amount', v_part);
    v_left := v_left - v_part;
  end loop;

  if v_left > 0 then
    insert into payments (customer_id, bill_id, amount, payment_date, received_on, group_id, is_advance,
      method, receipt_image_url, recorded_by_user_id, notes, created_at)
    values (p_customer_id, null, v_left,
      coalesce(p_received_on, (now() at time zone 'Asia/Beirut')::date), p_received_on, p_group_id, true,
      p_method, p_receipt_image_url, p_recorded_by_user_id, p_notes, coalesce(p_created_at, now()));
  end if;

  return jsonb_build_object('applied', v_applied, 'advance', v_left);
end;
$$;

-- ==========
-- Correct the reading of a customer's latest bill.
--   * The bill is priced again as approve_billing_batch() priced it, with the
--     prices kept on the bill. A bill with no kWh price (fixed amount, ampere
--     only, free) keeps its amount: only the counters and the kWh change.
--   * The discount: the customer's discount if it is still the one the bill
--     was made with, otherwise the amount taken off stays as it was.
--   * If more was already paid than the corrected bill, the extra goes to the
--     customer's other unpaid bills, then stays as an advance for the next one.
--   * A reading already entered for a later month starts from the new counter.
-- p_previous_counter: NULL keeps it; it can change on a customer's first bill only.
-- p_dry_run: works everything out and writes nothing (the preview on screen).
-- ==========
create or replace function correct_bill_reading(
  p_bill_id uuid,
  p_new_counter numeric,
  p_previous_counter numeric,
  p_reason text,
  p_actor_user_id uuid,
  p_dry_run boolean default false
)
returns jsonb
language plpgsql
as $$
declare
  v_bill bills%rowtype;
  v_customer customers%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_previous numeric;
  v_kwh numeric;
  v_item record;
  v_free boolean;
  v_old_subtotal numeric;
  v_plain numeric;
  v_subtotal numeric;
  v_discount_value numeric := 0;
  v_discount_percent numeric := 0;
  v_discount numeric;
  v_amount numeric;
  v_paid numeric;
  v_excess numeric;
  v_remaining numeric;
  v_status text;
  v_rows_total numeric;
  v_payment payments%rowtype;
  v_left numeric;
  v_part numeric;
  v_moved jsonb;
  v_to_bills numeric := 0;
  v_kept numeric := 0;
  v_before jsonb;
  v_after jsonb;
begin
  select * into v_bill from bills where id = p_bill_id;
  if not found then
    raise exception 'This bill does not exist.';
  end if;
  -- One change at a time per customer, as in record_customer_payment().
  select * into v_customer from customers where id = v_bill.customer_id for update;
  select * into v_bill from bills where id = p_bill_id for update;

  if not p_dry_run and (v_reason is null or length(v_reason) < 3) then
    raise exception 'Say why the reading is corrected.';
  end if;
  if exists (select 1 from bills where customer_id = v_bill.customer_id and month_key > v_bill.month_key) then
    raise exception 'Only the latest bill of a customer can be corrected. A wrong reading in an earlier month is already made up in the bill that followed.';
  end if;

  v_previous := coalesce(p_previous_counter, v_bill.previous_counter);
  if v_previous <> v_bill.previous_counter
     and exists (select 1 from bills where customer_id = v_bill.customer_id and month_key < v_bill.month_key) then
    raise exception 'The counter before can only be corrected on the first bill of a customer.';
  end if;
  if p_new_counter is null or p_new_counter < 0 or v_previous < 0 then
    raise exception 'Enter the counter as a number.';
  end if;
  if p_new_counter < v_previous then
    raise exception 'The counter cannot be lower than the one before (%).', trim_scale(v_previous);
  end if;
  if p_new_counter = v_bill.new_counter and v_previous = v_bill.previous_counter then
    return jsonb_build_object('changed', false);
  end if;
  v_kwh := p_new_counter - v_previous;

  -- A reading already entered for a later month, not posted yet, starts from this counter.
  for v_item in
    select i.new_counter, i.previous_counter, b.month_key
    from billing_batch_items i
    join billing_batches b on b.id = i.batch_id
    where i.customer_id = v_bill.customer_id
      and b.month_key > v_bill.month_key
      and b.status <> 'approved_posted'
      and i.previous_counter = v_bill.new_counter
  loop
    if v_item.new_counter <> v_item.previous_counter and v_item.new_counter < p_new_counter then
      raise exception 'The reading already entered for % (%) is lower than the corrected counter. Correct that reading first.',
        v_item.month_key, trim_scale(v_item.new_counter);
    end if;
  end loop;

  -- Was the bill charged at all? A bill posted here says so on its reading line;
  -- an old-system bill is free when it charged nothing for what was consumed.
  if v_bill.billing_batch_id is not null then
    select coalesce(bool_or(is_free_customer_snapshot), false) into v_free
    from billing_batch_items
    where batch_id = v_bill.billing_batch_id and customer_id = v_bill.customer_id;
  else
    v_free := coalesce(v_bill.subtotal_amount, v_bill.amount) = 0
      and v_bill.amount = 0
      and (v_bill.consumption_kwh > 0 or v_customer.is_free_customer);
  end if;

  v_old_subtotal := coalesce(v_bill.subtotal_amount, v_bill.amount + v_bill.discount_amount);

  if v_free or v_bill.kwh_price_snapshot is null or v_kwh = v_bill.consumption_kwh then
    -- The amount does not come from the kWh, or the kWh are the same.
    v_subtotal := v_old_subtotal;
    v_discount := v_bill.discount_amount;
    v_amount := v_bill.amount;
  else
    v_plain := coalesce(v_bill.ampere_price_snapshot, 0) + v_bill.consumption_kwh * v_bill.kwh_price_snapshot;
    if abs(v_old_subtotal - round(v_plain, 2)) < 0.005 then
      -- Ampere price + kWh x kWh price, as approve_billing_batch().
      v_subtotal := coalesce(v_bill.ampere_price_snapshot, 0) + v_kwh * v_bill.kwh_price_snapshot;
    else
      -- An old-system bill made of more than that: only the kWh part moves.
      v_subtotal := v_old_subtotal + (v_kwh - v_bill.consumption_kwh) * v_bill.kwh_price_snapshot;
    end if;
    if v_subtotal < 0 then
      raise exception 'This bill cannot be priced again with this counter.';
    end if;

    if v_bill.discount_amount > 0 then
      if round(coalesce(v_customer.discount_value, 0)
           + v_old_subtotal * coalesce(v_customer.discount_percent, 0) / 100, 2) = v_bill.discount_amount then
        v_discount_value := coalesce(v_customer.discount_value, 0);
        v_discount_percent := coalesce(v_customer.discount_percent, 0);
      else
        v_discount_value := v_bill.discount_amount;
      end if;
    end if;

    select t.discount, t.total into v_discount, v_amount
    from bill_total_with_discount(v_subtotal, v_discount_value, v_discount_percent, v_bill.rounding_step_snapshot) t;
  end if;

  v_paid := least(v_bill.paid_amount, v_amount);
  v_excess := v_bill.paid_amount - v_paid;
  v_remaining := v_amount - v_paid;
  v_status := case
    when v_remaining > 0 then 'unpaid'
    when v_amount > 0 then 'paid'
    else v_bill.status
  end;

  v_before := jsonb_build_object(
    'previousCounter', v_bill.previous_counter, 'newCounter', v_bill.new_counter,
    'kwh', v_bill.consumption_kwh, 'subtotal', v_old_subtotal, 'discount', v_bill.discount_amount,
    'amount', v_bill.amount, 'paid', v_bill.paid_amount, 'remaining', v_bill.remaining_amount);
  v_after := jsonb_build_object(
    'previousCounter', v_previous, 'newCounter', p_new_counter,
    'kwh', v_kwh, 'subtotal', round(v_subtotal, 2), 'discount', v_discount,
    'amount', v_amount, 'paid', v_paid, 'remaining', v_remaining, 'paidTooMuch', v_excess);

  if p_dry_run then
    return jsonb_build_object('changed', true, 'monthKey', v_bill.month_key, 'before', v_before, 'after', v_after);
  end if;

  perform set_config('station.correcting_bill', 'on', true);
  update bills
  set previous_counter = v_previous,
      new_counter = p_new_counter,
      consumption_kwh = v_kwh,
      subtotal_amount = round(v_subtotal, 2),
      discount_amount = v_discount,
      amount = v_amount,
      paid_amount = v_paid,
      remaining_amount = v_remaining,
      status = v_status
  where id = v_bill.id;
  perform set_config('station.correcting_bill', 'off', true);

  if v_excess > 0 then
    select coalesce(sum(amount), 0) into v_rows_total from payments where bill_id = v_bill.id;
    if abs(v_rows_total - v_bill.paid_amount) < 0.01 then
      -- The bill's payments add up to what it counted as paid: the extra is
      -- taken out of them, the latest first, and keeps its day and receipt.
      v_left := v_excess;
      for v_payment in
        select * from payments where bill_id = v_bill.id order by created_at desc, id desc for update
      loop
        exit when v_left <= 0;
        v_part := least(v_payment.amount, v_left);
        -- The two parts of a payment that is split stay one payment.
        v_payment.group_id := coalesce(v_payment.group_id, gen_random_uuid());
        if v_part = v_payment.amount then
          delete from payments where id = v_payment.id;
        else
          update payments set amount = amount - v_part, group_id = v_payment.group_id where id = v_payment.id;
        end if;
        v_moved := apply_customer_money(v_bill.customer_id, v_part, v_payment.received_on, v_payment.group_id,
          v_payment.method, v_payment.receipt_image_url, v_payment.recorded_by_user_id, v_payment.notes,
          v_payment.created_at);
        v_kept := v_kept + (v_moved->>'advance')::numeric;
        v_to_bills := v_to_bills + v_part - (v_moved->>'advance')::numeric;
        v_left := v_left - v_part;
      end loop;
    else
      -- An old-system bill whose payments do not add up: the extra becomes a
      -- credit line with no recorder, so it is never counted as cash received.
      v_moved := apply_customer_money(v_bill.customer_id, v_excess, null, gen_random_uuid(),
        'correction', null, null,
        format('Credit: the bill of %s was corrected from %s to %s', v_bill.month_key,
          trim_scale(v_bill.amount), trim_scale(v_amount)),
        now());
      v_kept := (v_moved->>'advance')::numeric;
      v_to_bills := v_excess - v_kept;
    end if;
  end if;
  v_after := v_after || jsonb_build_object('movedToOtherBills', v_to_bills, 'keptAsAdvance', v_kept);

  update billing_batch_items i
  set previous_counter = p_new_counter,
      new_counter = case when i.new_counter = i.previous_counter then p_new_counter else i.new_counter end,
      consumption_kwh = case when i.new_counter = i.previous_counter then 0 else i.new_counter - p_new_counter end,
      calculated_amount = case when i.new_counter = i.previous_counter then 0 else i.new_counter - p_new_counter end
  from billing_batches b
  where b.id = i.batch_id
    and i.customer_id = v_bill.customer_id
    and b.month_key > v_bill.month_key
    and b.status <> 'approved_posted'
    and i.previous_counter = v_bill.new_counter;

  insert into corrections (kind, customer_id, bill_id, month_key, reason, before, after, actor_user_id)
  values ('reading', v_bill.customer_id, v_bill.id, v_bill.month_key, v_reason, v_before, v_after, p_actor_user_id);

  return jsonb_build_object('changed', true, 'monthKey', v_bill.month_key, 'before', v_before, 'after', v_after);
end;
$$;

-- ==========
-- Correct a payment recorded in this app: the amount received becomes
-- p_new_amount (0 cancels it). What it paid is taken back from its bills, then
-- the right amount is put again where a payment goes (apply_customer_money()),
-- with the same day, receipt and recorder.
-- p_payment_id: any line of the payment; lines that share a group_id are one payment.
-- Payments loaded from the old system are not corrected here: they were not
-- kept in step with their bills (see correct_bill_paid()).
-- ==========
create or replace function correct_payment(
  p_payment_id uuid,
  p_new_amount numeric,
  p_reason text,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
as $$
declare
  v_first payments%rowtype;
  v_row record;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_new numeric := round(p_new_amount, 2);
  v_old_total numeric := 0;
  v_before_lines jsonb := '[]'::jsonb;
  v_part numeric;
  v_moved jsonb;
  v_before jsonb;
  v_after jsonb;
begin
  select * into v_first from payments where id = p_payment_id;
  if not found then
    raise exception 'This payment does not exist. It may already have been corrected: reload the page.';
  end if;
  perform 1 from customers where id = v_first.customer_id for update;

  if v_first.recorded_by_user_id is null then
    raise exception 'This line was not recorded as a payment in this app, so it cannot be corrected here.';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'Say why the payment is corrected.';
  end if;
  if v_new is null or v_new < 0 then
    raise exception 'Enter the amount received as a number.';
  end if;

  -- Every line of the payment, the earliest first: its day and receipt are kept.
  for v_row in
    select p.*, b.month_key as bill_month
    from payments p
    left join bills b on b.id = p.bill_id
    where p.customer_id = v_first.customer_id
      and p.recorded_by_user_id is not null
      and (p.id = v_first.id or (v_first.group_id is not null and p.group_id = v_first.group_id))
    order by p.created_at, p.id
    for update of p
  loop
    if v_old_total = 0 then
      v_first.received_on := v_row.received_on;
      v_first.method := v_row.method;
      v_first.receipt_image_url := v_row.receipt_image_url;
      v_first.recorded_by_user_id := v_row.recorded_by_user_id;
      v_first.notes := v_row.notes;
      v_first.created_at := v_row.created_at;
    end if;
    v_old_total := v_old_total + v_row.amount;
    v_before_lines := v_before_lines || jsonb_build_object(
      'monthKey', v_row.bill_month, 'amount', v_row.amount, 'advance', v_row.is_advance);

    if v_row.bill_id is not null then
      update bills
      set paid_amount = paid_amount - least(v_row.amount, paid_amount),
          remaining_amount = remaining_amount + least(v_row.amount, paid_amount),
          status = case when remaining_amount + least(v_row.amount, paid_amount) > 0 then 'unpaid' else status end
      where id = v_row.bill_id;
    end if;
    delete from payments where id = v_row.id;
  end loop;

  if v_new = v_old_total then
    raise exception 'This is already the amount of the payment.';
  end if;

  v_moved := apply_customer_money(v_first.customer_id, v_new, v_first.received_on,
    coalesce(v_first.group_id, gen_random_uuid()), v_first.method, v_first.receipt_image_url,
    v_first.recorded_by_user_id, v_first.notes, v_first.created_at);

  v_before := jsonb_build_object('amount', v_old_total, 'lines', v_before_lines);
  v_after := jsonb_build_object('amount', v_new, 'lines', v_moved->'applied', 'keptAsAdvance', v_moved->'advance');

  insert into corrections (kind, customer_id, bill_id, month_key, reason, before, after, actor_user_id)
  values ('payment', v_first.customer_id, null, null, v_reason, v_before, v_after, p_actor_user_id);

  return jsonb_build_object('changed', true, 'before', v_before, 'after', v_after);
end;
$$;

-- ==========
-- Correct what a bill loaded from the old system counts as paid. The old
-- system did not keep its payments in step with its bills (a payment larger
-- than its bill, a bill paid with no payment kept), so the amount is set on
-- the bill itself and its payment lines are left as they are.
-- It cannot go under what was recorded on the bill in this app (correct that
-- payment instead), nor above the bill.
-- ==========
create or replace function correct_bill_paid(
  p_bill_id uuid,
  p_paid numeric,
  p_reason text,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
as $$
declare
  v_bill bills%rowtype;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_paid numeric := round(p_paid, 2);
  v_recorded numeric;
  v_before jsonb;
  v_after jsonb;
begin
  select * into v_bill from bills where id = p_bill_id;
  if not found then
    raise exception 'This bill does not exist.';
  end if;
  perform 1 from customers where id = v_bill.customer_id for update;
  select * into v_bill from bills where id = p_bill_id for update;

  if v_bill.billing_batch_id is not null then
    raise exception 'This bill was made in this app: correct the payment instead.';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'Say why the paid amount is corrected.';
  end if;
  if v_paid is null or v_paid < 0 then
    raise exception 'Enter the paid amount as a number.';
  end if;
  if v_paid > v_bill.amount then
    raise exception 'The paid amount cannot be more than the bill (%).', trim_scale(v_bill.amount);
  end if;
  select coalesce(sum(amount), 0) into v_recorded
  from payments
  where bill_id = v_bill.id and recorded_by_user_id is not null;
  if v_paid < v_recorded then
    raise exception '% was recorded on this bill in this app. To go under it, correct that payment.', trim_scale(v_recorded);
  end if;
  if v_paid = v_bill.paid_amount then
    return jsonb_build_object('changed', false);
  end if;

  update bills
  set paid_amount = v_paid,
      remaining_amount = amount - v_paid,
      status = case when amount - v_paid > 0 then 'unpaid' when amount > 0 then 'paid' else status end
  where id = v_bill.id;

  v_before := jsonb_build_object('amount', v_bill.amount, 'paid', v_bill.paid_amount, 'remaining', v_bill.remaining_amount);
  v_after := jsonb_build_object('amount', v_bill.amount, 'paid', v_paid, 'remaining', v_bill.amount - v_paid);

  insert into corrections (kind, customer_id, bill_id, month_key, reason, before, after, actor_user_id)
  values ('paid_amount', v_bill.customer_id, v_bill.id, v_bill.month_key, v_reason, v_before, v_after, p_actor_user_id);

  return jsonb_build_object('changed', true, 'monthKey', v_bill.month_key, 'before', v_before, 'after', v_after);
end;
$$;

-- ==========
-- A new bill first uses the customer's advances, oldest first. The part of an
-- advance that is used keeps the day the money came in (created_at), so it is
-- not counted as cash received on the day the bills are posted.
-- ==========
create or replace function use_advances_on_new_bill()
returns trigger
language plpgsql
as $$
declare
  v_payment payments%rowtype;
  v_left numeric := new.remaining_amount;
  v_part numeric;
begin
  perform 1 from customers where id = new.customer_id for update;

  for v_payment in
    select * from payments
    where customer_id = new.customer_id and is_advance
    order by received_on, created_at, id
    for update
  loop
    exit when v_left <= 0;
    v_part := least(v_left, v_payment.amount);

    if v_part = v_payment.amount then
      update payments
      set bill_id = new.id, payment_date = (new.month_key || '-07')::date, is_advance = false
      where id = v_payment.id;
    else
      update payments set amount = amount - v_part where id = v_payment.id;
      insert into payments (customer_id, bill_id, amount, payment_date, received_on, group_id,
        method, receipt_image_url, recorded_by_user_id, notes, created_at)
      values (new.customer_id, new.id, v_part, (new.month_key || '-07')::date, v_payment.received_on,
        v_payment.group_id, v_payment.method, v_payment.receipt_image_url, v_payment.recorded_by_user_id,
        v_payment.notes, v_payment.created_at);
    end if;
    v_left := v_left - v_part;
  end loop;

  if v_left < new.remaining_amount then
    update bills
    set paid_amount = amount - v_left,
        remaining_amount = v_left,
        status = case when v_left <= 0 then 'paid' else 'unpaid' end
    where id = new.id;
  end if;
  return null;
end;
$$;

commit;
