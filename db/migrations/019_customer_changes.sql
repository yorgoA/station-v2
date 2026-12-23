-- 019_customer_changes.sql
-- The history of changes to a customer's details: name, number, phone, box,
-- building, status, billing type, ampere, fixed amount, starting counter,
-- discount, and the customers linked to a monitor. What changed, when, by whom.
--
-- Before this, the manager's customer page kept that list in the browser that
-- made the change, so any other device showed nothing. The app now writes one
-- row here for every save that changes something; a row cannot be changed or
-- deleted afterwards.
--
-- Only adds a table and its guard. No existing table, row or function is
-- touched. Safe to apply before or after the app is deployed. Safe to run twice.
--
-- Run manually with psql:
--   psql "$DATABASE_URL" -f 019_customer_changes.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

create table if not exists customer_changes (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references customers(id) on delete restrict,
  -- [{ "field": "phone", "before": "03 111 222", "after": "03 999 888" }, ...]
  changes jsonb not null check (jsonb_typeof(changes) = 'array'),
  actor_user_id uuid references app_users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_customer_changes_customer on customer_changes(customer_id, created_at desc);

alter table customer_changes enable row level security;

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

commit;
