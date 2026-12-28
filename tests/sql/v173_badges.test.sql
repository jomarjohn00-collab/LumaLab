-- Behaviour tests for supabase/migrations/*_v173_badges_bugs.sql (run by tests/sql/run.sh after the 1.7.1 tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
\i supabase/migrations/20261229120000_v173_badges_bugs.sql

-- owner f1 (founder) · ana a03 · fan a04 come from the earlier tests; b01 is a brand-new user
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ('00000000-0000-0000-0000-000000000b01', 'newbie@x.io', now(), '{"username":"newbie"}');
do $$ begin assert (select username from profiles where id = '00000000-0000-0000-0000-000000000a03') = 'ana_sings', 'ana exists';
  assert not (select verified from profiles where id = '00000000-0000-0000-0000-000000000b01'), 'newbie starts unverified'; end $$;

-- ---------- a normal user can't give badges ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000a04'); set role authenticated;
select pg_temp.expect_error($q$select give_badge('ana_sings', 'beta_tester')$q$, 'fan cannot give badges');
do $$ begin assert not can_issue_badges(), 'fan is not an issuer'; end $$;

-- ---------- the founder offers a badge by username -> pending, not shown ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1'); set role authenticated;
do $$ declare r json; begin
  assert can_issue_badges(), 'founder can issue';
  r := give_badge('@Ana_Sings', 'beta_tester', 'thanks for testing');
  assert r->>'status' = 'pending', 'offer pending';
  assert (give_badge('ana_sings', 'verified', null))->>'status' = 'pending', 'second offer';
end $$;
select pg_temp.expect_error($q$select give_badge('nobody_here', 'beta_tester')$q$, 'unknown username');
select pg_temp.expect_error($q$select give_badge('ana_sings', 'founder')$q$, 'no founder badge');
select pg_temp.expect_error($q$select give_badge('ana_sings', 'admin')$q$, 'authority badges are not offered');
reset role;
do $$ begin
  assert (select status from user_badges where user_id = '00000000-0000-0000-0000-000000000a03' and badge = 'beta_tester') = 'pending', 'stored pending';
  assert not exists (select 1 from badges_of(array['00000000-0000-0000-0000-000000000a03'::uuid]) where badge = 'beta_tester'), 'pending badge not on profile';
  assert exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-000000000a03' and type = 'badge_offer' and body like 'beta_tester:%'), 'offer notification';
end $$;

-- ---------- recipient accepts one, declines the other ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000a03'); set role authenticated;
do $$ begin
  assert (select count(*) from my_badge_offers()) = 2, 'two offers waiting';
  assert respond_badge('beta_tester', true) = 'active', 'accepted';
  assert respond_badge('verified', false) = 'declined', 'declined';
end $$;
select pg_temp.expect_error($q$select respond_badge('beta_tester', true)$q$, 'nothing pending any more');
reset role;
do $$ begin
  assert exists (select 1 from badges_of(array['00000000-0000-0000-0000-000000000a03'::uuid]) where badge = 'beta_tester'), 'accepted badge shows';
  assert not exists (select 1 from badges_of(array['00000000-0000-0000-0000-000000000a03'::uuid]) where badge = 'verified'), 'declined badge hidden';
  assert (select count(*) from notifications where user_id = '00000000-0000-0000-0000-0000000000f1' and type = 'badge_reply') = 2, 'founder told about both answers';
end $$;

-- ---------- applications ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000b01'); set role authenticated;
select pg_temp.expect_error($q$insert into badge_applications (badge, reason) values ('verified', 'please verify me')$q$, 'verified needs specialty + link');
select pg_temp.expect_error($q$insert into badge_applications (badge, reason) values ('admin', 'let me in please')$q$, 'unknown badge');
select pg_temp.expect_error($q$insert into badge_applications (badge, reason, specialty, portfolio_links) values ('verified', 'short', 'singer', array['https://x.io'])$q$, 'reason too short');
insert into badge_applications (badge, reason, specialty, specialty_text, portfolio_links, status) values ('verified', 'I release music every month', 'rapper', 'Tagalog rap', array['https://soundcloud.com/fan'], 'approved');
insert into badge_applications (badge, reason) values ('beta_tester', 'love testing');
select pg_temp.expect_error($q$insert into badge_applications (badge, reason) values ('beta_tester', 'again')$q$, 'one open application per badge');
do $$ begin
  assert (select count(*) from badge_applications) = 2, 'applicant sees own applications';
  assert (select status from badge_applications where badge = 'verified') = 'pending', 'status forced to pending';
  assert (select count(*) from badge_application_queue()) = 0, 'queue is admins-only';
end $$;
select pg_temp.expect_error($q$select review_badge_application((select id from badge_applications where badge = 'verified'), true)$q$, 'applicant cannot approve');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000000a03'); set role authenticated;
do $$ begin assert (select count(*) from badge_applications) = 0, 'others cannot read applications'; end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1'); set role authenticated;
do $$ declare v uuid; b uuid; begin
  assert (select count(*) from badge_application_queue()) = 2, 'founder sees the queue';
  select id into v from badge_application_queue() where badge = 'verified'; select id into b from badge_application_queue() where badge = 'beta_tester';
  assert (review_badge_application(v, true, 'welcome'))->>'status' = 'approved', 'approve';
  assert (review_badge_application(b, false))->>'status' = 'declined', 'decline';
end $$;
reset role;
do $$ begin
  assert exists (select 1 from badges_of(array['00000000-0000-0000-0000-000000000b01'::uuid]) where badge = 'verified'), 'approved badge active';
  assert (select verified from profiles where id = '00000000-0000-0000-0000-000000000b01'), 'approved Verified sets the blue check';
  assert (select count(*) from notifications where user_id = '00000000-0000-0000-0000-000000000b01' and type = 'badge_application') = 2, 'applicant notified twice';
end $$;

-- ---------- bug reports: anyone can send, only admins read ----------
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claims', '{}', false); set role anon;
insert into bug_reports (message, app_version, info, status) values ('Monitoring is silent', 'LumaLab 1.7.3', '{"platform":"Android"}', 'fixed');
select pg_temp.expect_error($q$insert into bug_reports (message, user_id) values ('spoof', '00000000-0000-0000-0000-000000000a03')$q$, 'anon cannot claim a user');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000000b01'); set role authenticated;
insert into bug_reports (message, user_id) values ('Crackles on playback', auth.uid());
do $$ begin assert (select count(*) from bug_reports) = 0, 'users cannot read reports'; end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1'); set role authenticated;
do $$ begin
  assert (select count(*) from bug_reports) = 2, 'admins read reports';
  assert (select status from bug_reports where message = 'Monitoring is silent') = 'new', 'status forced to new';
end $$;
reset role;
\i supabase/migrations/20261229120000_v173_badges_bugs.sql
\echo 'v173 badges / applications / bug reports: ok'
