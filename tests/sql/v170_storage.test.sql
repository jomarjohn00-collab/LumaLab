-- Behaviour tests for supabase/migrations/*_v170_storage.sql: profile picture / cover uploads to the "avatars" bucket.
-- Reproduces the 1.6.x bug ("You don't have permission to do that") and proves both the 1.7.0 client path (plain insert)
-- and the migration (upsert works again) while other people's folders stay closed.
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
-- Supabase Storage has a unique (bucket_id, name) index; upsert = INSERT … ON CONFLICT (bucket_id, name) DO UPDATE … RETURNING
create unique index if not exists objects_bucket_name on storage.objects (bucket_id, name);
grant execute on function pg_temp.expect_error(text, text) to authenticated;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000017a1', 'pic-a@example.com', now()), ('00000000-0000-0000-0000-0000000017b2', 'pic-b@example.com', now())
  on conflict do nothing;

-- 1) the database as it was before 1.7.0 (no owner SELECT policy)
drop policy if exists "avatars: read own" on storage.objects;
select pg_temp.as_user('00000000-0000-0000-0000-0000000017a1'); set role authenticated;
-- the old app's upsert upload is refused by RLS (this is the reported bug)
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000017a1/avatar-1.webp')
  on conflict (bucket_id, name) do update set metadata = excluded.metadata returning id$q$, 'upsert without a SELECT policy must fail (1.6.x bug)');
-- the 1.7.0 app's plain insert (new file name every time) works even on the old database
insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000017a1/avatar-2.webp');
insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000017a1/cover-3.jpg');
-- nobody can write into someone else's folder
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000017b2/avatar-x.webp')$q$, 'write into another user''s folder');
reset role;

-- 2) after the 1.7.0 migration
\i supabase/migrations/20261227120000_v170_storage.sql
select pg_temp.as_user('00000000-0000-0000-0000-0000000017a1'); set role authenticated;
insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000017a1/avatar-1.webp')
  on conflict (bucket_id, name) do update set metadata = excluded.metadata returning id;
insert into storage.objects (bucket_id, name, metadata) values ('avatars', '00000000-0000-0000-0000-0000000017a1/avatar-1.webp', '{"v":2}')
  on conflict (bucket_id, name) do update set metadata = excluded.metadata returning id;  -- replacing works too
do $$ begin if (select count(*) from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-0000-0000-0000000017a1/%') <> 3 then raise exception 'owner should see 3 pictures'; end if; end $$;
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('avatars', '00000000-0000-0000-0000-0000000017b2/avatar-x.webp') on conflict (bucket_id, name) do update set metadata = excluded.metadata returning id$q$, 'upsert into another user''s folder');
-- an update can't move a picture into someone else's folder
select pg_temp.expect_error($q$update storage.objects set name = '00000000-0000-0000-0000-0000000017b2/stolen.webp' where name = '00000000-0000-0000-0000-0000000017a1/cover-3.jpg'$q$, 'move into another folder');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000017b2'); set role authenticated;
do $$ begin if exists (select 1 from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-0000-0000-0000000017a1/%') then raise exception 'another user must not list my files'; end if; end $$;
reset role;
select 'STORAGE SQL TESTS OK';
