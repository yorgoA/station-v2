-- 012_rounding_and_discounts.sql
-- Brings bill totals in line with Hewis, the system Station V2 replaces:
--
-- 1. Rounding (on/off). A single settings row says whether bill totals are
--    rounded UP to the next `rounding_step` LBP (1,000 by default), as Hewis
--    does. Off by default, so applying this migration changes nothing until a
--    manager switches it on in Settings > Pricing.
-- 2. Customer discount: a fixed amount (discount_value) and/or a percentage
--    (discount_percent) taken off every new bill of that customer.
-- 3. Bills keep how they were priced: subtotal_amount (before rounding and
--    discount), discount_amount, and rounding_step_snapshot (NULL = not
--    rounded). Like the other pricing fields, they are frozen once written.
--
-- The calculation, in bill_total_with_discount() below and in
-- applyDiscountAndRounding() in apps/web/lib/reports/pricing.ts:
--   subtotal = ampere fee + kWh x kWh price (per billing type, as before)
--   discount = discount_value + subtotal x discount_percent / 100
--   rounding off: total = max(0, subtotal - discount)
--   rounding on:  x     = max(0, roundUp(subtotal) - discount)
--                 total = x when x < step (kept as is), else roundUp(x)
-- Checked against 13,082 real Hewis invoices (scripts/hewis-parity.ts).
--
-- Only batches approved after this migration are affected: approved bills
-- never change.
--
-- Run manually with psql (take a backup first, there is no staging copy):
--   psql "$DATABASE_URL" -f 012_rounding_and_discounts.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

-- 1. Rounding setting (one row)
create table if not exists billing_settings (
  id boolean primary key default true check (id),
  rounding_enabled boolean not null default false,
  rounding_step integer not null default 1000 check (rounding_step > 0),
  updated_by_user_id uuid references app_users(id),
  updated_at timestamptz not null default now()
);

insert into billing_settings (id) values (true) on conflict (id) do nothing;

alter table billing_settings enable row level security;

-- 2. Customer discount
alter table customers
  add column if not exists discount_value numeric(14,2) not null default 0,
  add column if not exists discount_percent numeric(5,2) not null default 0;

alter table customers drop constraint if exists customers_discount_value_check;
alter table customers add constraint customers_discount_value_check check (discount_value >= 0);
alter table customers drop constraint if exists customers_discount_percent_check;
alter table customers
  add constraint customers_discount_percent_check check (discount_percent >= 0 and discount_percent <= 100);

-- 3. How each bill was priced
alter table bills
  add column if not exists subtotal_amount numeric(14,2),
  add column if not exists discount_amount numeric(14,2) not null default 0,
  add column if not exists rounding_step_snapshot integer;

-- Subtotal -> (discount, total). Mirrors applyDiscountAndRounding() in
-- apps/web/lib/reports/pricing.ts: keep both in sync.
create or replace function bill_total_with_discount(
  p_subtotal numeric,
  p_discount_value numeric,
  p_discount_percent numeric,
  p_rounding_step integer
)
returns table (discount numeric, total numeric)
language plpgsql
immutable
as $$
declare
  v_discount numeric;
  v_rounded numeric;
  v_left numeric;
begin
  v_discount := round(coalesce(p_discount_value, 0) + p_subtotal * coalesce(p_discount_percent, 0) / 100, 2);

  if p_rounding_step is null then
    discount := v_discount;
    total := greatest(0, round(p_subtotal - v_discount, 2));
    return next;
    return;
  end if;

  v_rounded := ceil(p_subtotal / p_rounding_step) * p_rounding_step;
  v_left := greatest(0, round(v_rounded - v_discount, 2));
  discount := v_discount;
  if v_left < p_rounding_step then
    total := v_left;
  else
    total := ceil(v_left / p_rounding_step) * p_rounding_step;
  end if;
  return next;
end;
$$;

create or replace function approve_billing_batch(p_batch_id uuid, p_actor_user_id uuid)
returns void
language plpgsql
as $$
declare
  v_batch billing_batches%rowtype;
  v_kwh_price numeric;
  v_rounding_step integer;
  v_item record;
  v_billing_type_key text;
  v_ampere_price numeric;
  v_subtotal numeric;
  v_discount numeric;
  v_amount numeric;
  v_ampere_snapshot numeric;
  v_kwh_snapshot numeric;
