-- 015_validate_qr_collection.sql
-- One database function that confirms a collector log as a payment, all or
-- nothing. It replaces two separate steps in the app (mark the log validated,
-- then record the payment) that could leave a validated log with no payment,
-- and it fixes three mistakes on the way:
--   * dollars were recorded as if they were LBP (300 USD took 300 LBP off the bill);
--   * a log could be confirmed twice;
--   * a corrected customer number still paid the customer scanned first.
--
-- Adds a function only: no table and no row is changed. Needs 014 (payments in
-- parts) to be applied first, for payments.received_on. Safe to run before or
-- after the app is updated; until it is run, confirming a collection answers
-- with a message asking for this migration.
--
-- Run manually with psql:
--   psql "$DATABASE_URL" -f 015_validate_qr_collection.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

-- Confirms one collector log as a payment, all or nothing: either the payment
-- is recorded AND the log is marked validated, or neither happens.
--   * A log can be confirmed once.
--   * The customer who pays is the one on the log after any correction.
--   * Dollars are converted at the dollar rate saved for the bill's month
--     (monthly_kwh_tariffs.usd_rate), never recorded as if they were LBP.
--     Dollars equal, to the cent, to what is still owed (the dollar line
--     printed on the bill) settle the bill exactly, with no rounding left over.
--   * The payment goes to the month on the log, as before, and is refused when
--     it is more than what that bill still owes. Its received_on is the day the
--     collector scanned the bill.
-- Pass NULL for a value the employee did not change.
create or replace function validate_qr_collection(
  p_log_id uuid,
  p_customer_number text,
  p_month_key text,
  p_collected_amount numeric,
  p_currency text,
  p_modification_reason text,
  p_actor_user_id uuid
)
returns jsonb
language plpgsql
as $$
declare
  v_log qr_collection_logs%rowtype;
  v_customer_id uuid;
  v_customer_number text;
  v_customer_name text;
  v_region_id uuid;
  v_month text;
  v_amount numeric;
  v_currency text;
  v_modified boolean;
  v_reason text;
  v_rate numeric;
  v_remaining numeric;
  v_amount_lbp numeric;
  v_notes text;
  v_payment_id uuid;
begin
  select * into v_log from qr_collection_logs where id = p_log_id for update;
  if not found then
    raise exception 'QR log not found.' using errcode = 'P0002';
  end if;
  if v_log.status <> 'pending_employee_validation' then
    raise exception 'This collection was already confirmed.';
  end if;

  v_customer_number := coalesce(nullif(trim(p_customer_number), ''), v_log.customer_number);
  v_month := coalesce(nullif(trim(p_month_key), ''), v_log.month_key);
  v_amount := coalesce(p_collected_amount, v_log.collected_amount);
  v_currency := upper(coalesce(nullif(trim(p_currency), ''), v_log.currency, 'LBP'));

  if v_amount is null or v_amount <= 0 then
    raise exception 'Collected amount must be greater than 0.';
  end if;
  if v_currency not in ('LBP', 'USD') then
    raise exception 'Currency must be LBP or USD.';
  end if;
  if v_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$' then
    raise exception 'The month must look like 2026-08.';
  end if;

  v_modified := v_customer_number is distinct from v_log.customer_number
    or v_month is distinct from v_log.month_key
    or v_amount is distinct from v_log.collected_amount
    or v_currency is distinct from upper(v_log.currency);
  v_reason := nullif(trim(coalesce(p_modification_reason, '')), '');
  if v_modified and v_reason is null then
    raise exception 'Modification reason is required.';
  end if;

  if v_customer_number is distinct from v_log.customer_number then
    select id, full_name, region_id
      into v_customer_id, v_customer_name, v_region_id
    from customers
    where customer_number = v_customer_number;
    if not found then
      raise exception 'No customer has the number %.', v_customer_number;
    end if;
  else
    v_customer_id := v_log.customer_id;
    v_customer_name := v_log.customer_name;
    v_region_id := v_log.region_id;
  end if;

  -- One payment at a time per customer, as in record_customer_payment().
  perform 1 from customers where id = v_customer_id for update;

  if v_currency = 'USD' then
    select usd_rate into v_rate from monthly_kwh_tariffs where month_key = v_month;
    if v_rate is null or v_rate <= 0 then
      raise exception 'No dollar rate is saved for %. Save it with that month''s kWh price, or enter the amount in LBP.', v_month;
    end if;
    select remaining_amount into v_remaining
    from bills
    where customer_id = v_customer_id and month_key = v_month
    for update;
    if v_remaining is not null and round(v_remaining / v_rate, 2) = round(v_amount, 2) then
      v_amount_lbp := v_remaining;
    else
      v_amount_lbp := round(v_amount * v_rate, 2);
    end if;
    v_notes := format('Validated from qr_collection_logs:%s (%s USD at %s LBP)', v_log.id, v_amount, v_rate);
  else
    v_amount_lbp := v_amount;
    v_notes := format('Validated from qr_collection_logs:%s', v_log.id);
  end if;

  -- Raises (and so undoes everything above) when there is no bill for that
  -- month or the amount is more than what is still owed.
  v_payment_id := record_payment(
    v_customer_id, v_month, v_amount_lbp, 'collector_qr',
    v_log.employee_receipt_image_name, v_notes, p_actor_user_id
  );
  -- The real day the money was taken, in the station's time.
  update payments
  set received_on = (v_log.scanned_at at time zone 'Asia/Beirut')::date
  where id = v_payment_id;

  update qr_collection_logs
  set customer_id = v_customer_id,
      customer_number = v_customer_number,
      customer_name = v_customer_name,
      region_id = v_region_id,
      month_key = v_month,
      collected_amount = v_amount,
      currency = v_currency,
      status = 'validated_by_employee',
      modified_by_employee = v_modified,
      modification_reason = case when v_modified then v_reason else null end,
      validated_by_employee_at = now()
  where id = v_log.id;

  return jsonb_build_object(
    'payment_id', v_payment_id,
    'amount_lbp', v_amount_lbp,
    'collected_amount', v_amount,
    'currency', v_currency,
    'usd_rate', v_rate
  );
end;
$$;

commit;

-- Lets the API see the new function at once.
notify pgrst, 'reload schema';
