#!/bin/bash
# Checks the device check's database rules (db/migrations/022_portal_device_check.sql) on a
# throwaway local Postgres: every migration is applied from scratch, then device-check.sql plays
# the portal's owner, a manager, an employee, a collector and a stranger, with the switch off, on
# invite and on required. Nothing here touches the real database.
# Needs Postgres installed (brew install postgresql). Usage: bash db/tests/run-device-check-test.sh
set -e
cd "$(dirname "$0")/../.."
export LC_ALL=C LANG=C
T=$(mktemp -d)
initdb -D "$T/pg" -U postgres -A trust --locale=C -E UTF8 >/dev/null
pg_ctl -D "$T/pg" -o "-p 54332 -k $T -c listen_addresses=''" -l "$T/pg.log" -w start >/dev/null
trap 'pg_ctl -D "$T/pg" -m fast stop >/dev/null; rm -rf "$T"' EXIT
export PGHOST=$T PGPORT=54332 PGUSER=postgres PGOPTIONS='-c client_min_messages=warning'
# Stand-ins for what Supabase provides: its roles, the sign-in accounts, who is asking, and the
# rights a new table or function starts with.
psql -q -v ON_ERROR_STOP=1 <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create schema auth;
create function auth.jwt() returns jsonb language sql stable as $$ select nullif(current_setting('request.jwt.claims', true),'')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub','')::uuid $$;
grant usage on schema auth to authenticated, anon, service_role;
create table auth.users (id uuid primary key, email text);
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
SQL
cd db/migrations   # the first file reads ../schema.sql from there
for file in *.sql; do
  psql -q -v ON_ERROR_STOP=1 -f "$file" >/dev/null || { echo "FAIL  could not apply $file"; exit 1; }
done
cd ../..
# The device check's file must be safe to run twice.
psql -q -v ON_ERROR_STOP=1 -f db/migrations/022_portal_device_check.sql >/dev/null
psql -q -A -t -f db/tests/device-check.sql 2>&1 | grep -v '^$' | sed 's/^psql:[^ ]* //' > "$T/got.txt" || true
[ "$WRITE" = 1 ] && cp "$T/got.txt" db/tests/device-check.expected   # WRITE=1: accept what came out
if diff -u db/tests/device-check.expected "$T/got.txt"; then
  echo "PASS  $(wc -l < db/tests/device-check.expected | tr -d ' ') checks"
else
  echo "FAIL  the lines above differ (- expected, + got)"; exit 1
fi
