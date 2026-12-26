-- 020_mar_chaaya_station.sql
-- A third station, Mar Chaaya, next to Mrah Ghanem and Printania.
--
-- Only adds one row to `regions`. The station starts empty: its customers,
-- monitors and bills are loaded later. No existing row is touched, so every
-- figure of Mrah Ghanem and Printania stays as it is.
--
-- Safe to apply before or after the app is deployed. Safe to run twice.
--
-- Run manually with psql:
--   psql "$DATABASE_URL" -f 020_mar_chaaya_station.sql
-- Or paste the contents into the Supabase SQL Editor.

begin;

insert into regions (code, name, is_active)
values ('marchaaya', 'Mar Chaaya', true)
on conflict (code) do nothing;

commit;
