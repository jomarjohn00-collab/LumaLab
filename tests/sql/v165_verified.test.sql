-- Behaviour tests for supabase/migrations/*_v165_verified.sql (run by tests/sql/run.sh after the 1.5 social tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-0000000000f1', 'jomarjohn00@gmail.com', now(), '{"username":"jomar"}'),
 ('00000000-0000-0000-0000-0000000000f2', 'eve@x.io', now(), '{"username":"eve"}'),
 ('00000000-0000-0000-0000-0000000000f3', 'mod@x.io', now(), '{"username":"mod_user"}');
do $$ begin
  -- since 1.6.8 the owner's account (confirmed auth e-mail) is set up as soon as it signs up; everyone else starts unverified
  assert (select verified from profiles where id = '00000000-0000-0000-0000-0000000000f1') = true, 'owner verified at sign-up (1.6.8)';
  assert (select verified from profiles where id = '00000000-0000-0000-0000-0000000000f2') = false, 'new profiles start unverified';
end $$;

-- the migration is idempotent and marks the owner's account (by auth e-mail) once it exists
\i supabase/migrations/20261224120000_v165_verified.sql
\i supabase/migrations/20261224120000_v165_verified.sql
do $$ declare t timestamptz; begin
  assert (select verified from profiles where id = '00000000-0000-0000-0000-0000000000f1'), 'owner account verified';
  t := (select verified_at from profiles where id = '00000000-0000-0000-0000-0000000000f1');
  assert t is not null, 'verified_at set';
  assert (select count(*) from profiles where verified) = 1, 'nobody else verified';
end $$;

-- a user cannot verify themselves (update), cannot un-verify via verified_at tricks, cannot insert a verified profile
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2'); set role authenticated;
select pg_temp.expect_error($q$update profiles set verified = true where id = auth.uid()$q$, 'self-verify blocked');
select pg_temp.expect_error($q$update profiles set verified_at = now() where id = auth.uid()$q$, 'verified_at blocked');
update profiles set bio = 'still allowed', verified = false where id = auth.uid();   -- unchanged value is fine
select pg_temp.expect_error($q$select set_profile_verified(auth.uid(), true)$q$, 'non-admin RPC blocked');
select pg_temp.expect_error($q$insert into app_admins (user_id) values (auth.uid())$q$, 'cannot make yourself admin');
select pg_temp.expect_error($q$select * from app_admins$q$, 'app_admins not readable');
do $$ begin
  assert (select bio from profiles where id = auth.uid()) = 'still allowed', 'normal profile edits still work';
  assert (select verified from profiles where id = auth.uid()) = false, 'still unverified';
  assert am_i_app_admin() = false, 'not admin';
  assert (select count(*) from verified_users(array['00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f2']::uuid[])) = 1, 'badge lookup';
end $$;
-- the owner (verified) cannot be un-verified by the owner either, only by an admin
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1'); set role authenticated;
select pg_temp.expect_error($q$update profiles set verified = false where id = auth.uid()$q$, 'cannot change own badge');
reset role;

-- a profile inserted through the API is always unverified
delete from profiles where id = '00000000-0000-0000-0000-0000000000f2';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2'); set role authenticated;
insert into profiles (id, username, verified, verified_at) values (auth.uid(), 'eve', true, now());
do $$ begin assert (select verified from profiles where id = auth.uid()) = false, 'insert cannot self-verify'; end $$;
reset role;

-- an admin (added in the SQL editor) can verify and un-verify others through the RPC
insert into app_admins (user_id) values ('00000000-0000-0000-0000-0000000000f3') on conflict do nothing;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f3'); set role authenticated;
do $$ begin
  assert am_i_app_admin(), 'admin';
  perform set_profile_verified('00000000-0000-0000-0000-0000000000f2', true);
  assert (select verified from profiles where id = '00000000-0000-0000-0000-0000000000f2'), 'admin verified eve';
  perform set_profile_verified('00000000-0000-0000-0000-0000000000f2', false);
  assert (select verified_at from profiles where id = '00000000-0000-0000-0000-0000000000f2') is null, 'admin removed it';
end $$;
reset role;
-- service role / SQL editor (postgres) may change it directly
update profiles set verified = true where id = '00000000-0000-0000-0000-0000000000f3';
select 'VERIFIED SQL TESTS OK';