begin
  select * into v_batch from billing_batches where id = p_batch_id for update;
  if not found then
    raise exception 'Batch % not found', p_batch_id;
  end if;
  if v_batch.status <> 'pending_review' then
    raise exception 'Batch % is % and cannot be approved (must be pending_review)', p_batch_id, v_batch.status;
  end if;

  select kwh_price into v_kwh_price
  from monthly_kwh_tariffs
  where month_key = v_batch.month_key;
  if v_kwh_price is null then
    raise exception 'No kWh price set for month %; set it in Settings before approving', v_batch.month_key;
  end if;

  select case when rounding_enabled then rounding_step end into v_rounding_step
  from billing_settings
  where id;

  for v_item in
    select
      bbi.id,
      bbi.customer_id,
      bbi.previous_counter,
      bbi.new_counter,
      bbi.consumption_kwh,
      bbi.is_free_customer_snapshot,
      bbi.billing_type_id_snapshot,
      c.subscribed_ampere,
      c.fixed_monthly_amount,
      c.discount_value,
      c.discount_percent
    from billing_batch_items bbi
    join customers c on c.id = bbi.customer_id
    where bbi.batch_id = p_batch_id
  loop
    select key into v_billing_type_key from billing_types where id = v_item.billing_type_id_snapshot;
    if v_billing_type_key is null then
      raise exception 'Item % has no resolvable billing type', v_item.id;
    end if;

    v_ampere_snapshot := null;
    v_kwh_snapshot := null;

    if v_item.is_free_customer_snapshot then
      v_subtotal := 0;
    elsif v_billing_type_key = 'metered' then
      v_kwh_snapshot := v_kwh_price;
      v_subtotal := v_item.consumption_kwh * v_kwh_price;
    elsif v_billing_type_key = 'amp-only' then
      if v_item.subscribed_ampere is null then
        raise exception 'Customer % has no subscribed_ampere for amp-only billing (item %)', v_item.customer_id, v_item.id;
      end if;
      v_ampere_price := get_ampere_price(v_item.subscribed_ampere);
      if v_ampere_price is null then
        raise exception 'No ampere price tiers configured; cannot price item %', v_item.id;
      end if;
      v_ampere_snapshot := v_ampere_price;
      v_subtotal := v_ampere_price;
    elsif v_billing_type_key = 'both' then
      if v_item.subscribed_ampere is null then
        raise exception 'Customer % has no subscribed_ampere for combined billing (item %)', v_item.customer_id, v_item.id;
      end if;
      v_ampere_price := get_ampere_price(v_item.subscribed_ampere);
      if v_ampere_price is null then
        raise exception 'No ampere price tiers configured; cannot price item %', v_item.id;
      end if;
      v_ampere_snapshot := v_ampere_price;
      v_kwh_snapshot := v_kwh_price;
      v_subtotal := v_ampere_price + v_item.consumption_kwh * v_kwh_price;
    elsif v_billing_type_key = 'fixed-monthly' then
      v_subtotal := coalesce(v_item.fixed_monthly_amount, 0);
    else
      raise exception 'Unknown billing type % for item %', v_billing_type_key, v_item.id;
    end if;

    if v_subtotal is null or v_subtotal < 0 then
      raise exception 'Computed an invalid amount for item %', v_item.id;
    end if;

    if v_item.is_free_customer_snapshot then
      v_discount := 0;
      v_amount := 0;
    else
      select t.discount, t.total into v_discount, v_amount
      from bill_total_with_discount(v_subtotal, v_item.discount_value, v_item.discount_percent, v_rounding_step) t;
    end if;

    update billing_batch_items
    set ampere_price_snapshot = v_ampere_snapshot,
        kwh_price_snapshot = v_kwh_snapshot
    where id = v_item.id;

    insert into bills (
      customer_id, month_key, region_id, billing_batch_id,
      previous_counter, new_counter, consumption_kwh,
      amount, paid_amount, remaining_amount, status,
      ampere_price_snapshot, kwh_price_snapshot,
      subtotal_amount, discount_amount, rounding_step_snapshot
    )
    values (
      v_item.customer_id, v_batch.month_key, v_batch.region_id, v_batch.id,
      v_item.previous_counter, v_item.new_counter, v_item.consumption_kwh,
      v_amount, 0, v_amount, 'unpaid',
      v_ampere_snapshot, v_kwh_snapshot,
      round(v_subtotal, 2), v_discount, case when v_item.is_free_customer_snapshot then null else v_rounding_step end
    );
  end loop;

  update billing_batches
  set status = 'approved_posted',
      reviewed_by_user_id = p_actor_user_id,
      reviewed_at = now()
  where id = p_batch_id;

  insert into billing_batch_events (batch_id, from_status, to_status, actor_user_id, note)
  values (p_batch_id, 'pending_review', 'approved_posted', p_actor_user_id, 'Approved via approve_billing_batch()');
end;
$$;

-- The new pricing columns are frozen like the old ones.
create or replace function block_bill_pricing_mutation()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'bills cannot be deleted';
  end if;

  if tg_op = 'UPDATE' then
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

commit;
