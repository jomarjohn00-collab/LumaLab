-- Behaviour tests for supabase/migrations/*_v175_collab_presets.sql (run by tests/sql/run.sh after the 1.7.3 tests).
-- Every statement runs as the signed-in role ("authenticated") with that user's id, the way PostgREST runs app requests,
-- and uses the same INSERT … ON CONFLICT DO UPDATE the app's supabase-js upsert sends.
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
\i supabase/migrations/20261230120000_v175_collab_presets.sql

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000175001', 'own175@x.io', now(), '{"username":"own175"}'),
 ('00000000-0000-0000-0000-000000175002', 'inv175@x.io', now(), '{"username":"inv175"}'),
 ('00000000-0000-0000-0000-000000175003', 'str175@x.io', now(), '{"username":"str175"}'),
 ('00000000-0000-0000-0000-000000175004', 'joi175@x.io', now(), '{"username":"joi175"}') on conflict do nothing;

-- ---------- owner: first cloud save is an upsert (this failed before 1.7.5) ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000175001'); set role authenticated;
insert into projects (id, owner, name, data, app_version, updated_at) values ('p175', auth.uid(), 'test', '{"tracks":[],"clips":[]}', '1.7.5', now())
  on conflict (id) do update set name = excluded.name, data = excluded.data, updated_at = excluded.updated_at;
insert into projects (id, owner, name, data, app_version, updated_at) values ('p175', auth.uid(), 'test', '{"tracks":[],"clips":[]}', '1.7.5', now())
  on conflict (id) do update set name = excluded.name, data = excluded.data, updated_at = excluded.updated_at;
insert into projects (id, owner, name, data, app_version, updated_at) values ('p175b', auth.uid(), 'two', '{"tracks":[],"clips":[]}', '1.7.5', now())
  on conflict (id) do update set name = excluded.name;
do $$ declare s1 uuid; s2 uuid; begin
  assert owns_project('p175') and project_role('p175') = 'owner', 'owner owns the saved project';
  s1 := invite_user_to_project('p175', '00000000-0000-0000-0000-000000175002', 'editor', 'join me');
  s2 := invite_user_to_project('p175b', '00000000-0000-0000-0000-000000175002', 'viewer', null);
  assert s1 is not null and s2 is not null, 'invitations sent';
  assert (select count(*) from project_invitations('p175')) = 1, 'owner sees the invitation';
end $$;
select pg_temp.expect_error($q$select invite_user_to_project('p175', '00000000-0000-0000-0000-000000175001', 'editor', null)$q$, 'cannot invite yourself');
insert into project_invite_links (project_id, token, role, enabled, updated_at) values ('p175', 'tok175tok175tok175tok175tok175xy', 'viewer', true, now())
  on conflict (project_id) do update set token = excluded.token, role = excluded.role, enabled = excluded.enabled, updated_at = excluded.updated_at;
insert into project_invite_links (project_id, token, role, enabled, updated_at) values ('p175', 'tok175tok175tok175tok175tok175xy', 'contributor', true, now())
  on conflict (project_id) do update set token = excluded.token, role = excluded.role, enabled = excluded.enabled, updated_at = excluded.updated_at;
update projects set visibility = 'public' where id = 'p175';
update projects set visibility = 'private' where id = 'p175';
insert into project_shares (project_id, owner, invitee_email, role) values ('p175', auth.uid(), 'later175@x.io', 'viewer');
do $$ begin assert (select count(*) from project_members('p175')) = 1, 'owner is a member'; end $$;

-- ---------- stranger: blocked everywhere ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175003'); set role authenticated;
do $$ begin
  assert not exists (select 1 from projects where id = 'p175'), 'stranger cannot read';
  assert not exists (select 1 from project_invite_links where project_id = 'p175'), 'stranger cannot read link';
  assert (select count(*) from project_invitations('p175')) = 0, 'stranger sees no invitations';
end $$;
select pg_temp.expect_error($q$insert into projects (id, owner, name, data) values ('p175', auth.uid(), 'x', '{}') on conflict (id) do update set name = excluded.name$q$, 'stranger cannot overwrite via upsert');
select pg_temp.expect_error($q$insert into projects (id, owner, name, data) values ('p175x', '00000000-0000-0000-0000-000000175001', 'x', '{}')$q$, 'stranger cannot create a project in the owner''s name');
select pg_temp.expect_error($q$select invite_user_to_project('p175', '00000000-0000-0000-0000-000000175004', 'editor', null)$q$, 'stranger cannot invite');
select pg_temp.expect_error($q$insert into project_invite_links (project_id, token, role, enabled) values ('p175', 'evil', 'editor', true) on conflict (project_id) do update set token = excluded.token$q$, 'stranger cannot replace the link');
select pg_temp.expect_error($q$select respond_to_invite((select id from project_shares where project_id = 'p175' and invitee is not null limit 1), true)$q$, 'stranger cannot answer');
do $$ declare n int; begin update projects set visibility = 'public' where id = 'p175'; get diagnostics n = row_count; assert n = 0, 'stranger cannot change visibility'; end $$;

-- ---------- invitee: accept one, decline the other ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175002'); set role authenticated;
do $$ declare a uuid; d uuid; begin
  assert (select count(*) from my_invitations()) = 2, 'two invitations';
  assert (select count(*) from notifications where type = 'invite') = 2, 'two invite notifications';
  assert not exists (select 1 from projects where id = 'p175'), 'no access before accepting';
  select id into a from project_shares where project_id = 'p175' and invitee = auth.uid();
  select id into d from project_shares where project_id = 'p175b' and invitee = auth.uid();
  perform respond_to_invite(a, true);
  perform respond_to_invite(d, false);
  assert project_role('p175') = 'editor', 'accepted -> editor';
  assert project_role('p175b') is null, 'declined -> no access';
  assert exists (select 1 from projects where id = 'p175'), 'editor reads the project';
  assert not exists (select 1 from projects where id = 'p175b'), 'decliner cannot read';
  assert (select count(*) from notifications where type = 'invite') = 0, 'invite notifications cleared';
end $$;
select pg_temp.expect_error($q$select respond_to_invite((select id from project_shares where project_id = 'p175' and invitee = auth.uid()), false)$q$, 'cannot answer twice');
-- editor saves the owner's project with the same upsert the app uses
insert into projects (id, owner, name, data, app_version, updated_at) values ('p175', '00000000-0000-0000-0000-000000175001', 'test', '{"tracks":[{"id":"t1"}],"clips":[]}', '1.7.5', now())
  on conflict (id) do update set name = excluded.name, data = excluded.data, updated_at = excluded.updated_at;
insert into storage.objects (bucket_id, name) values ('audio', '00000000-0000-0000-0000-000000175001/p175/a1.bin');
select pg_temp.expect_error($q$update projects set visibility = 'public' where id = 'p175'$q$, 'editor cannot change visibility');
select pg_temp.expect_error($q$select invite_user_to_project('p175', '00000000-0000-0000-0000-000000175003', 'editor', null)$q$, 'editor cannot invite');
insert into project_messages (project_id, user_id, body) values ('p175', auth.uid(), 'hi');
reset role;
do $$ begin
  assert (select owner from projects where id = 'p175') = '00000000-0000-0000-0000-000000175001', 'owner kept';
  assert exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-000000175001' and type = 'invite_accepted'), 'owner told: accepted';
  assert exists (select 1 from notifications where user_id = '00000000-0000-0000-0000-000000175001' and type = 'invite_declined'), 'owner told: declined';
  assert (select status from project_shares where project_id = 'p175b' and invitee = '00000000-0000-0000-0000-000000175002') = 'declined', 'stored declined';
end $$;

-- ---------- invite link ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000175004'); set role authenticated;
do $$ begin perform join_project_via_link('tok175tok175tok175tok175tok175xy'); assert project_role('p175') = 'contributor', 'joined as contributor'; end $$;

-- ---------- owner manages members ----------
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175001'); set role authenticated;
do $$ declare n int; begin
  update project_collaborators set role = 'viewer' where project_id = 'p175' and user_id = '00000000-0000-0000-0000-000000175002'; get diagnostics n = row_count; assert n = 1, 'owner changes a role';
  delete from project_collaborators where project_id = 'p175' and user_id = '00000000-0000-0000-0000-000000175004'; get diagnostics n = row_count; assert n = 1, 'owner removes a member';
  assert (select count(*) from project_members('p175')) = 2, 'owner + invitee';
end $$;

-- ---------- fx_presets + preset-art ----------
insert into fx_presets (id, user_id, name, chain, image_url) values ('pre175', auth.uid(), 'telephony', '[{"type":"reverb"}]', 'https://x.supabase.co/storage/v1/object/public/preset-art/a.jpg')
  on conflict (id) do update set name = excluded.name, chain = excluded.chain;
insert into fx_presets (id, user_id, name, chain) values ('pre175', auth.uid(), 'telephony 2', '[]') on conflict (id) do update set name = excluded.name, chain = excluded.chain;
insert into storage.objects (bucket_id, name) values ('preset-art', '00000000-0000-0000-0000-000000175001/pre175.jpg');
select pg_temp.expect_error($q$insert into fx_presets (id, user_id, name) values ('bad id!', auth.uid(), 'x')$q$, 'id format');
select pg_temp.expect_error($q$insert into fx_presets (id, user_id, name) values ('pre175n', auth.uid(), '')$q$, 'name required');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175003'); set role authenticated;
do $$ begin assert not exists (select 1 from fx_presets where id = 'pre175'), 'private preset hidden'; end $$;
select pg_temp.expect_error($q$insert into fx_presets (id, user_id, name) values ('pre175', auth.uid(), 'stolen') on conflict (id) do update set name = excluded.name$q$, 'cannot overwrite another user''s preset');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('preset-art', '00000000-0000-0000-0000-000000175001/evil.jpg')$q$, 'no writes in another user''s photo folder');
do $$ declare n int; begin delete from fx_presets where id = 'pre175'; get diagnostics n = row_count; assert n = 0, 'cannot delete another user''s preset'; end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175001'); set role authenticated;
update fx_presets set is_public = true where id = 'pre175';
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175003'); set role authenticated;
do $$ begin assert exists (select 1 from fx_presets where id = 'pre175'), 'public preset visible'; end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000175001'); set role authenticated;
do $$ declare n int; begin delete from fx_presets where id = 'pre175'; get diagnostics n = row_count; assert n = 1, 'owner deletes'; end $$;
reset role;
select 'v175 collaboration / cloud save / presets: ok' as result;
