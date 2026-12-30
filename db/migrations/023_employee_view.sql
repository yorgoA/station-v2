-- 023_employee_view.sql
-- "Employee view": the portal's owner sees the app exactly as an employee does, to try a change.
--
-- The switch is on the portal. While it is on, this app gives the owner an employee's rights and
-- nothing more: what an employee cannot open or save, the owner cannot either. It is not a matter
-- of screens only.
--
--   * The account's real role (app_users.role) is never changed. What is kept here is a note: "this
--     sign-in is in employee view until ...". Switching back looks at the real role, so the owner
--     can always come back, and the view ends by itself after two hours whatever happens.
--   * One sign-in at a time: the same person's phone, signed in on its own, stays manager.
--   * Only the portal's owner account can turn it on, and it only ever takes rights away.
--   * What is saved meanwhile is REAL, under the owner's name.
--
-- Where it is applied: every figure of this app goes through its own server, and there through one
-- door (requireRole, apps/web/lib/auth/require-role.ts), which asks employee_view_on() below. The
-- answers given to the portal's own pages (portal_owner, portal_kpi_allowed) ask it here.
--
-- The table is closed: row level security on and no rule, so a browser can never read or change
-- it. Only the functions below touch it.
--
-- Changes no existing row. Safe to run more than once, and before or after the app is updated. It
-- gives new versions of portal_owner() and portal_kpi_allowed(): if 021 or 022 is ever run again,
-- run this file again after it.

create table if not exists public.portal_employee_views (
  session_id uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  until      timestamptz not null
);
alter table public.portal_employee_views enable row level security;
revoke all on public.portal_employee_views from public, anon, authenticated;
grant select, insert, update, delete on public.portal_employee_views to service_role;

-- "Is this sign-in in employee view right now?"
create or replace function public.employee_view_on()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.portal_employee_views v
    where v.user_id = auth.uid()
      and v.session_id::text = (auth.jwt() ->> 'session_id')
      and v.until > now()
  );
$$;

-- The ONE account the portal keeps its owner pages for. The email is now written here: to change
-- who that is, change it here and run this file again (021 and 022 have older versions).
-- Only for the functions of this file: it says who the person is, whatever the employee view.
create or replace function public.portal_owner_account()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1 from auth.users u where u.id = auth.uid() and lower(u.email) = 'yorgoaoun5@hotmail.com'
  ) and not public.second_step_missing();
$$;

-- The two answers the portal's own pages rest on: the same as in 022, and no in employee view,
-- since an employee does not have those pages.
create or replace function public.portal_owner()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.portal_owner_account() and not public.employee_view_on();
$$;

create or replace function public.portal_kpi_allowed()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select public.portal_owner() or (
    exists (
      select 1
      from auth.users u
      join public.portal_kpi_viewers v on v.email = lower(u.email)
      where u.id = auth.uid()
    ) and not public.second_step_missing() and not public.employee_view_on()
  );
$$;

-- For the portal and this app's screens: may this person switch, and is this sign-in switched now
-- (until when)? `may` stays true in employee view: it is the real role that counts.
create or replace function public.portal_employee_view()
returns jsonb
language sql
stable
security definer
set search_path = public, auth
as $$
  select jsonb_build_object(
    'may', public.portal_owner_account() and exists (
      select 1 from auth.users u join public.app_users a on lower(a.email) = lower(u.email)
      where u.id = auth.uid() and a.role = 'manager' and a.is_active
    ),
    'until', (
      select v.until from public.portal_employee_views v
      where v.user_id = auth.uid()
        and v.session_id::text = (auth.jwt() ->> 'session_id')
        and v.until > now()
    )
  );
$$;

-- The switch, for the sign-in that asks. On: for two hours from now; answers when it ends. Off:
-- always accepted.
create or replace function public.portal_employee_view_set(p_on boolean)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
  v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
  v_until timestamptz;
begin
  -- This sign-in's note, and those of anyone that are over.
  delete from public.portal_employee_views v
  where v.until <= now() or (v.user_id = auth.uid() and v.session_id = v_session);
  if p_on is not true then
    return null;
  end if;

  if v_session is null or (public.portal_employee_view() ->> 'may')::boolean is not true then
    raise exception 'Only the owner can switch to employee view.' using errcode = '42501';
  end if;
  insert into public.portal_employee_views (session_id, user_id, until)
  values (v_session, auth.uid(), now() + interval '2 hours')
  on conflict (session_id) do update set user_id = excluded.user_id, until = excluded.until
  returning until into v_until;
  return v_until;
end $$;

revoke all on function public.employee_view_on() from public, anon;
revoke all on function public.portal_owner_account() from public, anon, authenticated;
revoke all on function public.portal_owner() from public, anon;
revoke all on function public.portal_kpi_allowed() from public, anon;
revoke all on function public.portal_employee_view() from public, anon;
revoke all on function public.portal_employee_view_set(boolean) from public, anon;
grant execute on function public.employee_view_on() to authenticated;
grant execute on function public.portal_owner() to authenticated;
grant execute on function public.portal_kpi_allowed() to authenticated;
grant execute on function public.portal_employee_view() to authenticated;
grant execute on function public.portal_employee_view_set(boolean) to authenticated;
