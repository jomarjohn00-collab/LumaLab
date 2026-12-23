-- Behaviour tests for supabase/migrations/*_v150_social.sql against a Postgres with a minimal Supabase stub
-- (see tests/sql/run.sh). Each block switches to the "authenticated" role with a user's JWT claims, like PostgREST.
\set ON_ERROR_STOP 1
reset role;
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-00000000000a', 'a@x.io', now(), '{"username":"Alice_A"}'),
 ('00000000-0000-0000-0000-00000000000b', 'b@x.io', now(), '{"username":"bob"}'),
 ('00000000-0000-0000-0000-00000000000c', 'c@x.io', now(), '{"username":"BOB"}'),      -- taken (case-insensitive) -> no username, sign-up still works
 ('00000000-0000-0000-0000-00000000000d', 'd@x.io', now(), '{"username":"x"}');        -- invalid -> no username
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;

do $$ begin
  assert (select username from profiles where id = '00000000-0000-0000-0000-00000000000a') = 'alice_a', 'usernames are stored lower-case';
  assert (select username from profiles where id = '00000000-0000-0000-0000-00000000000c') is null, 'duplicate (case) username dropped at sign-up';
  assert (select username from profiles where id = '00000000-0000-0000-0000-00000000000d') is null, 'invalid username dropped at sign-up';
end $$;

-- C picks a username; uniqueness ignores case; reserved + invalid names refused
select pg_temp.as_user('00000000-0000-0000-0000-00000000000c'); set role authenticated;
select pg_temp.expect_error($q$update profiles set username = 'Bob' where id = auth.uid()$q$, 'case-insensitive unique');
select pg_temp.expect_error($q$update profiles set username = 'admin' where id = auth.uid()$q$, 'reserved');
select pg_temp.expect_error($q$update profiles set username = 'no spaces' where id = auth.uid()$q$, 'invalid chars');
update profiles set username = 'carol', invite_policy = 'following' where id = auth.uid();
do $$ begin assert username_available('CAROL') = true, 'own name counts as available to me'; end $$;
reset role;

-- A creates a project; B searches; A invites B (pending, no access yet)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a'); set role authenticated;
insert into projects (id, owner, name, data) values ('prj1', auth.uid(), 'Song', '{"bpm":100,"tracks":[{"id":"t1","name":"Lead"}],"clips":[{"id":"c1","trackId":"t1"}],"master":{}}');
do $$ begin assert (select count(*) from search_profiles('bo')) = 1, 'search by username'; end $$;
select invite_user_to_project('prj1', '00000000-0000-0000-0000-00000000000b', 'contributor', 'join my song');
-- C only accepts invites from people C follows
select pg_temp.expect_error($q$select invite_user_to_project('prj1', '00000000-0000-0000-0000-00000000000c', 'viewer')$q$, 'invite policy');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b'); set role authenticated;
do $$ begin
  assert (select count(*) from projects where id = 'prj1') = 0, 'no access before accepting';
  assert (select count(*) from notifications where type = 'invite') = 1, 'invite notification';
  assert (select count(*) from my_invitations()) = 1, 'invitation listed';
end $$;
-- B may not grant itself access
select pg_temp.expect_error($q$insert into project_collaborators (project_id, user_id, role) values ('prj1', auth.uid(), 'editor')$q$, 'no direct membership');
select respond_to_invite((select id from my_invitations() limit 1), true);
do $$ begin
  assert (select count(*) from projects where id = 'prj1') = 1, 'access after accepting';
  assert project_role('prj1') = 'contributor', 'role from invite';
end $$;
-- contributor: may add own track, may not edit A's track or project settings
update projects set data = jsonb_set(data, '{tracks}', (data->'tracks') || '[{"id":"t2","name":"Mine","createdBy":"00000000-0000-0000-0000-00000000000b"}]') where id = 'prj1';
select pg_temp.expect_error($q$update projects set data = jsonb_set(data, '{tracks,0,name}', '"hacked"') where id = 'prj1'$q$, 'contributor cannot edit others tracks');
select pg_temp.expect_error($q$update projects set data = jsonb_set(data, '{bpm}', '120') where id = 'prj1'$q$, 'contributor cannot change settings');
select pg_temp.expect_error($q$update projects set visibility = 'public' where id = 'prj1'$q$, 'only owner sets visibility');
insert into project_messages (project_id, body) values ('prj1', 'hi!');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a'); set role authenticated;
do $$ begin
  assert (select count(*) from notifications where type = 'invite_accepted') = 1, 'owner told about accept';
  assert (select count(*) from notifications where type = 'project_update') = 1, 'owner told about update';
  assert (select count(*) from project_messages where project_id = 'prj1') = 1, 'owner reads chat';
  assert (select count(*) from project_members('prj1')) = 2, 'members listed';
end $$;
update project_collaborators set role = 'viewer' where project_id = 'prj1';
insert into project_invite_links (project_id, token, role) values ('prj1', 'tok_abcdefghijklmnopqrstuvwxyz012345', 'viewer');
reset role;

-- D: not a member — no chat, joins by link as viewer, viewer cannot write
select pg_temp.as_user('00000000-0000-0000-0000-00000000000d'); set role authenticated;
select pg_temp.expect_error($q$insert into project_messages (project_id, body) values ('prj1', 'spam')$q$, 'non-member cannot chat');
do $$ begin assert (select count(*) from project_messages) = 0, 'non-member cannot read chat'; end $$;
select join_project_via_link('tok_abcdefghijklmnopqrstuvwxyz012345');
do $$ begin assert project_role('prj1') = 'viewer', 'link grants its role'; end $$;
update projects set name = 'nope' where id = 'prj1';
do $$ begin assert (select name from projects where id = 'prj1') = 'Song', 'viewer update is a no-op under RLS'; end $$;
-- follow + block
insert into follows (followee) values ('00000000-0000-0000-0000-00000000000a');
insert into blocks (blocked) values ('00000000-0000-0000-0000-00000000000a');
do $$ begin assert (select count(*) from follows where follower = auth.uid()) = 0, 'block removes follows'; end $$;
select pg_temp.expect_error($q$insert into follows (followee) values ('00000000-0000-0000-0000-00000000000a')$q$, 'cannot follow a blocked user');
insert into reports (target_user, reason) values ('00000000-0000-0000-0000-00000000000a', 'spam');
-- leave
delete from project_collaborators where project_id = 'prj1' and user_id = auth.uid();
do $$ begin assert project_role('prj1') is null, 'left the project'; end $$;
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a'); set role authenticated;
select pg_temp.expect_error($q$select invite_user_to_project('prj1', '00000000-0000-0000-0000-00000000000d', 'viewer')$q$, 'blocked user cannot be invited');
-- private profile hidden from search, owner deletes project (cascade cleans everything)
update profiles set visibility = 'private' where id = auth.uid();
delete from projects where id = 'prj1';
reset role;
do $$ begin
  assert (select count(*) from project_collaborators) = 0 and (select count(*) from project_messages) = 0, 'cascade';
end $$;
select 'SQL TESTS OK';
