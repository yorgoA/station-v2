-- 022_portal_device_check.sql
-- One check by the person's own device, after the password.
--
-- The portal signs people in with one password. With this, the password alone is no longer
-- enough: after it, the person's own phone or computer must answer once (Face ID, fingerprint
-- or the computer's PIN). The portal asks, this app's server checks the answer
-- (apps/web/app/api/portal/device) and writes here "this session passed".
--
-- The switch (portal_device_switch.mode) has three positions:
--   'off'       nothing changes for anyone. This file leaves it there.
--   'invite'    the portal offers people to set up their device; nothing is refused yet.
--   'required'  a session that did not pass is refused everything in this app.
-- Only the portal's owner account changes it, from the portal's Users page, and 'required' can
-- only be set from a session that has itself passed the check (so the owner cannot lock
-- themselves out by turning it on). In an emergency it is turned off from the SQL editor:
--   update public.portal_device_switch set mode = 'off' where id;
--
-- Who must pass: everyone but the collectors.
--
-- Where it is refused: every figure of this app goes through its own server, and there through
-- one door (requireRole, apps/web/lib/auth/require-role.ts), which asks second_step_missing()
-- below. A browser reads no table directly (005_enable_rls.sql), so no table needs a rule.
--
-- "Unblock" (portal_device_passes): a manager lets one person in with the password alone until
-- a given time (the end of the day), for someone who forgot their PIN or changed phone.
--
-- The five tables are closed: row level security on and no rule, so a browser can never read or
-- change them. Only this app's server (service role key) and the functions below touch them.
-- The fuel station has the same five, with the same names; the two never read each other's.
--
-- Changes no existing row. Safe to run more than once, and before or after the app is updated.

create table if not exists public.portal_device_switch (
  id         boolean primary key default true check (id),
  mode       text not null default 'off' check (mode in ('off', 'invite', 'required')),
  changed_at timestamptz not null default now(),
  changed_by uuid
);
insert into public.portal_device_switch (id) values (true) on conflict do nothing;

-- The devices a person has set up: the public half of each device's key.
create table if not exists public.portal_device_keys (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users (id) on delete cascade,
  credential_id text not null unique,
  public_key    text not null,
  counter       bigint not null default 0,
  transports    text[] not null default '{}',
  label         text not null default '',
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz
);
create index if not exists portal_device_keys_user on public.portal_device_keys (user_id);

-- The one-time numbers this app gives the portal: one per try, for one session, two minutes.
create table if not exists public.portal_device_nonces (
  nonce      text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null,
  purpose    text not null check (purpose in ('setup', 'confirm')),
  expires_at timestamptz not null
);

-- The sessions that passed the check.
create table if not exists public.portal_device_sessions (
  session_id   uuid primary key,
  user_id      uuid not null references auth.users (id) on delete cascade,
  confirmed_at timestamptz not null default now()
);
create index if not exists portal_device_sessions_user on public.portal_device_sessions (user_id);

-- "Unblock": the password alone is enough for this person until valid_until.
create table if not exists public.portal_device_passes (
  user_id     uuid primary key references auth.users (id) on delete cascade,
  valid_until timestamptz not null,
  given_by    uuid,
  given_at    timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array[
    'portal_device_switch', 'portal_device_keys', 'portal_device_nonces', 'portal_device_sessions', 'portal_device_passes'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- "Is this session refused for not having passed the check?" False while the switch is not on
-- 'required', for a collector, for a session that passed, and for a person who was unblocked.
-- Anyone else is refused, an account this app does not know included.
create or replace function public.second_step_missing()
returns boolean
language plpgsql
stable
security definer
set search_path = public, auth
as $$
begin
  return
    exists (select 1 from public.portal_device_switch s where s.mode = 'required')
    and not exists (
      select 1 from auth.users u join public.app_users a on lower(a.email) = lower(u.email)
      where u.id = auth.uid() and a.role = 'collector'
    )
    and not exists (
      select 1 from public.portal_device_sessions d
      where d.user_id = auth.uid() and d.session_id::text = (auth.jwt() ->> 'session_id')
    )
    and not exists (
      select 1 from public.portal_device_passes x
      where x.user_id = auth.uid() and x.valid_until > now()
    );
end $$;

-- The two answers the portal's own pages rest on now also say no to a session that is refused:
-- the same as in 021_portal_kpi_viewers.sql, one condition added.
--
-- The ONE account the portal keeps its owner pages for is now written here: to change who that
-- is, change the email here and run this file again (021 has the older version, without the check).
create or replace function public.portal_owner()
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
    ) and not public.second_step_missing()
  );
$$;

-- Changes the switch, for the portal's owner account only.
create or replace function public.portal_second_step_set(p_mode text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.portal_owner() then
    raise exception 'Not allowed.' using errcode = '42501';
  end if;
  if p_mode is null or p_mode not in ('off', 'invite', 'required') then
    raise exception 'The switch is off, invite or required.' using errcode = '22023';
  end if;
  if p_mode = 'required' and not exists (
    select 1 from public.portal_device_sessions d
    where d.user_id = auth.uid() and d.session_id::text = (auth.jwt() ->> 'session_id')
  ) then
    raise exception 'Confirm on your own device first, then turn this on.' using errcode = '42501';
  end if;
  -- "where id": Supabase refuses an update without a where clause from the app's connections.
  update public.portal_device_switch set mode = p_mode, changed_at = now(), changed_by = auth.uid() where id;
end $$;

revoke all on function public.second_step_missing() from public, anon;
revoke all on function public.portal_owner() from public, anon;
revoke all on function public.portal_kpi_allowed() from public, anon;
revoke all on function public.portal_second_step_set(text) from public, anon;
grant execute on function public.second_step_missing() to authenticated, service_role;
grant execute on function public.portal_owner() to authenticated;
grant execute on function public.portal_kpi_allowed() to authenticated;
grant execute on function public.portal_second_step_set(text) to authenticated;
