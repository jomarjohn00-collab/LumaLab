-- Behaviour tests for supabase/migrations/*_v183_device_ban.sql (run by tests/sql/run.sh after the 1.8.2 tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u, ''), false);
  perform set_config('request.jwt.claims', case when u is null then '{"role":"anon"}' else json_build_object('sub', u, 'role', 'authenticated', 'email', (select email from auth.users where id = u::uuid))::text end, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
-- re-run safety: the migration applies twice more on top of everything (the 1.8.2 suite re-ran the 1.8.2 file)
\i supabase/migrations/20261231200000_v183_device_ban.sql
\i supabase/migrations/20261231200000_v183_device_ban.sql

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000183001', 'bad183@x.io', now(), '{"username":"bad183"}'),
 ('00000000-0000-0000-0000-000000183002', 'alt183@x.io', now(), '{"username":"alt183"}'),
 ('00000000-0000-0000-0000-000000183003', 'web183@x.io', now(), '{"username":"web183"}'),
 ('00000000-0000-0000-0000-000000183004', 'other183@x.io', now(), '{"username":"other183"}') on conflict do nothing;
create temp table o183 as select id from auth.users where lower(email) = 'jomarjohn00@gmail.com' order by created_at limit 1;
grant select on o183 to authenticated, anon;
-- hashed hardware ids as the phone sends them (sha256 hex)
create temp table hw183 as select encode(sha256('lumalab.device.v1:phoneA'::bytea), 'hex') as a, encode(sha256('lumalab.device.v1:phoneB'::bytea), 'hex') as b;
grant select on hw183 to authenticated, anon;

-- ---------- 0. shape: both register_device forms exist, no ambiguity; bad hashes are ignored ----------
do $$ begin
  assert to_regprocedure('public.register_device(text, text)') is not null, '1.8.2 form kept';
  assert to_regprocedure('public.register_device(text, text, text)') is not null, '1.8.3 form';
  assert to_regprocedure('public.device_ban_status(text, text)') is not null, 'device_ban_status';
  assert public.clean_hw_hash('xyz') is null and public.clean_hw_hash(repeat('A', 64)) = repeat('a', 64), 'hash check';
  assert exists (select 1 from information_schema.columns where table_name = 'device_links' and column_name = 'hw_hash'), 'hw_hash column';
end $$;

-- ---------- 1. the device is linked with its hardware hash; device_links stays private ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000183001'); set role authenticated;
do $$ begin
  assert not (register_device('install-183-aaaa', 'fp-183', (select a from hw183)) ->> 'banned')::boolean, 'clean account registers';
  assert not (register_device('install-183-aaaa', 'fp-183') ->> 'banned')::boolean, 'the 1.8.2 two-argument call still works';
end $$;
select pg_temp.expect_error($q$select hw_hash from device_links$q$, 'device links not readable');
reset role;
do $$ begin assert (select hw_hash from device_links where user_id = '00000000-0000-0000-0000-000000183001') = (select a from hw183), 'hash kept (not overwritten by the 2-arg call)'; end $$;

-- ---------- 2. the owner bans the account; the phone is banned even signed out ----------
select pg_temp.as_user((select id::text from o183)); set role authenticated;
do $$ begin perform ban_user('00000000-0000-0000-0000-000000183001', 'Spamming everyone'); end $$;
reset role; select pg_temp.as_user(null); set role anon;
do $$ declare s json; begin
  s := device_ban_status(null, (select a from hw183)); assert (s ->> 'banned')::boolean, 'phone banned (signed out, hardware id)'; assert s ->> 'kind' = 'device';
  s := device_ban_status('install-183-aaaa', null); assert (s ->> 'banned')::boolean, 'install banned (web fallback)';
  -- "Clear data": a NEW install id on the same phone is still banned through the hardware hash
  assert (device_ban_status('install-183-new0', (select a from hw183)) ->> 'banned')::boolean, 'cleared app data: still banned';
  assert not (device_ban_status('install-183-zzzz', (select b from hw183)) ->> 'banned')::boolean, 'another phone is not banned';
  assert not (device_ban_status(null, null) ->> 'banned')::boolean and not (device_ban_status('x', 'nothex') ->> 'banned')::boolean, 'nothing usable = not banned';
end $$;
select pg_temp.expect_error($q$select device_banned_by('install-183-aaaa', null)$q$, 'internal helper not callable');

-- ---------- 3. a new account after clearing data (new install id, same phone) is banned at sign-in ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000183002'); set role authenticated;
do $$ declare s json; begin
  s := register_device('install-183-new0', 'fp-other', (select a from hw183));
  assert (s ->> 'banned')::boolean, 'new account on the banned phone is banned'; assert s ->> 'kind' = 'ban_evasion';
  assert s ->> 'reason' like '%phone used by a banned account%', s ->> 'reason';
end $$;
select pg_temp.expect_error($q$insert into follows (follower, followee) values (auth.uid(), '00000000-0000-0000-0000-000000183004')$q$, 'device-banned account cannot follow');
-- a web account (no hardware id, other install) on another device stays clean
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000183003'); set role authenticated;
do $$ begin assert not (register_device('install-183-web1', null, null) ->> 'banned')::boolean, 'web account elsewhere is fine'; end $$;

-- ---------- 4. settings switch: device_ban = false ignores hardware hashes (install ids still count) ----------
reset role; update moderation_settings set device_ban = false where id = 1;
select pg_temp.as_user(null); set role anon;
do $$ begin
  assert not (device_ban_status('install-183-new1', (select a from hw183)) ->> 'banned')::boolean, 'hardware matching off';
  assert (device_ban_status('install-183-aaaa', null) ->> 'banned')::boolean, 'install id still matches';
end $$;
reset role; update moderation_settings set device_ban = true where id = 1;

-- ---------- 5. admin decisions stick; unbanning frees the phone ----------
select pg_temp.as_user((select id::text from o183)); set role authenticated;
do $$ begin
  assert not (device_ban_status(null, (select a from hw183)) ->> 'banned')::boolean, 'a signed-in admin is never locked out by a device';
  assert unban_user('00000000-0000-0000-0000-000000183002', 'Sibling, different person');
end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000183002'); set role authenticated;
do $$ begin assert not (register_device('install-183-new0', 'fp-other', (select a from hw183)) ->> 'banned')::boolean, 'a lifted evasion ban is not re-applied'; end $$;
reset role; select pg_temp.as_user((select id::text from o183)); set role authenticated;
do $$ begin assert unban_user('00000000-0000-0000-0000-000000183001', 'Second chance'); end $$;
reset role; select pg_temp.as_user(null); set role anon;
do $$ begin assert not (device_ban_status(null, (select a from hw183)) ->> 'banned')::boolean, 'unbanning the account frees the phone'; end $$;
reset role;
select 'v183 device bans (hardware hash, clear-data survival, signed-out check, settings switch, sticky admin decisions): ok' as result;
