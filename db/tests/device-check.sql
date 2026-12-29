-- Plays five people against the device check's database rules. Run by run-device-check-test.sh;
-- what it prints is compared with device-check.expected.
--
-- Each "look" line reads:  who | refused for the device check | portal_owner | KPI page
\set ON_ERROR_STOP off
\set VERBOSITY terse
\set owner     '00000000-0000-0000-0000-0000000000a1'
\set manager   '00000000-0000-0000-0000-0000000000a2'
\set employee  '00000000-0000-0000-0000-0000000000a3'
\set collector '00000000-0000-0000-0000-0000000000a4'
\set stranger  '00000000-0000-0000-0000-0000000000a5'
\set s1 '00000000-0000-0000-0000-00000000b001'
\set s2 '00000000-0000-0000-0000-00000000b002'
\set s3 '00000000-0000-0000-0000-00000000b003'
\set s4 '00000000-0000-0000-0000-00000000b004'
\set s5 '00000000-0000-0000-0000-00000000b005'
\set look '(select public.second_step_missing(), public.portal_owner(), public.portal_kpi_allowed())'

insert into auth.users (id, email) values
  (:'owner', 'yorgoaoun5@hotmail.com'), (:'manager', 'manager@x.com'), (:'employee', 'Emp@x.com'), (:'collector', 'Col@x.com'), (:'stranger', 'nobody@x.com');
insert into public.app_users (email, display_name, role) values
  ('yorgoaoun5@hotmail.com', 'Owner', 'manager'), ('manager@x.com', 'Manager', 'manager'), ('emp@x.com', 'Employee', 'employee'), ('col@x.com', 'Collector', 'collector');
insert into public.portal_kpi_viewers (email) values ('emp@x.com'), ('col@x.com');

-- "Signed in as this person, with this session."
create function public.t_sign_in(p_user uuid, p_session uuid) returns void language sql as $$
  select set_config('request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated', 'session_id', p_session)::text, false);
$$;

\set everyone 'select public.t_sign_in(:\'owner\', :\'s1\'); set role authenticated; select \'owner\', x.* from :look x; reset role; select public.t_sign_in(:\'manager\', :\'s2\'); set role authenticated; select \'manager\', x.* from :look x; reset role; select public.t_sign_in(:\'employee\', :\'s3\'); set role authenticated; select \'employee\', x.* from :look x; reset role; select public.t_sign_in(:\'collector\', :\'s4\'); set role authenticated; select \'collector\', x.* from :look x; reset role; select public.t_sign_in(:\'stranger\', :\'s5\'); set role authenticated; select \'stranger\', x.* from :look x; reset role;'

select '== The file leaves the switch: ' || mode from public.portal_device_switch;
:everyone

select '== Invite: nothing is refused';
update public.portal_device_switch set mode = 'invite';
:everyone

select '== Required, nobody passed: only the collector goes on';
update public.portal_device_switch set mode = 'required';
:everyone

select '== Required, sessions that passed: as before';
insert into public.portal_device_sessions (session_id, user_id) values (:'s1', :'owner'), (:'s2', :'manager'), (:'s3', :'employee');
:everyone

select '== Required: a session that passed for someone else does not count';
select public.t_sign_in(:'owner', :'s2'); set role authenticated; select 'owner on the manager''s session', x.* from :look x; reset role;

select '== Required: unblocked until later today, then no longer';
insert into public.portal_device_passes (user_id, valid_until) values (:'employee', now() + interval '2 hours');
select public.t_sign_in(:'employee', :'s5'); set role authenticated; select 'employee, new session, unblocked', x.* from :look x; reset role;
update public.portal_device_passes set valid_until = now() - interval '1 minute';
select public.t_sign_in(:'employee', :'s5'); set role authenticated; select 'employee, new session, unblock over', x.* from :look x; reset role;

select '== The switch itself';
select public.t_sign_in(:'manager', :'s2'); set role authenticated; select public.portal_second_step_set('off'); reset role;
select public.t_sign_in(:'owner', :'s5'); set role authenticated; select public.portal_second_step_set('off'); reset role;
select 'still: ' || mode from public.portal_device_switch;
select public.t_sign_in(:'owner', :'s1'); set role authenticated;
select public.portal_second_step_set('banana');
select public.portal_second_step_set('off');
reset role;
select 'now: ' || mode from public.portal_device_switch;
delete from public.portal_device_sessions where user_id = :'owner';
select public.t_sign_in(:'owner', :'s1'); set role authenticated;
select public.portal_second_step_set('required');
select public.portal_second_step_set('invite');
reset role;
select 'now: ' || mode from public.portal_device_switch;
insert into public.portal_device_sessions (session_id, user_id) values (:'s1', :'owner');
select public.t_sign_in(:'owner', :'s1'); set role authenticated; select public.portal_second_step_set('required'); reset role;
select 'now: ' || mode from public.portal_device_switch;

select '== Closed to a browser, open to the server';
select public.t_sign_in(:'owner', :'s1'); set role authenticated;
select count(*) from public.portal_device_keys;
select count(*) from public.portal_device_nonces;
select count(*) from public.portal_device_sessions;
select count(*) from public.portal_device_passes;
update public.portal_device_switch set mode = 'off';
reset role;
set role anon; select public.second_step_missing(); reset role;
set role service_role; select 'server reads the switch: ' || mode from public.portal_device_switch; reset role;
