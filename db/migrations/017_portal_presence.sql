-- 017_portal_presence.sql
-- Who is online, for the portal's "Online" page.
--
-- Every signed-in browser that has the app open says "I am here" about once a minute
-- (portal_presence_ping). One line per person, holding the last time they were seen.
--
-- Only ONE account may read it. Since 021_portal_kpi_viewers.sql that account is written in
-- portal_owner(), in that file: change the email there, not here. Nobody else can read the table,
-- not even an owner or a manager: it has row level security on and no rule, so the only ways in
-- are the two functions.
--
-- Safe to run more than once, and before or after the app is updated.

create table if not exists public.portal_presence (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  email     text not null,
  last_seen timestamptz not null default now()
);

alter table public.portal_presence enable row level security;
revoke all on public.portal_presence from public, anon, authenticated;

-- "I am here": the person signed in, now. The email and the time come from the database, so
-- nobody can say it for someone else or for another time.
create or replace function public.portal_presence_ping()
returns void
language sql
security definer
set search_path = public, auth
as $$
  insert into public.portal_presence (user_id, email, last_seen)
  select u.id, lower(u.email), now() from auth.users u where u.id = auth.uid()
  on conflict (user_id) do update set email = excluded.email, last_seen = excluded.last_seen;
$$;

-- Everyone's last time seen, for the one account allowed to look.
create or replace function public.portal_presence_list()
returns table (email text, last_seen timestamptz)
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if not exists (
    select 1 from auth.users u where u.id = auth.uid() and lower(u.email) = 'yorgoaoun5@hotmail.com'
  ) then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query select p.email, p.last_seen from public.portal_presence p order by p.last_seen desc;
end $$;

revoke all on function public.portal_presence_ping() from public, anon;
revoke all on function public.portal_presence_list() from public, anon;
grant execute on function public.portal_presence_ping() to authenticated;
grant execute on function public.portal_presence_list() to authenticated;
