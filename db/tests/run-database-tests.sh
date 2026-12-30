#!/bin/bash
# Checks the database rules of the device check (db/migrations/022_portal_device_check.sql) and of
# the employee view (023_employee_view.sql) on a throwaway local Postgres: every migration is applied
# from scratch, then each test plays its people on its own copy. Nothing here touches the real database.
# Needs Postgres installed (brew install postgresql). Usage: bash db/tests/run-database-tests.sh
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
# These two must be safe to run twice, in this order.
for file in 022_portal_device_check 023_employee_view; do
  psql -q -v ON_ERROR_STOP=1 -f "db/migrations/$file.sql" >/dev/null
done
failed=0
for name in device-check employee-view; do
  db="t_${name//-/_}"
  createdb -T postgres "$db"
  psql -q -A -t -d "$db" -f "db/tests/$name.sql" 2>&1 | grep -v '^$' | sed 's/^psql:[^ ]* //' > "$T/got.txt" || true
  [ "$WRITE" = 1 ] && cp "$T/got.txt" "db/tests/$name.expected"   # WRITE=1: accept what came out
  if diff -u "db/tests/$name.expected" "$T/got.txt"; then
    echo "PASS  $name: $(wc -l < "db/tests/$name.expected" | tr -d ' ') lines as expected"
  else
    echo "FAIL  $name: the lines above differ (- expected, + got)"; failed=1
  fi
done
exit $failed
