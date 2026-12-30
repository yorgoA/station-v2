-- Plays the employee view's database rules (db/migrations/023_employee_view.sql). Run by
-- run-database-tests.sh; what it prints is compared with employee-view.expected.
--
-- Each "look" line reads:  who | in the view | may switch | ends in minutes | portal_owner | KPI page
-- What the view changes in the app itself is decided by its server (requireRole): the portal's
-- browser tests play that.
\set ON_ERROR_STOP off
\set VERBOSITY terse
\set owner     '00000000-0000-0000-0000-0000000000a1'
\set manager   '00000000-0000-0000-0000-0000000000a2'
\set employee  '00000000-0000-0000-0000-0000000000a3'
\set collector '00000000-0000-0000-0000-0000000000a4'
\set stranger  '00000000-0000-0000-0000-0000000000a5'
\set mac   '00000000-0000-0000-0000-00000000b001'
\set phone '00000000-0000-0000-0000-00000000b002'
\set other '00000000-0000-0000-0000-00000000b003'
\set look '(select public.employee_view_on(), public.portal_employee_view() ->> \'may\', round(extract(epoch from (public.portal_employee_view() ->> \'until\')::timestamptz - now()) / 60), public.portal_owner(), public.portal_kpi_allowed())'

insert into auth.users (id, email) values
  (:'owner', 'YorgoAoun5@hotmail.com'), (:'manager', 'manager@x.com'), (:'employee', 'Emp@x.com'), (:'collector', 'Col@x.com'), (:'stranger', 'nobody@x.com');
insert into public.app_users (email, display_name, role) values
  ('yorgoaoun5@hotmail.com', 'Owner', 'manager'), ('manager@x.com', 'Manager', 'manager'), ('emp@x.com', 'Employee', 'employee'), ('col@x.com', 'Collector', 'collector');
-- The owner is on the KPI list too: the view closes the page all the same.
insert into public.portal_kpi_viewers (email) values ('emp@x.com'), ('yorgoaoun5@hotmail.com');

-- "Signed in as this person, with this session."
create function public.t_sign_in(p_user uuid, p_session uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'session_id', p_session)::text, false);
$$;
\set as_mac 'select public.t_sign_in(:\'owner\', :\'mac\'); set role authenticated;'
\set as_phone 'select public.t_sign_in(:\'owner\', :\'phone\'); set role authenticated;'

select '== Off';
:as_mac select 'owner', x.* from :look x; reset role;

select '== On, for this sign-in only';
:as_mac select 'switched: ' || (public.portal_employee_view_set(true) > now()); reset role;
:as_mac select 'owner', x.* from :look x; reset role;
:as_phone select 'owner''s phone', x.* from :look x; reset role;
select public.t_sign_in(:'manager', :'mac'); set role authenticated; select 'someone else, same session', x.* from :look x; reset role;
select 'real role: ' || role from public.app_users where email = 'yorgoaoun5@hotmail.com';

select '== On: the owner''s own doors are closed, the device check''s switch included';
:as_mac select public.portal_second_step_set('required'); select count(*) from public.portal_presence_list(); select count(*) from public.portal_kpi_viewers_list(); select public.portal_kpi_viewer_set('z@x.com', true); reset role;

select '== Back';
:as_mac select 'switched back: ' || (public.portal_employee_view_set(false) is null); reset role;
:as_mac select 'owner', x.* from :look x; select 'online page: ' || count(*) from public.portal_presence_list(); reset role;

select '== Over by itself';
:as_mac select 'switched: ' || (public.portal_employee_view_set(true) > now()); reset role;
update public.portal_employee_views set until = now() - interval '1 second';
:as_mac select 'owner', x.* from :look x; reset role;
:as_phone select 'switched off: ' || (public.portal_employee_view_set(false) is null); reset role;
select 'notes left: ' || count(*) from public.portal_employee_views;

select '== Nobody else can';
select public.t_sign_in(:'manager', :'other'); set role authenticated; select 'manager', x.* from :look x; select public.portal_employee_view_set(true); reset role;
select public.t_sign_in(:'employee', :'other'); set role authenticated; select 'employee', x.* from :look x; select public.portal_employee_view_set(true); reset role;
select public.t_sign_in(:'collector', :'other'); set role authenticated; select 'collector', x.* from :look x; select public.portal_employee_view_set(true); reset role;
select public.t_sign_in(:'stranger', :'other'); set role authenticated; select 'stranger', x.* from :look x; select public.portal_employee_view_set(true); reset role;
set role anon; select public.employee_view_on(); select public.portal_employee_view(); select public.portal_employee_view_set(true); reset role;
select set_config('request.jwt.claims', json_build_object('sub', :'owner', 'role', 'authenticated')::text, false) \g /dev/null
set role authenticated; select public.portal_employee_view_set(true); reset role;

select '== An owner account that is not a manager here, or is disabled, has nothing to switch';
update public.app_users set role = 'employee' where email = 'yorgoaoun5@hotmail.com';
:as_mac select 'owner', x.* from :look x; reset role;
update public.app_users set role = 'manager', is_active = false where email = 'yorgoaoun5@hotmail.com';
:as_mac select 'owner', x.* from :look x; reset role;
update public.app_users set is_active = true where email = 'yorgoaoun5@hotmail.com';

select '== With the device check required';
update public.portal_device_switch set mode = 'required';
:as_mac select 'not passed', x.* from :look x; select public.portal_employee_view_set(true); reset role;
insert into public.portal_device_sessions (session_id, user_id) values (:'mac', :'owner');
:as_mac select 'switched: ' || (public.portal_employee_view_set(true) > now()); reset role;
:as_mac select 'passed', x.* from :look x; reset role;

select '== Closed to a browser, open to the server';
:as_mac select count(*) from public.portal_employee_views; delete from public.portal_employee_views; select public.portal_owner_account(); reset role;
set role service_role; select 'server reads the notes: ' || count(*) from public.portal_employee_views; reset role;
