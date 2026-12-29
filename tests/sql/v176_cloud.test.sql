-- Behaviour tests for supabase/migrations/*_v176_cloud_sync.sql (run by tests/sql/run.sh after the 1.7.5 tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
\i supabase/migrations/20261231120000_v176_cloud_sync.sql

insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000176001', 'own176@x.io', now(), '{"username":"own176"}'),
 ('00000000-0000-0000-0000-000000176002', 'inv176@x.io', now(), '{"username":"inv176"}'),
 ('00000000-0000-0000-0000-000000176003', 'str176@x.io', now(), '{"username":"str176"}') on conflict do nothing;
insert into storage.buckets (id, name, public) values ('audio', 'audio', false) on conflict (id) do nothing;
\i supabase/migrations/20261231120000_v176_cloud_sync.sql

-- ---------- 1. the database sets updated_at; conditional saves ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000176001'); set role authenticated;
insert into projects (id, owner, name, data, updated_at) values ('p176', auth.uid(), 'one', '{"tracks":[],"clips":[]}', '2001-01-01T00:00:00Z');
do $$ declare t timestamptz; n int; begin
  select updated_at into t from projects where id = 'p176';
  assert t > now() - interval '1 minute', 'insert: updated_at comes from the server clock, not the client';
  -- a save against an old version touches nothing (the app turns this into "Cloud copy changed")
  update projects set data = '{"tracks":[{"id":"t"}],"clips":[]}' where id = 'p176' and updated_at = '2001-01-01T00:00:00Z'; get diagnostics n = row_count;
  assert n = 0, 'stale conditional save affects no row';
  update projects set data = '{"tracks":[{"id":"t"}],"clips":[]}', updated_at = '2001-01-01T00:00:00Z' where id = 'p176' and updated_at = t; get diagnostics n = row_count;
  assert n = 1, 'save against the current version works';
  assert (select updated_at from projects where id = 'p176') >= t, 'client time ignored on update';
end $$;
do $$ declare t timestamptz; begin
  select updated_at into t from projects where id = 'p176';
  update projects set visibility = 'public' where id = 'p176';
  assert (select updated_at from projects where id = 'p176') = t, 'visibility change keeps the version (no false conflict)';
  update projects set visibility = 'private' where id = 'p176';
end $$;

-- ---------- 2. invitations: answering twice clears the notification and says so ----------
do $$ declare s uuid; begin s := invite_user_to_project('p176', '00000000-0000-0000-0000-000000176002', 'editor', null); assert s is not null; end $$;
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000176003'); set role authenticated;
select pg_temp.expect_error($q$select respond_invite((select id from project_shares where project_id = 'p176' limit 1), true)$q$, 'stranger cannot answer');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000176002'); set role authenticated;
do $$ declare s uuid; r text; begin
  select id into s from project_shares where project_id = 'p176' and invitee = auth.uid();
  assert (select count(*) from notifications where type = 'invite' and share_id = s) = 1, 'invite notification';
  r := respond_invite(s, true); assert r = 'accepted', 'first answer: accepted';
  assert project_role('p176') = 'editor', 'editor now';
end $$;
reset role;
-- a stale invite card (e.g. synced to another device) for the answered invitation
insert into notifications (user_id, actor, type, project_id, share_id, body)
  select '00000000-0000-0000-0000-000000176002', '00000000-0000-0000-0000-000000176001', 'invite', 'p176', id, 'one' from project_shares where project_id = 'p176' and invitee = '00000000-0000-0000-0000-000000176002';
select pg_temp.as_user('00000000-0000-0000-0000-000000176002'); set role authenticated;
do $$ declare s uuid; r text; begin
  select id into s from project_shares where project_id = 'p176' and invitee = auth.uid();
  r := respond_invite(s, false);
  assert r = 'already_answered', 'second answer: already_answered (no exception)';
  assert (select count(*) from notifications where type = 'invite' and share_id = s) = 0, 'and the stale notification is gone';
  assert project_role('p176') = 'editor', 'the first answer stands';
  perform respond_to_invite(s, false); -- the 1.7.5 name does not raise either
end $$;

-- ---------- 3. cloud audio quota ----------
insert into storage.objects (bucket_id, name, metadata) values ('audio', '00000000-0000-0000-0000-000000176001/p176/a1.flac', '{"size": 1000}');
reset role;
do $$ begin
  assert public.audio_folder_bytes('00000000-0000-0000-0000-000000176001') = 1000, 'usage counts the owner''s folder';
  assert (select file_size_limit from storage.buckets where id = 'audio') = 104857600, 'audio bucket has a size limit';
  assert (select 'audio/flac' = any (allowed_mime_types) from storage.buckets where id = 'audio'), 'FLAC allowed';
end $$;
insert into storage.objects (bucket_id, name, metadata) values ('audio', '00000000-0000-0000-0000-000000176001/p176/big.bin', '{"size": 2147483648}');
select pg_temp.as_user('00000000-0000-0000-0000-000000176001'); set role authenticated;
do $$ begin assert audio_usage() = 2147484648, 'my usage'; end $$;
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('audio', '00000000-0000-0000-0000-000000176001/p176/a2.flac')$q$, 'over quota: no new files');
select pg_temp.expect_error($q$select audio_folder_bytes('00000000-0000-0000-0000-000000176003')$q$, 'others'' usage is private');
reset role; select pg_temp.as_user('00000000-0000-0000-0000-000000176003'); set role authenticated;
insert into storage.objects (bucket_id, name, metadata) values ('audio', '00000000-0000-0000-0000-000000176003/px/a.flac', '{"size": 10}');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('audio', 'not-a-user/px/a.flac')$q$, 'only user folders');
reset role;
delete from storage.objects where name like '00000000-0000-0000-0000-00000017600%';
select 'v176 cloud saves / invitations / audio quota: ok' as result;
