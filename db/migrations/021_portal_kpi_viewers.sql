-- 021_portal_kpi_viewers.sql
-- Who may see the portal's KPI page.
--
-- The KPI page was for ONE account only. That account can now let other people see it, from the
-- portal's Users page ("KPIs" line). The list is kept here, one line per email.
--
-- The one account that decides is written in portal_owner() below, and nowhere else: the Online
-- page (portal_presence_list, 017_portal_presence.sql) now asks the same function. To
-- change who that is, change the email there and run this file again.
--
-- Being on the list only opens the KPI page. It does not open the Online page, and it changes
-- nothing to what the person may do in the app itself.
--
-- Nobody can read or change the list directly: it has row level security on and no rule, so the
-- only ways in are the three functions.
--
-- Safe to run more than once, and before or after the app is updated.
--
-- 022_portal_device_check.sql has the newer portal_owner() and portal_kpi_allowed(): change the
-- email there, and run 022 again after this file.

-- The ONE account the portal keeps its owner pages for. The email is written here and nowhere
-- else: the Online page and the KPI page both ask this function.
create or replace function public.portal_owner()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from auth.users u where u.id = auth.uid() and lower(u.email) = 'yorgoaoun5@hotmail.com'
  );
$$;

-- Everyone's last time seen, for the one account allowed to look. Unchanged, except that the
-- account is now the one of portal_owner().
create or replace function public.portal_presence_list()
returns table (email text, last_seen timestamptz)
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if not public.portal_owner() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query select p.email, p.last_seen from public.portal_presence p order by p.last_seen desc;
end $$;

create table if not exists public.portal_kpi_viewers (
  email    text primary key,
  added_at timestamptz not null default now()
);

alter table public.portal_kpi_viewers enable row level security;
revoke all on public.portal_kpi_viewers from public, anon, authenticated;

-- "May I see the KPI page?", for the person signed in.
create or replace function public.portal_kpi_allowed()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.portal_owner() or exists (
    select 1
    from auth.users u
    join public.portal_kpi_viewers v on v.email = lower(u.email)
    where u.id = auth.uid()
  );
$$;

-- The list, for the one account that decides.
create or replace function public.portal_kpi_viewers_list()
returns table (email text)
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  if not public.portal_owner() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  return query select v.email from public.portal_kpi_viewers v order by v.email;
end $$;

-- Puts one person on the list (p_allowed true) or takes them off (false). Only the one account
-- that decides can do it.
create or replace function public.portal_kpi_viewer_set(p_email text, p_allowed boolean)
returns void
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
begin
  if not public.portal_owner() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if v_email !~ '^[^[:space:]@]+@[^[:space:]@]+$' then
    raise exception 'An email is needed.' using errcode = '22023';
  end if;
  if p_allowed then
    insert into public.portal_kpi_viewers (email) values (v_email) on conflict do nothing;
  else
    delete from public.portal_kpi_viewers v where v.email = v_email;
  end if;
end $$;

revoke all on function public.portal_owner() from public, anon;
revoke all on function public.portal_presence_list() from public, anon;
revoke all on function public.portal_kpi_allowed() from public, anon;
revoke all on function public.portal_kpi_viewers_list() from public, anon;
revoke all on function public.portal_kpi_viewer_set(text, boolean) from public, anon;
grant execute on function public.portal_owner() to authenticated;
grant execute on function public.portal_presence_list() to authenticated;
grant execute on function public.portal_kpi_allowed() to authenticated;
grant execute on function public.portal_kpi_viewers_list() to authenticated;
grant execute on function public.portal_kpi_viewer_set(text, boolean) to authenticated;

-- The figures themselves are given by the app (apps/web/app/api/portal/kpis), which asks
-- portal_kpi_allowed() with the caller's own session before answering.
