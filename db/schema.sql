-- Station V2 Postgres schema (draft v1)
-- Goal: preserve V1 billing logic while enabling cleaner workflows.

create extension if not exists "pgcrypto";

-- ==========
-- Enums
-- ==========
do $$
begin
  if not exists (select 1 from pg_type where typname = 'user_role') then
    create type user_role as enum ('manager', 'employee', 'collector', 'owner');
  end if;
  if not exists (select 1 from pg_type where typname = 'billing_batch_status') then
    create type billing_batch_status as enum (
      'draft',
      'pending_review',
      'changes_requested',
      'approved_posted'
    );
  end if;
end $$;

-- ==========
-- Core reference tables
-- ==========
create table if not exists regions (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists monitors (
  id uuid primary key default gen_random_uuid(),
  region_id uuid not null references regions(id) on delete restrict,
  name text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (region_id, name)
);

create table if not exists billing_types (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  label text not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists app_users (
  id uuid primary key default gen_random_uuid(),
  role user_role not null,
  display_name text not null,
  email text unique,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ==========
-- Pricing reference data (drives real bill calculation; see approve_billing_batch())
-- ==========
create table if not exists ampere_price_tiers (
  id uuid primary key default gen_random_uuid(),
  amp integer not null unique check (amp > 0),
  price numeric(14,2) not null check (price >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists monthly_kwh_tariffs (
  month_key text primary key,
  kwh_price numeric(14,2) not null check (kwh_price > 0),
  -- LBP per 1 USD for this month; drives the USD line on the printed bill.
  -- Optional (see migration 010) -- NULL means the bill prints LBP only.
  usd_rate numeric(14,2) check (usd_rate is null or usd_rate > 0),
  entered_by_user_id uuid references app_users(id),
  entered_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);

-- Billing settings (one row). Rounding of bill totals is off by default; when on,
-- totals are rounded UP to the next rounding_step LBP (see bill_total_with_discount()).
create table if not exists billing_settings (
  id boolean primary key default true check (id),
  rounding_enabled boolean not null default false,
  rounding_step integer not null default 1000 check (rounding_step > 0),
  -- LBP for 1 USD, used to show amounts in dollars on the screens. Manager or
  -- employee can change it. It does not touch a bill: the printed bill and a
  -- collector's dollars use the month's own monthly_kwh_tariffs.usd_rate.
  dollar_rate numeric(14,2) not null default 87000 check (dollar_rate > 0),
  dollar_rate_updated_by_user_id uuid references app_users(id),
  dollar_rate_updated_at timestamptz,
  updated_by_user_id uuid references app_users(id),
  updated_at timestamptz not null default now()
);

insert into billing_settings (id) values (true) on conflict (id) do nothing;

-- ==========
-- Customers
-- ==========
create table if not exists customers (
  id uuid primary key default gen_random_uuid(),
  customer_number text not null unique,
  full_name text not null,
  region_id uuid not null references regions(id) on delete restrict,
  monitor_id uuid references monitors(id) on delete set null,
  billing_type_id uuid references billing_types(id) on delete set null,
  box_number text,
  building text,
  phone text,
  subscribed_ampere integer,
  fixed_monthly_amount numeric(14,2) not null default 0,
  is_free_customer boolean not null default false,
  status text not null default 'active',
  old_total_amount numeric(14,2) not null default 0,
  -- Baseline meter reading for this customer's first bill (previous_counter
  -- for their first month). Defaults to 0 for a genuinely new subscriber;
  -- set explicitly when onboarding an existing customer with a real running
  -- meter, so their first bill only charges consumption going forward.
  starting_counter numeric(14,3) not null default 0,
  -- Discount taken off every new bill: a fixed amount and/or a percentage
  -- of the subtotal (see bill_total_with_discount()).
  discount_value numeric(14,2) not null default 0 check (discount_value >= 0),
  discount_percent numeric(5,2) not null default 0 check (discount_percent >= 0 and discount_percent <= 100),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (subscribed_ampere is null or subscribed_ampere > 0),
  check (fixed_monthly_amount >= 0)
);

create index if not exists idx_customers_region on customers(region_id);
create index if not exists idx_customers_status on customers(status);
create index if not exists idx_customers_billing_type on customers(billing_type_id);

-- ==========
-- Billing workflow (draft -> review -> approved)
-- ==========
create table if not exists billing_batches (
  id uuid primary key default gen_random_uuid(),
  month_key text not null, -- format: YYYY-MM
  region_id uuid not null references regions(id) on delete restrict,
  status billing_batch_status not null default 'draft',
  submitted_by_user_id uuid references app_users(id),
  submitted_at timestamptz,
  reviewed_by_user_id uuid references app_users(id),
  reviewed_at timestamptz,
  manager_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  unique (month_key, region_id)
);

create index if not exists idx_billing_batches_month_region on billing_batches(month_key, region_id);
create index if not exists idx_billing_batches_status on billing_batches(status);

create table if not exists billing_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing_batches(id) on delete cascade,
  customer_id uuid not null references customers(id) on delete restrict,
  previous_counter numeric(14,3) not null,
  new_counter numeric(14,3) not null,
  consumption_kwh numeric(14,3) not null,
  calculated_amount numeric(14,2) not null,
  billing_type_id_snapshot uuid references billing_types(id) on delete set null,
  monitor_id_snapshot uuid references monitors(id) on delete set null,
  is_free_customer_snapshot boolean not null default false,
  ampere_price_snapshot numeric(14,2),
  kwh_price_snapshot numeric(14,2),
  -- Exactly 1 image per metered/both item (enforced in the entry UI + the
  -- submissions API). NULL for flat-charge items (fixed-monthly / amp-only),
  -- which carry no meter reading -- see migration 008.
  counter_image_url text,
  counter_image_uploaded_at timestamptz not null default now(),
  -- Employee-proposed correction to a fixed-monthly customer's amount, decided
  -- by the manager during review (see migration 009). NULL amount = no proposal;
  -- NULL decision = manager hasn't decided yet. Approving updates
  -- customers.fixed_monthly_amount going forward, never past bills.
  proposed_fixed_monthly_amount numeric(14,2),
  proposed_fixed_monthly_note text,
  proposed_fixed_monthly_decision text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (new_counter >= previous_counter),
  check (consumption_kwh >= 0),
  check (proposed_fixed_monthly_amount is null or proposed_fixed_monthly_amount > 0),
  check (proposed_fixed_monthly_decision is null
    or proposed_fixed_monthly_decision in ('approved', 'rejected')),
  unique (batch_id, customer_id)
);

create index if not exists idx_billing_items_batch on billing_batch_items(batch_id);
create index if not exists idx_billing_items_customer on billing_batch_items(customer_id);

create table if not exists billing_batch_item_reviews (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing_batches(id) on delete cascade,
  batch_item_id uuid not null references billing_batch_items(id) on delete cascade,
  decision text not null check (decision in ('approved', 'changes_needed')),
  note text,
  actor_user_id uuid references app_users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_item_id)
);

create index if not exists idx_batch_item_reviews_batch on billing_batch_item_reviews(batch_id);
create index if not exists idx_batch_item_reviews_decision on billing_batch_item_reviews(decision);

create table if not exists billing_batch_events (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references billing_batches(id) on delete cascade,
  from_status billing_batch_status,
  to_status billing_batch_status not null,
  actor_user_id uuid references app_users(id),
  note text,
  created_at timestamptz not null default now()
);

create index if not exists idx_billing_events_batch on billing_batch_events(batch_id, created_at);

-- ==========
-- Final approved billing and payments
-- ==========
create table if not exists bills (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete restrict,
  month_key text not null,
  region_id uuid not null references regions(id) on delete restrict,
  billing_batch_id uuid references billing_batches(id) on delete set null,
  previous_counter numeric(14,3) not null,
  new_counter numeric(14,3) not null,
  consumption_kwh numeric(14,3) not null,
  amount numeric(14,2) not null,
  paid_amount numeric(14,2) not null default 0,
  remaining_amount numeric(14,2) not null,
  status text not null default 'unpaid',
  ampere_price_snapshot numeric(14,2),
  kwh_price_snapshot numeric(14,2),
  -- How the bill was priced: before rounding and discount, the discount, and
  -- the rounding step used (NULL = not rounded). Frozen like the prices above.
  subtotal_amount numeric(14,2),
  discount_amount numeric(14,2) not null default 0,
  rounding_step_snapshot integer,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  check (new_counter >= previous_counter),
  check (consumption_kwh >= 0),
  check (amount >= 0),
  check (paid_amount >= 0),
  check (remaining_amount = amount - paid_amount),
  unique (customer_id, month_key)
);

create index if not exists idx_bills_month_region on bills(month_key, region_id);
create index if not exists idx_bills_customer on bills(customer_id, month_key);
create index if not exists idx_bills_status on bills(status);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete restrict,
  bill_id uuid references bills(id) on delete set null,
  amount numeric(14,2) not null,
  payment_date date not null,
  method text,
  receipt_image_url text,
  recorded_by_user_id uuid references app_users(id),
  notes text,
  -- One amount received can cover several bills: one row per bill, same group_id.
  group_id uuid,
  -- The real day the money came in (payment_date is the month of the bill it pays).
  received_on date,
  -- Money received with no bill left to pay; used by the next bill posted.
  is_advance boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (amount > 0)
);

create index if not exists idx_payments_customer_date on payments(customer_id, payment_date);
create index if not exists idx_payments_bill on payments(bill_id);
create index if not exists idx_payments_group on payments(group_id);
create index if not exists idx_payments_advance on payments(customer_id) where is_advance;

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
-- The history of changes to a customer's details (name, phone, billing type,
-- ampere, discount...). The app writes one row per save that changes something.
-- ==========
create table if not exists customer_changes (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete restrict,
  -- [{ "field": "phone", "before": "03 111 222", "after": "03 999 888" }, ...]
  changes jsonb not null check (jsonb_typeof(changes) = 'array'),
  actor_user_id uuid references app_users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_customer_changes_customer on customer_changes(customer_id, created_at desc);

create or replace function block_customer_changes_mutation()
returns trigger
language plpgsql
as $$
begin
  raise exception 'the history of customer changes cannot be changed';
end;
$$;

create or replace trigger trg_block_customer_changes_mutation
before update or delete on customer_changes
for each row execute function block_customer_changes_mutation();

-- ==========
-- Collector scan handover logs (pending -> validated)
-- ==========
create table if not exists qr_collection_logs (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete restrict,
  customer_number text not null,
  customer_name text not null,
  region_id uuid not null references regions(id) on delete restrict,
  month_key text not null,
  collected_amount numeric(14,2) not null check (collected_amount > 0),
  -- the customer's bill at scan time; collected_amount may be less (partial pay). See migration 011.
  expected_amount numeric(14,2) check (expected_amount is null or expected_amount >= 0),
  currency text not null default 'LBP',
  status text not null default 'pending_employee_validation',
  bill_scan_image_name text,
  employee_receipt_image_name text,
  modification_reason text,
  modified_by_employee boolean not null default false,
  validated_by_employee_at timestamptz,
  scanned_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);

create index if not exists idx_qr_logs_status_scanned_at on qr_collection_logs(status, scanned_at desc);
create index if not exists idx_qr_logs_month_region on qr_collection_logs(month_key, region_id);

-- ==========
-- Generator monthly readings for loss analysis
-- ==========
create table if not exists generator_monthly_readings (
  id uuid primary key default gen_random_uuid(),
  month_key text not null,
  region_id uuid not null references regions(id) on delete restrict,
  generator_kwh numeric(14,3) not null check (generator_kwh > 0),
  entered_by_user_id uuid references app_users(id),
  entered_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  unique (month_key, region_id)
);

create index if not exists idx_generator_readings_month_region
  on generator_monthly_readings(month_key, region_id);

-- ==========
-- Billing-entry month lock override
-- ==========
-- Default rule (apps/web/lib/billing/entry-window.ts) keeps a month open for
-- entry from the 27th of that month through the 26th of the next month (a
-- rolling window, so a reading walk spanning month-end is never locked out).
-- This table lets a manager force a month open early (e.g. a pilot/test run
-- before the 27th) or force it closed. No row for a month = fall back to the
-- calendar rule.
create table if not exists billing_month_locks (
  month_key text primary key check (month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  override text not null check (override in ('unlocked', 'locked')),
  updated_by_user_id uuid references app_users(id),
  updated_at timestamptz not null default now()
);

-- ==========
-- Transition + immutability safety
-- ==========
create or replace function validate_billing_batch_transition()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'UPDATE' and old.status is distinct from new.status then
    -- allowed transitions only
    if not (
      (old.status = 'draft' and new.status = 'pending_review') or
      (old.status = 'pending_review' and new.status = 'changes_requested') or
      (old.status = 'changes_requested' and new.status = 'pending_review') or
      (old.status = 'pending_review' and new.status = 'approved_posted')
    ) then
      raise exception 'Invalid billing batch transition: % -> %', old.status, new.status;
    end if;

    -- manager note required on rejection
    if old.status = 'pending_review'
       and new.status = 'changes_requested'
       and (new.manager_note is null or btrim(new.manager_note) = '') then
      raise exception 'manager_note is required when requesting changes';
    end if;

    -- review metadata required when manager acts
    if old.status = 'pending_review'
       and new.status in ('changes_requested', 'approved_posted')
       and (new.reviewed_by_user_id is null or new.reviewed_at is null) then
      raise exception 'reviewed_by_user_id and reviewed_at are required for manager decisions';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_validate_billing_batch_transition on billing_batches;
create trigger trg_validate_billing_batch_transition
before update on billing_batches
for each row execute function validate_billing_batch_transition();

-- Lock approved batches and their items from updates/deletes.
create or replace function block_approved_batch_mutation()
returns trigger
language plpgsql
as $$
declare
  target_status billing_batch_status;
begin
  -- billing_batches guard
  if tg_table_name = 'billing_batches' then
    if tg_op in ('UPDATE', 'DELETE') and old.status = 'approved_posted' then
      raise exception 'approved_posted batches are immutable';
    end if;
    if tg_op = 'UPDATE' then
      return new;
    end if;
    return old;
  end if;

  -- billing_batch_items guard (block insert/update/delete against approved batches)
  if tg_op = 'INSERT' then
    select status into target_status from billing_batches where id = new.batch_id;
  else
    select status into target_status from billing_batches where id = old.batch_id;
  end if;

  if target_status = 'approved_posted' then
    raise exception 'items in approved_posted batch are immutable';
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    return new;
  end if;
  return old;
end;
$$;

drop trigger if exists trg_block_approved_batch_updates on billing_batches;
create trigger trg_block_approved_batch_updates
before update or delete on billing_batches
for each row execute function block_approved_batch_mutation();

drop trigger if exists trg_block_approved_item_updates on billing_batch_items;
create trigger trg_block_approved_item_updates
before insert or update or delete on billing_batch_items
for each row execute function block_approved_batch_mutation();

-- Bills immutability: pricing fields are frozen once written (see approve_billing_batch()).
-- paid_amount / remaining_amount / status remain editable for the payments flow.
-- Deletion is blocked outright. The one way through is correct_bill_reading(),
-- which says so for the length of its own update.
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

drop trigger if exists trg_block_bill_pricing_mutation on bills;
create trigger trg_block_bill_pricing_mutation
before update or delete on bills
for each row execute function block_bill_pricing_mutation();

-- Ampere tier lookup: exact match, else highest tier at or below the given amp,
-- else the smallest tier available (mirrors apps/web/lib/reports/pricing.ts exactly).
create or replace function get_ampere_price(p_amp integer)
returns numeric
language plpgsql
as $$
declare
  v_price numeric;
begin
  select price into v_price from ampere_price_tiers where amp = p_amp;
  if v_price is not null then
    return v_price;
  end if;

  select price into v_price
  from ampere_price_tiers
  where amp <= p_amp
  order by amp desc
  limit 1;
  if v_price is not null then
    return v_price;
  end if;

  select price into v_price from ampere_price_tiers order by amp asc limit 1;
  return v_price;
end;
$$;

-- Subtotal -> (discount, total), with optional rounding up. Mirrors
-- applyDiscountAndRounding() in apps/web/lib/reports/pricing.ts.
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

-- Approve a pending_review batch: compute real priced bills, snapshot the prices used,
-- and transition the batch, all atomically. Raises (rolling back everything) if the
-- month's kWh price hasn't been set yet, or if any line item can't be priced.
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

-- Applies a payment to exactly the bill for (customer, month). Rejects if the
-- amount exceeds that bill's remaining balance (no credit-balance concept
-- exists, so an "overpayment" would otherwise just vanish silently).
create or replace function record_payment(
  p_customer_id uuid,
  p_month_key text,
  p_amount numeric,
  p_method text,
  p_receipt_image_url text,
  p_notes text,
  p_actor_user_id uuid
)
returns uuid
language plpgsql
as $$
declare
  v_bill bills%rowtype;
  v_new_paid numeric;
  v_new_remaining numeric;
  v_new_status text;
  v_payment_id uuid;
begin
  if p_amount is null or p_amount <= 0 then
    raise exception 'Payment amount must be greater than 0';
  end if;

  select * into v_bill
  from bills
  where customer_id = p_customer_id and month_key = p_month_key
  for update;

  if not found then
    raise exception 'No bill found for this customer in %', p_month_key;
  end if;

  if p_amount > v_bill.remaining_amount then
    raise exception 'Amount % exceeds remaining balance % for %', p_amount, v_bill.remaining_amount, p_month_key;
  end if;

  v_new_paid := v_bill.paid_amount + p_amount;
  v_new_remaining := v_bill.remaining_amount - p_amount;
  v_new_status := case when v_new_remaining <= 0 then 'paid' else 'unpaid' end;

  update bills
  set paid_amount = v_new_paid,
      remaining_amount = v_new_remaining,
      status = v_new_status
  where id = v_bill.id;

  -- payment_date is pinned to the bill's own month (matching the existing convention
  -- elsewhere in the app, e.g. the old submissions flow's `${monthKey}-07`) rather than
  -- today's real date, since every report/filter in the app treats payment_date as the
  -- billing month, not the literal day cash changed hands.
  insert into payments (customer_id, bill_id, amount, payment_date, method, receipt_image_url, recorded_by_user_id, notes)
  values (p_customer_id, v_bill.id, p_amount, (p_month_key || '-07')::date, p_method, p_receipt_image_url, p_actor_user_id, p_notes)
  returning id into v_payment_id;

  return v_payment_id;
end;
$$;

-- Any amount, no month to choose: oldest unpaid bills first, the rest is kept as an advance.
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

-- A new bill first uses the customer's advances, oldest first. The part of an
-- advance that is used keeps the day the money came in (created_at), so it is
-- not counted as cash received on the day the bills are posted.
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

drop trigger if exists trg_use_advances_on_new_bill on bills;
create trigger trg_use_advances_on_new_bill
after insert on bills
for each row when (new.remaining_amount > 0)
execute function use_advances_on_new_bill();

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

-- Keep updated_at maintained centrally.
create or replace function set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_set_updated_at_regions on regions;
create trigger trg_set_updated_at_regions
before update on regions
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_monitors on monitors;
create trigger trg_set_updated_at_monitors
before update on monitors
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_billing_types on billing_types;
create trigger trg_set_updated_at_billing_types
before update on billing_types
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_ampere_price_tiers on ampere_price_tiers;
create trigger trg_set_updated_at_ampere_price_tiers
before update on ampere_price_tiers
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_monthly_kwh_tariffs on monthly_kwh_tariffs;
create trigger trg_set_updated_at_monthly_kwh_tariffs
before update on monthly_kwh_tariffs
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_app_users on app_users;
create trigger trg_set_updated_at_app_users
before update on app_users
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_customers on customers;
create trigger trg_set_updated_at_customers
before update on customers
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_billing_batches on billing_batches;
create trigger trg_set_updated_at_billing_batches
before update on billing_batches
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_billing_batch_items on billing_batch_items;
create trigger trg_set_updated_at_billing_batch_items
before update on billing_batch_items
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_billing_batch_item_reviews on billing_batch_item_reviews;
create trigger trg_set_updated_at_billing_batch_item_reviews
before update on billing_batch_item_reviews
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_bills on bills;
create trigger trg_set_updated_at_bills
before update on bills
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_payments on payments;
create trigger trg_set_updated_at_payments
before update on payments
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_generator_monthly_readings on generator_monthly_readings;
create trigger trg_set_updated_at_generator_monthly_readings
before update on generator_monthly_readings
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_qr_collection_logs on qr_collection_logs;
create trigger trg_set_updated_at_qr_collection_logs
before update on qr_collection_logs
for each row execute function set_updated_at();

drop trigger if exists trg_set_updated_at_billing_month_locks on billing_month_locks;
create trigger trg_set_updated_at_billing_month_locks
before update on billing_month_locks
for each row execute function set_updated_at();

-- ==========
-- Row Level Security: locks every table down for the anon/publishable key
-- (public by design, embedded in every browser bundle). No policies are
-- added because none are needed -- the app only ever uses that key for
-- Supabase Auth, never direct table queries; all real data access goes
-- through API routes using the service-role key, which bypasses RLS
-- regardless of policies. See db/migrations/005_enable_rls.sql.
-- ==========
alter table regions enable row level security;
alter table monitors enable row level security;
alter table billing_types enable row level security;
alter table app_users enable row level security;
alter table ampere_price_tiers enable row level security;
alter table monthly_kwh_tariffs enable row level security;
alter table customers enable row level security;
alter table billing_batches enable row level security;
alter table billing_batch_items enable row level security;
alter table billing_batch_item_reviews enable row level security;
alter table billing_batch_events enable row level security;
alter table bills enable row level security;
alter table payments enable row level security;
alter table qr_collection_logs enable row level security;
alter table generator_monthly_readings enable row level security;
alter table billing_month_locks enable row level security;
alter table billing_settings enable row level security;
alter table corrections enable row level security;
alter table customer_changes enable row level security;
