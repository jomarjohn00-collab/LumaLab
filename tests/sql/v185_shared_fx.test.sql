-- Behaviour tests for supabase/migrations/20270101120000_v185_shared_fx.sql (run by tests/sql/run.sh after the 1.8.3 tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u, ''), false);
  perform set_config('request.jwt.claims', case when u is null then '{"role":"anon"}' else json_build_object('sub', u, 'role', 'authenticated')::text end, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
\i supabase/migrations/20270101120000_v185_shared_fx.sql
\i supabase/migrations/20270101120000_v185_shared_fx.sql

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000185001', 'a185@x.io', now(), '{"username":"alice185"}'),
 ('00000000-0000-0000-0000-000000185002', 'b185@x.io', now(), '{"username":"bob185"}'),
 ('00000000-0000-0000-0000-000000185003', 'c185@x.io', now(), '{"username":"carol185"}') on conflict do nothing;
create temp table ids185 (k text primary key, id text); grant all on ids185 to authenticated, anon;

-- ---------- 1. share: only preset-shaped payloads; direct writes refused ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000185001'); set role authenticated;
do $$ begin
  insert into ids185 values ('a', share_fx_preset('{"v":1,"name":"Bright Vox","chain":[["eqTone",{"low":1},true],["roomVerb",{},false]],"blend":0.7,"creator":"Alice"}', null, false));
  insert into ids185 values ('pub', share_fx_preset('{"name":"Public One","chain":[["punch",{},true]]}', null, true));
  assert (select count(*) from shared_fx_presets) = 2, 'owner sees own';
end $$;
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[["eqTone",{},true]],"tracks":[{"audio":"…"}]}')$q$, 'extra key (tracks) refused');
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[]}')$q$, 'empty chain refused');
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[["sidechain",{},true]]}')$q$, 'sidechain refused');
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[["a b;drop",{},true]]}')$q$, 'weird type refused');
select pg_temp.expect_error(format($q$select share_fx_preset('{"name":"X","chain":[["eqTone",{"k":"%s"},true]]}')$q$, repeat('x', 41000)), 'too large refused');
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[["eqTone",{},true]]}', 'javascript:alert(1)')$q$, 'bad art refused');
select pg_temp.expect_error($q$insert into shared_fx_presets (name, payload) values ('x', '{}')$q$, 'no direct insert');
select pg_temp.expect_error($q$update shared_fx_presets set is_public = true$q$, 'no direct update');

-- ---------- 2. get by link (anon too); others can't read the table directly ----------
reset role; select pg_temp.as_user(null); set role anon;
do $$ begin
  assert (get_shared_fx((select id from ids185 where k = 'a')) ->> 'name') = 'Bright Vox', 'anon opens link';
  assert (get_shared_fx((select id from ids185 where k = 'a')) ->> 'username') = 'alice185';
  assert get_shared_fx('nope12345678') is null, 'unknown id';
  assert (select count(*) from list_public_shared_fx()) = 1, 'public list has only the public one';
end $$;
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[["eqTone",{},true]]}')$q$, 'anon cannot share');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000185002'); set role authenticated;
do $$ begin assert (select count(*) from shared_fx_presets) = 0, 'bob cannot list alice rows directly'; end $$;

-- ---------- 3. send to @username → notification; rules ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000185001'); set role authenticated;
do $$ begin
  assert send_fx_to_username((select id from ids185 where k = 'a'), '@Bob185') = 'sent', 'sent';
  assert send_fx_to_username((select id from ids185 where k = 'a'), 'bob185') = 'already_sent', 'duplicate in 10 min collapses';
end $$;
select pg_temp.expect_error($q$select send_fx_to_username((select id from ids185 where k = 'a'), 'alice185')$q$, 'not to self');
select pg_temp.expect_error($q$select send_fx_to_username((select id from ids185 where k = 'a'), 'ghost185')$q$, 'unknown user');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000185002'); set role authenticated;
do $$ begin
  assert (select count(*) from notifications where user_id = auth.uid() and type = 'fx_share' and shared_fx_id = (select id from ids185 where k = 'a')) = 1, 'bob got it';
  assert send_fx_to_username((select id from ids185 where k = 'pub'), 'carol185') = 'sent', 'anyone can pass on a public preset';
end $$;
select pg_temp.expect_error($q$select send_fx_to_username((select id from ids185 where k = 'a'), 'carol185')$q$, 'cannot forward someone else''s link-only preset');
do $$ begin assert not delete_shared_fx((select id from ids185 where k = 'a')), 'bob cannot delete alice''s'; end $$;

-- ---------- 4. blocks + bans ----------
reset role;
insert into blocks (blocker, blocked) values ('00000000-0000-0000-0000-000000185003', '00000000-0000-0000-0000-000000185001');
select pg_temp.as_user('00000000-0000-0000-0000-000000185001'); set role authenticated;
select pg_temp.expect_error($q$select send_fx_to_username((select id from ids185 where k = 'a'), 'carol185')$q$, 'blocked: cannot send');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000185003'); set role authenticated;
do $$ begin assert get_shared_fx((select id from ids185 where k = 'a')) is null, 'blocked: cannot open'; assert (select count(*) from list_public_shared_fx()) = 0, 'blocked: hidden in browse'; end $$;
reset role;
insert into bans (user_id, reason) values ('00000000-0000-0000-0000-000000185001', 'test') on conflict do nothing;
select pg_temp.as_user('00000000-0000-0000-0000-000000185001'); set role authenticated;
select pg_temp.expect_error($q$select share_fx_preset('{"name":"X","chain":[["eqTone",{},true]]}')$q$, 'banned cannot share');
select pg_temp.expect_error($q$select send_fx_to_username((select id from ids185 where k = 'a'), 'bob185')$q$, 'banned cannot send');
reset role; select pg_temp.as_user(null); set role anon;
do $$ begin assert get_shared_fx((select id from ids185 where k = 'a')) is null, 'banned owner''s presets hidden'; end $$;
reset role;
update bans set lifted_at = now() where user_id = '00000000-0000-0000-0000-000000185001';

-- ---------- 5. delete cascades the notification ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000185001'); set role authenticated;
do $$ begin assert delete_shared_fx((select id from ids185 where k = 'a')), 'owner deletes'; end $$;
reset role;
do $$ begin assert not exists (select 1 from notifications where type = 'fx_share' and shared_fx_id = (select id from ids185 where k = 'a')), 'notification gone'; end $$;
\echo v185 shared fx: ok
