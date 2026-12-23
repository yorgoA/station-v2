-- 016_dollar_rate.sql
-- The station's dollar rate (LBP for 1 USD), used to show amounts in dollars
-- next to LBP on the manager home and the Today page. One value for the whole
-- station, 87 000 to start with; a manager or an employee can change it.
--
-- It is for reading the screens only. No bill, payment or calculation uses it:
-- the dollar line of a printed bill and a collector's dollars keep the month's
-- own rate (monthly_kwh_tariffs.usd_rate).
--
-- Only adds three columns to the one-row billing_settings table. Safe to run
-- before or after the app is updated: until it is run, the screens use 87 000
-- and changing the rate answers with a message asking for this migration.
--
-- Run manually with psql:
--   psql "$DATABASE_URL" -f 016_dollar_rate.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

alter table billing_settings
  add column if not exists dollar_rate numeric(14,2) not null default 87000 check (dollar_rate > 0);
alter table billing_settings
  add column if not exists dollar_rate_updated_by_user_id uuid references app_users(id);
alter table billing_settings
  add column if not exists dollar_rate_updated_at timestamptz;

insert into billing_settings (id) values (true) on conflict (id) do nothing;

commit;

-- Lets the API see the new columns at once.
notify pgrst, 'reload schema';
