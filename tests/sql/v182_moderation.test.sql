-- Behaviour tests for supabase/migrations/*_v182_moderation.sql (run by tests/sql/run.sh after the 1.7.6 tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
-- re-run safety: the migration applies twice more on top of everything
\i supabase/migrations/20261231180000_v182_moderation.sql
\i supabase/migrations/20261231180000_v182_moderation.sql

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000182000', 'jomarjohn00@gmail.com', now(), '{"username":"owner182"}'),
 ('00000000-0000-0000-0000-000000182001', 'bad182@x.io', now(), '{"username":"bad182"}'),
 ('00000000-0000-0000-0000-000000182002', 'alt182@x.io', now(), '{"username":"alt182"}'),
 ('00000000-0000-0000-0000-000000182003', 'ok182@x.io', now(), '{"username":"ok182"}'),
 ('00000000-0000-0000-0000-000000182004', 'r1182@x.io', now(), '{"username":"r1182"}'),
 ('00000000-0000-0000-0000-000000182005', 'r2182@x.io', now(), '{"username":"r2182"}'),
 ('00000000-0000-0000-0000-000000182006', 'r3182@x.io', now(), '{"username":"r3182"}'),
 ('00000000-0000-0000-0000-000000182007', 'spam182@x.io', now(), '{"username":"spam182"}'),
 ('00000000-0000-0000-0000-000000182008', 'fp182@x.io', now(), '{"username":"fp182"}') on conflict do nothing;
-- the owner may already exist from earlier suites under another id: use whoever holds the owner address
create temp table o182 as select id from auth.users where lower(email) = 'jomarjohn00@gmail.com' order by created_at limit 1;
grant select on o182 to authenticated;

-- ---------- 1. RLS: nobody writes the tables directly; device links are private ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000182001'); set role authenticated;
select pg_temp.expect_error($q$insert into bans (user_id, reason) values (auth.uid(), 'x')$q$, 'no direct ban insert');
select pg_temp.expect_error($q$select * from device_links$q$, 'device links not readable');
select pg_temp.expect_error($q$select * from abuse_events$q$, 'abuse events not readable');
select pg_temp.expect_error($q$select ban_user('00000000-0000-0000-0000-000000182003', 'x')$q$, 'non-admin cannot ban');
select pg_temp.expect_error($q$select unban_user('00000000-0000-0000-0000-000000182003')$q$, 'non-admin cannot unban');
select pg_temp.expect_error($q$select * from ban_list(true)$q$, 'non-admin cannot list bans');
select pg_temp.expect_error($q$select submit_ban_appeal('please let me back in')$q$, 'not banned: no appeal');
do $$ begin
  assert (register_device('install-bad-0001', 'fp-A') ->> 'banned')::boolean = false, 'clean account registers';
  assert not is_banned(), 'not banned';
end $$;

-- ---------- 2. the owner bans manually; the banned account is refused and sees its ban ----------
reset role; select pg_temp.as_user((select id::text from o182)); set role authenticated;
do $$ declare b uuid; begin
  assert is_app_admin(), 'owner is admin';
  b := ban_user('00000000-0000-0000-0000-000000182001', 'Harassing people in comments'); assert b is not null;
  assert ban_user('00000000-0000-0000-0000-000000182001', 'again') = b, 'second ban keeps the active one';
  assert (select count(*) from ban_list(true) where user_id = '00000000-0000-0000-0000-000000182001') = 1, 'listed';
end $$;
select pg_temp.expect_error($q$select ban_user((select id from o182), 'x')$q$, 'owner cannot be banned');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000182001'); set role authenticated;
do $$ declare s json; begin
  s := my_ban_status(); assert (s ->> 'banned')::boolean, 'banned'; assert s ->> 'reason' = 'Harassing people in comments';
  assert (select count(*) from bans) = 1, 'reads own ban only';
end $$;
select pg_temp.expect_error($q$insert into follows (follower, followee) values (auth.uid(), '00000000-0000-0000-0000-000000182003')$q$, 'banned cannot follow');

-- ---------- 3. ban evasion: a new account on the banned install is banned; same fingerprint only flags ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000182002'); set role authenticated;
do $$ declare s json; begin
  s := register_device('install-bad-0001', 'fp-A');
  assert (s ->> 'banned')::boolean, 'alt on the banned install is banned'; assert s ->> 'kind' = 'ban_evasion';
end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000182008'); set role authenticated;
do $$ declare s json; begin
  s := register_device('install-other-0002', 'fp-A');
  assert not (s ->> 'banned')::boolean, 'same fingerprint on another install does NOT ban';
end $$;
reset role;
do $$ begin
  assert (select count(*) from notifications where type = 'auto_ban' and actor = '00000000-0000-0000-0000-000000182002' and user_id = (select id from o182)) = 1, 'owner told about the evasion ban';
  assert (select count(*) from notifications where type = 'ban_flag' and actor = '00000000-0000-0000-0000-000000182008') >= 1, 'fingerprint match flagged to admins';
  assert (select related_user from bans where user_id = '00000000-0000-0000-0000-000000182002' and lifted_at is null) = '00000000-0000-0000-0000-000000182001', 'linked to the banned account';
end $$;

-- ---------- 4. appeal ("fill up") → owner's bell → Accept unbans / Decline keeps the ban ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000182001'); set role authenticated;
select pg_temp.expect_error($q$select submit_ban_appeal('short')$q$, 'appeal needs 10+ characters');
do $$ declare a uuid; begin
  a := submit_ban_appeal('I am sorry, it will not happen again.', 'bad182@x.io'); assert a is not null;
  assert (my_ban_status() -> 'appeal' ->> 'status') = 'pending';
end $$;
select pg_temp.expect_error($q$select submit_ban_appeal('another appeal while one is pending')$q$, 'one pending appeal');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000182002'); set role authenticated;
do $$ begin perform submit_ban_appeal('This is my only account, please check.'); end $$;
select pg_temp.expect_error($q$select review_ban_appeal((select id from ban_appeals limit 1), true)$q$, 'banned user cannot review');
reset role; select pg_temp.as_user((select id::text from o182)); set role authenticated;
do $$ declare a1 uuid; a2 uuid; r text; begin
  select appeal_id into a1 from notifications where type = 'ban_appeal' and actor = '00000000-0000-0000-0000-000000182001' and user_id = auth.uid();
  select appeal_id into a2 from notifications where type = 'ban_appeal' and actor = '00000000-0000-0000-0000-000000182002' and user_id = auth.uid();
  assert a1 is not null and a2 is not null, 'appeals arrive in the owner''s notifications';
  assert (select count(*) from ban_appeal_queue('pending')) >= 2, 'queue';
  r := review_ban_appeal(a1, true, 'OK, second chance'); assert r = 'accepted';
  assert not is_banned('00000000-0000-0000-0000-000000182001'), 'accepted = unbanned';
  r := review_ban_appeal(a2, false, 'Alt account'); assert r = 'declined';
  assert is_banned('00000000-0000-0000-0000-000000182002'), 'declined = still banned';
  assert review_ban_appeal(a1, false) = 'already_accepted', 'answering twice is harmless';
  assert (select count(*) from notifications where type = 'ban_appeal' and appeal_id in (a1, a2)) = 0, 'appeal cards removed';
end $$;
reset role;
do $$ begin
  assert (select count(*) from notifications where user_id = '00000000-0000-0000-0000-000000182001' and type = 'ban_lifted') = 1, 'user told: unbanned';
  assert (select count(*) from notifications where user_id = '00000000-0000-0000-0000-000000182002' and type = 'ban_appeal_declined') = 1, 'user told: declined';
end $$;
-- the alt stays banned (its own ban); a manual unban works too
select pg_temp.as_user((select id::text from o182)); set role authenticated;
do $$ begin assert unban_user('00000000-0000-0000-0000-000000182002', 'Verified'); assert not unban_user('00000000-0000-0000-0000-000000182002'), 'nothing to lift twice'; end $$;
-- the original account now unbanned: a new account on that install is fine
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000182003'); set role authenticated;
do $$ begin assert not (register_device('install-bad-0001', null) ->> 'banned')::boolean, 'install is clean after the unban'; end $$;

-- ---------- 5. reports: 3 different people → auto-ban; spam bursts → auto-ban ----------
reset role;
do $$ declare i int; begin
  for i in 4..6 loop
    perform pg_temp.as_user('00000000-0000-0000-0000-00000018200' || i); set local role authenticated;
    insert into reports (target_user, reason) values ('00000000-0000-0000-0000-000000182003', 'harassment');
    reset role;
  end loop;
  assert is_banned('00000000-0000-0000-0000-000000182003'), '3 reporters ban the account';
  assert (select kind from bans where user_id = '00000000-0000-0000-0000-000000182003' and lifted_at is null) = 'reports';
end $$;
do $$ declare i int; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-000000182007'); set local role authenticated;
  for i in 1..61 loop  -- follow / unfollow the same account over and over
    insert into follows (follower, followee) values (auth.uid(), '00000000-0000-0000-0000-000000182004');
    delete from follows where follower = auth.uid() and followee = '00000000-0000-0000-0000-000000182004';
    exit when is_banned();
  end loop;
  reset role;
  assert is_banned('00000000-0000-0000-0000-000000182007'), 'a follow burst bans the account (spam)';
  assert (select kind from bans where user_id = '00000000-0000-0000-0000-000000182007' and lifted_at is null) = 'spam';
end $$;
-- the owner is never auto-banned
do $$ declare i int; begin
  for i in 4..6 loop
    perform pg_temp.as_user('00000000-0000-0000-0000-00000018200' || i); set local role authenticated;
    insert into reports (target_user, reason) values ((select id from o182), 'spam');
    reset role;
  end loop;
  assert not is_banned((select id from o182)), 'owner never auto-banned';
end $$;
select 'v182 moderation (bans, ban evasion, appeals, auto-bans, RLS): ok' as result;

-- second owner: jomarjohngandres@gmail.com (confirmed) is owner + admin + founder
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000f182', 'jomarjohngandres@gmail.com', now(), '{"username":"jomargandres"}') on conflict (id) do nothing;
do $$ begin
  assert public.is_app_owner('00000000-0000-0000-0000-00000000f182'), 'second owner is owner';
  assert public.is_app_admin('00000000-0000-0000-0000-00000000f182'), 'second owner is admin';
  assert exists (select 1 from user_badges where user_id = '00000000-0000-0000-0000-00000000f182' and badge = 'founder' and status = 'active'), 'second owner has founder badge';
  assert '00000000-0000-0000-0000-00000000f182'::uuid in (select public.moderation_admin_ids()), 'second owner gets appeals';
end $$;
