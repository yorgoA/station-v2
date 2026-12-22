-- 014_payments_in_parts.sql
-- Customers often pay in several parts, or several months at once. Any amount can
-- now be recorded as it comes in, without choosing a month:
--   * it pays the oldest unpaid bills first;
--   * whatever is left once every bill is paid is kept as an advance;
--   * an advance is used automatically when the customer's next bill is posted.
--
-- Money that covers several bills is stored as one payments row per bill (so
-- each month's "collected" stays right); the rows share a group_id.
--
-- Only adds columns and functions: safe to apply before the app is deployed.
-- (013 is the owner role migration; the two do not depend on each other.)
--
-- Run manually with psql:
--   psql "$DATABASE_URL" -f 014_payments_in_parts.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

alter table payments add column if not exists group_id uuid;
alter table payments add column if not exists received_on date;
alter table payments add column if not exists is_advance boolean not null default false;

create index if not exists idx_payments_group on payments(group_id);
create index if not exists idx_payments_advance on payments(customer_id) where is_advance;

-- p_group_id identifies one entry of the form: sending it twice records it once.
create or replace function record_customer_payment(
  p_customer_id uuid,
  p_amount numeric,
  p_received_on date,
  p_method text,
  p_receipt_image_url text,
  p_notes text,
  p_actor_user_id uuid,
  p_group_id uuid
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
    raise exception 'Payment amount must be greater than 0';
  end if;
  if p_group_id is null or p_received_on is null then
    raise exception 'A payment needs an id and the date it was received';
  end if;

  -- One payment at a time per customer.
  perform 1 from customers where id = p_customer_id for update;
  if not found then
    raise exception 'Customer not found';
  end if;
  if exists (select 1 from payments where group_id = p_group_id) then
    raise exception 'This payment is already recorded';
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

    -- payment_date is the bill's month, as in record_payment(); received_on is the real day.
    insert into payments (customer_id, bill_id, amount, payment_date, received_on, group_id,
      method, receipt_image_url, recorded_by_user_id, notes)
    values (p_customer_id, v_bill.id, v_part, (v_bill.month_key || '-07')::date, p_received_on, p_group_id,
      p_method, p_receipt_image_url, p_actor_user_id, p_notes);

    v_applied := v_applied || jsonb_build_object(
      'monthKey', v_bill.month_key, 'amount', v_part, 'remaining', v_bill.remaining_amount - v_part);
    v_left := v_left - v_part;
  end loop;

  if v_left > 0 then
    insert into payments (customer_id, bill_id, amount, payment_date, received_on, group_id, is_advance,
      method, receipt_image_url, recorded_by_user_id, notes)
    values (p_customer_id, null, v_left, p_received_on, p_received_on, p_group_id, true,
      p_method, p_receipt_image_url, p_actor_user_id, p_notes);
  end if;

  return jsonb_build_object('applied', v_applied, 'advance', v_left);
end;
$$;

-- A new bill first uses the customer's advances, oldest first.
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
        method, receipt_image_url, recorded_by_user_id, notes)
      values (new.customer_id, new.id, v_part, (new.month_key || '-07')::date, v_payment.received_on,
        v_payment.group_id, v_payment.method, v_payment.receipt_image_url, v_payment.recorded_by_user_id,
        v_payment.notes);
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

drop trigger if exists trg_use_advances_on_new_bill on bills;
create trigger trg_use_advances_on_new_bill
after insert on bills
for each row when (new.remaining_amount > 0)
execute function use_advances_on_new_bill();

commit;
