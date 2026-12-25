-- Behaviour tests for supabase/migrations/*_v169_releases.sql (Studio-only publishing + Home feed), run by
-- tests/sql/run.sh after the 1.6.8 tests. Each block switches to the "authenticated" (or "anon") role with a user's JWT
-- claims, like PostgREST does.
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', coalesce(u, ''), false);
  perform set_config('request.jwt.claims', case when u is null then '' else json_build_object('sub', u)::text end, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
-- a finished render (as the current claims user): reserve, "upload" (superuser insert standing in for the storage API), complete
create or replace function pg_temp.ready_render(p text, secs real default 10) returns uuid language plpgsql as $$
declare j json; begin
  j := public.begin_render(p, 'mp3');
  insert into storage.objects (bucket_id, name, metadata) values ('studio-renders', j->>'path', '{"size": 5000}');
  perform public.complete_render((j->>'id')::uuid, secs, 48000, -1.0, -14.0, 5000, repeat('ab', 32));
  return (j->>'id')::uuid;
end $$;

-- users: artist A, collaborator C (may publish), collaborator D (may not), follower F, stranger S, blocked B
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000c01', 'a9@x.io', now(), '{"username":"artist_a"}'),
 ('00000000-0000-0000-0000-000000000c02', 'c9@x.io', now(), '{"username":"collab_c"}'),
 ('00000000-0000-0000-0000-000000000c03', 'd9@x.io', now(), '{"username":"collab_d"}'),
 ('00000000-0000-0000-0000-000000000c04', 'f9@x.io', now(), '{"username":"fan_f"}'),
 ('00000000-0000-0000-0000-000000000c05', 's9@x.io', now(), '{"username":"stranger_s"}'),
 ('00000000-0000-0000-0000-000000000c06', 'b9@x.io', now(), '{"username":"blocked_b"}');

\i supabase/migrations/20261226120000_v169_releases.sql
\i supabase/migrations/20261226120000_v169_releases.sql

insert into projects (id, owner, name, data, updated_at) values
 ('song9', '00000000-0000-0000-0000-000000000c01', 'Liwanag', '{"bpm":100,"tracks":[{"id":"t1","type":"audio"}],"clips":[{"id":"c1","trackId":"t1","start":0.5,"duration":9.5}]}', '2026-12-20 10:00+00'),
 ('empty9', '00000000-0000-0000-0000-000000000c01', 'Empty', '{"bpm":100,"tracks":[],"clips":[]}', '2026-12-20 10:00+00'),
 ('beat9', '00000000-0000-0000-0000-000000000c01', 'Beat', '{"bpm":90,"tracks":[{"id":"t1","type":"drums"}],"clips":[{"id":"c1","trackId":"t1","start":0,"duration":8}]}', '2026-12-20 10:00+00');
insert into project_collaborators (project_id, user_id, role) values ('song9', '00000000-0000-0000-0000-000000000c02', 'editor'), ('song9', '00000000-0000-0000-0000-000000000c03', 'editor');
insert into follows (follower, followee) values ('00000000-0000-0000-0000-000000000c04', '00000000-0000-0000-0000-000000000c01');
insert into blocks (blocker, blocked) values ('00000000-0000-0000-0000-000000000c01', '00000000-0000-0000-0000-000000000c06');
do $$ begin assert public.project_content_seconds('song9') = 10, 'content ends at 10 s'; end $$;

-- ---------- publishing permission ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c02'); set role authenticated;
update project_collaborators set can_publish = true where user_id = auth.uid();
do $$ begin assert not public.can_publish_project('song9', auth.uid()), 'collaborator cannot grant itself publishing (RLS: owner-only update)'; end $$;
select pg_temp.expect_error($q$select set_collaborator_publish('song9', auth.uid(), true)$q$, 'only the owner grants publishing');
select pg_temp.expect_error($q$select begin_render('song9')$q$, 'editor without permission cannot render for publishing');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01'); set role authenticated;
select set_collaborator_publish('song9', '00000000-0000-0000-0000-000000000c02', true);
select pg_temp.expect_error($q$select begin_render('empty9')$q$, 'empty project');
select pg_temp.expect_error($q$select begin_render('not-in-cloud')$q$, 'project must be in the cloud');
select pg_temp.expect_error($q$select begin_render('song9', 'flac')$q$, 'format');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
select pg_temp.expect_error($q$select begin_render('song9')$q$, 'stranger cannot render someone else''s private project');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c03'); set role authenticated;
select pg_temp.expect_error($q$select begin_render('song9')$q$, 'collaborator without publish permission');
reset role;

-- ---------- render upload + validation ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01'); set role authenticated;
create temp table j9 as select begin_render('song9', 'mp3') as j;
do $$ declare j json := (select j from j9); begin
  assert j->>'path' like '00000000-0000-0000-0000-000000000c01/%.mp3', 'path in the publisher''s folder';
  assert (select status from studio_renders where id = (j->>'id')::uuid) = 'uploading', 'reserved';
  assert (select origin_project_id from studio_renders where id = (j->>'id')::uuid) = 'song9', 'original project id recorded';
end $$;
select pg_temp.expect_error($q$select complete_render(((select j from j9)->>'id')::uuid, 10, 48000, -1, -14, 5000, repeat('ab', 32))$q$, 'not uploaded yet');
-- storage RLS: only the reserved path, only by its owner
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('studio-renders', auth.uid()::text || '/made-up.mp3')$q$, 'unreserved path refused');
insert into storage.objects (bucket_id, name, metadata) values ('studio-renders', (select j->>'path' from j9), '{"size": 4000}');
do $$ declare r json; begin
  r := complete_render(((select j from j9)->>'id')::uuid, 10, 48000, -1, -14, 5000, repeat('ab', 32));
  assert r->>'status' = 'failed' and r->>'error' like '%incomplete%', 'size mismatch fails the render';
end $$;
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('studio-renders', (select j->>'path' from j9) || 'x')$q$, 'failed render path is closed');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01');
do $$ declare j json; r json; begin
  j := begin_render('song9'); insert into storage.objects (bucket_id, name, metadata) values ('studio-renders', j->>'path', '{"size": 5000}');
  r := complete_render((j->>'id')::uuid, 6, 48000, -1, -14, 5000, repeat('ab', 32)); assert r->>'status' = 'failed' and r->>'error' like '%stopped%', 'short render rejected';
  j := begin_render('song9'); insert into storage.objects (bucket_id, name, metadata) values ('studio-renders', j->>'path', '{"size": 5000}');
  r := complete_render((j->>'id')::uuid, 10, 48000, -90, -70, 5000, repeat('ab', 32)); assert r->>'status' = 'failed' and r->>'error' like '%silent%', 'silent render rejected';
  j := begin_render('song9'); insert into storage.objects (bucket_id, name, metadata) values ('studio-renders', j->>'path', '{"size": 5000}');
  r := complete_render((j->>'id')::uuid, 10, 48000, 2.5, -8, 5000, repeat('ab', 32)); assert r->>'status' = 'failed' and r->>'error' like '%clips%', 'clipping render rejected';
  j := begin_render('song9'); insert into storage.objects (bucket_id, name, metadata) values ('studio-renders', j->>'path', '{"size": 5000}');
  update projects set updated_at = updated_at + interval '1 second' where id = 'song9';
  r := complete_render((j->>'id')::uuid, 10, 48000, -1, -14, 5000, repeat('ab', 32)); assert r->>'status' = 'failed' and r->>'error' like '%changed%', 'project edited during the render';
end $$;
-- a stranger can't upload into someone else's reserved path
do $$ declare j json; begin
  j := begin_render('song9'); perform set_config('lumalab.p9', j->>'path', false); perform set_config('lumalab.r9', j->>'id', false);
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('studio-renders', current_setting('lumalab.p9'))$q$, 'stranger upload refused');
select pg_temp.expect_error($q$select complete_render(current_setting('lumalab.r9')::uuid, 10, 48000, -1, -14, 5000, repeat('ab', 32))$q$, 'stranger cannot complete');
reset role;

-- ---------- publish ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01');
do $$ declare r1 uuid; r2 uuid; r3 uuid; rel uuid; begin
  r1 := pg_temp.ready_render('song9'); r2 := pg_temp.ready_render('song9'); r3 := pg_temp.ready_render('beat9', 8);
  assert (select status from studio_renders where id = r1) = 'ready', 'render ready';
  perform set_config('lumalab.r1', r1::text, false); perform set_config('lumalab.r2', r2::text, false); perform set_config('lumalab.r3', r3::text, false);
end $$;
set role authenticated;
select pg_temp.expect_error($q$insert into releases (user_id, kind, title, status, visibility) values (auth.uid(), 'single', 'Fake', 'published', 'public')$q$, 'no direct release insert');
select pg_temp.expect_error($q$insert into release_tracks (release_id, position, title, render_id, origin_project_id, published_by) values (gen_random_uuid(), 1, 'x', current_setting('lumalab.r1')::uuid, 'song9', auth.uid())$q$, 'no direct track insert');
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'single', 'title', 'X', 'artist_name', 'A', 'tracks', jsonb_build_array(jsonb_build_object('render_id', gen_random_uuid()))))$q$, 'unknown render');
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'album', 'title', 'X', 'artist_name', 'A', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r1')))))$q$, 'album needs 2+ tracks');
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'ep', 'title', 'X', 'artist_name', 'A', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r1')), jsonb_build_object('render_id', current_setting('lumalab.r1')))))$q$, 'duplicate track');
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'single', 'title', 'X', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r1')))))$q$, 'artist name required');
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'single', 'title', 'X', 'artist_name', 'A', 'tracks', jsonb_build_array(jsonb_build_object('render_id', (select id from studio_renders where status = 'failed' limit 1)))))$q$, 'failed render refused');
create temp table rel9 (name text, id uuid); grant select on rel9 to anon;
insert into rel9 select 'public', publish_release(jsonb_build_object('kind', 'single', 'title', 'Liwanag', 'artist_name', 'Artist A', 'genre', 'OPM', 'caption', 'NEW RELEASE OUT NOW!',
  'visibility', 'public', 'credits', jsonb_build_object('producer', jsonb_build_array('A')), 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r1'), 'title', 'Liwanag'))));
insert into rel9 select 'ep', publish_release(jsonb_build_object('kind', 'ep', 'title', 'Dalawa', 'artist_name', 'Artist A', 'visibility', 'followers',
  'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r2'), 'title', 'One'), jsonb_build_object('render_id', current_setting('lumalab.r3'), 'title', 'Two'))));
insert into rel9 select 'beat', publish_release(jsonb_build_object('kind', 'single', 'title', 'Beat Uno', 'artist_name', 'Artist A', 'content_type', 'beat', 'visibility', 'private', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r3')))));
insert into rel9 select 'unlisted', publish_release(jsonb_build_object('kind', 'single', 'title', 'Secret', 'artist_name', 'Artist A', 'visibility', 'unlisted', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r1')))));
insert into rel9 select 'draft', publish_release(jsonb_build_object('kind', 'album', 'title', 'Work in progress', 'status', 'draft', 'tracks', '[]'::jsonb));
insert into rel9 select 'future', publish_release(jsonb_build_object('kind', 'single', 'title', 'Soon', 'artist_name', 'Artist A', 'release_date', (current_date + 3)::text, 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.r1')))));
do $$ begin
  assert (select origin_project_id from release_tracks where release_id = (select id from rel9 where name = 'public')) = 'song9', 'track keeps the original project id';
  assert (select published_by from release_tracks where release_id = (select id from rel9 where name = 'public')) = auth.uid(), 'publishing user recorded';
  assert (select count(*) from release_tracks where release_id = (select id from rel9 where name = 'ep')) = 2, 'EP tracklist';
  assert (select status from releases where id = (select id from rel9 where name = 'draft')) = 'draft' and (select published_at from releases where id = (select id from rel9 where name = 'draft')) is null, 'draft';
  assert exists (select 1 from projects where id = 'song9'), 'the editable project is kept';
end $$;
select pg_temp.expect_error($q$update releases set visibility = 'public' where id = (select id from rel9 where name = 'beat')$q$, 'no direct update (function only)');
do $$ begin
  -- the direct update above affected nothing either way
  assert (select visibility from releases where id = (select id from rel9 where name = 'beat')) = 'private', 'still private';
end $$;
reset role;

-- a collaborator WITH permission publishes from the shared project; the project owner can then revoke it
select pg_temp.as_user('00000000-0000-0000-0000-000000000c02');
do $$ declare r uuid; rel uuid; begin
  r := pg_temp.ready_render('song9');
  perform set_config('lumalab.rc', r::text, false);
  rel := publish_release(jsonb_build_object('kind', 'single', 'title', 'Collab mix', 'artist_name', 'C', 'tracks', jsonb_build_array(jsonb_build_object('render_id', r))));
  assert (select user_id from releases where id = rel) = '00000000-0000-0000-0000-000000000c02', 'collaborator is the publishing user';
  assert (select origin_project_id from release_tracks where release_id = rel) = 'song9', 'origin = the owner''s project';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01'); set role authenticated;
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'single', 'title', 'Steal', 'artist_name', 'A', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.rc')))))$q$, 'cannot publish another user''s render');
select set_collaborator_publish('song9', '00000000-0000-0000-0000-000000000c02', false);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c02'); set role authenticated;
select pg_temp.expect_error($q$select publish_release(jsonb_build_object('kind', 'single', 'title', 'Again', 'artist_name', 'C', 'tracks', jsonb_build_array(jsonb_build_object('render_id', current_setting('lumalab.rc')))))$q$, 'permission revoked = no more publishing');
do $$ begin assert (select count(*) from library_page('shared')) >= 1, 'collaboration release in the Collaborations library'; end $$;
reset role;

-- ---------- 1.6.8 audio upload path is closed ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01'); set role authenticated;
select pg_temp.expect_error($q$insert into profile_projects (kind, title, audio_url) values ('track', 'Uploaded MP3', 'https://x.io/a.mp3')$q$, 'no audio-file songs');
select pg_temp.expect_error($q$insert into profile_projects (kind, title, audio_url) values ('composition', 'Sneaky', 'https://x.io/a.mp3')$q$, 'no audio on other kinds either');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('tracks', auth.uid()::text || '/track-1.mp3')$q$, 'tracks bucket closed for uploads');
insert into profile_projects (kind, title, url) values ('link', 'Website', 'https://x.io');
reset role;

-- ---------- visibility ----------
create or replace function pg_temp.sees(u text, rel text) returns boolean language plpgsql as $$ begin
  perform pg_temp.as_user(u); return public.can_view_release((select id from rel9 where name = rel), nullif(u, '')::uuid); end $$;
do $$ begin
  assert pg_temp.sees('00000000-0000-0000-0000-000000000c05', 'public'), 'stranger sees public';
  assert not pg_temp.sees('00000000-0000-0000-0000-000000000c05', 'ep'), 'stranger does not see followers-only';
  assert pg_temp.sees('00000000-0000-0000-0000-000000000c04', 'ep'), 'follower sees followers-only';
  assert not pg_temp.sees('00000000-0000-0000-0000-000000000c04', 'beat'), 'private hidden from followers';
  assert pg_temp.sees('00000000-0000-0000-0000-000000000c01', 'beat'), 'owner sees private';
  assert not pg_temp.sees('00000000-0000-0000-0000-000000000c04', 'draft'), 'drafts hidden';
  assert not pg_temp.sees('00000000-0000-0000-0000-000000000c05', 'unlisted'), 'unlisted hidden without the link';
  assert not pg_temp.sees('00000000-0000-0000-0000-000000000c05', 'future'), 'future release date hidden';
  assert pg_temp.sees('00000000-0000-0000-0000-000000000c01', 'future'), 'owner sees scheduled';
  assert not pg_temp.sees('00000000-0000-0000-0000-000000000c06', 'public'), 'blocked user sees nothing';
end $$;
-- the feed as different people (through RLS-safe functions, as PostgREST would call them)
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
do $$ declare ids uuid[]; begin
  ids := feed_release_ids('latest', 'all', 50);
  assert (select id from rel9 where name = 'public') = any(ids), 'public in the feed';
  assert not ((select id from rel9 where name = 'ep') = any(ids)), 'followers-only not in a stranger''s feed';
  assert not ((select id from rel9 where name = 'unlisted') = any(ids)) and not ((select id from rel9 where name = 'beat') = any(ids))
     and not ((select id from rel9 where name = 'draft') = any(ids)) and not ((select id from rel9 where name = 'future') = any(ids)), 'unlisted/private/draft/future never in feeds';
  assert not exists (select 1 from releases where visibility in ('private', 'unlisted', 'followers') or status = 'draft'), 'RLS: a stranger can select public releases only';
  assert get_release(null, 'not-a-token') is null, 'unknown link = nothing';
end $$;
reset role;
select set_config('lumalab.tok', (select share_token from releases where id = (select id from rel9 where name = 'unlisted')), false);
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
do $$ declare g json; begin
  g := get_release(null, current_setting('lumalab.tok'));
  assert g is not null and (g->>'preview_only')::boolean = false and json_array_length(g->'tracks') = 1 and (g->'tracks'->0->>'path') is not null, 'link opens it with playable tracks';
  assert can_view_release((select id from rel9 where name = 'unlisted')), 'link grant recorded';
  assert not ((select id from rel9 where name = 'unlisted') = any(feed_release_ids('latest', 'all', 50))), 'unlisted still not in feeds';
  assert get_release((select id from rel9 where name = 'beat')) is null, 'private release page hidden';
end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c04'); set role authenticated;
do $$ declare ids uuid[]; begin
  ids := feed_release_ids('latest', 'all', 50);
  assert (select id from rel9 where name = 'ep') = any(ids), 'followers-only in a follower''s feed';
  assert (select id from rel9 where name = 'ep') = any(feed_release_ids('latest_albums', 'all', 50)), 'EP in Latest Albums';
  assert not ((select id from rel9 where name = 'public') = any(feed_release_ids('latest', 'eps', 50))), 'EP filter';
  assert (select id from rel9 where name = 'public') = any(feed_release_ids('community', 'all', 50)), 'captioned release is a community post';
  assert (select id from rel9 where name = 'public') = any(feed_release_ids('for_you', 'all', 50)), 'followed artist in For You';
  assert (select count(*) from feed_artists('artists')) >= 1, 'artists filter';
end $$;
reset role;
select pg_temp.as_user(null); set role anon;
do $$ begin
  assert (select id from rel9 where name = 'public') = any(feed_release_ids('latest', 'all', 50)), 'signed-out visitors see public releases';
  assert (select count(*) from feed_page('latest', 'all', 50)) >= 1, 'feed_page rows';
  assert (get_release(null, current_setting('lumalab.tok'))->>'preview_only')::boolean, 'signed-out link: preview only (sign in to listen)';
end $$;
reset role;

-- storage: listening follows visibility
select set_config('lumalab.ppath', (select s.storage_path from release_tracks t join studio_renders s on s.id = t.render_id where t.release_id = (select id from rel9 where name = 'public')), false);
select set_config('lumalab.nvis', (select count(distinct s.storage_path) from release_tracks t join studio_renders s on s.id = t.render_id
   where public.can_view_release(t.release_id, '00000000-0000-0000-0000-000000000c05'))::text, false);
select set_config('lumalab.nall', (select count(*) from storage.objects where bucket_id = 'studio-renders')::text, false);
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
do $$ begin
  assert exists (select 1 from storage.objects where bucket_id = 'studio-renders' and name = current_setting('lumalab.ppath')), 'public release audio readable';
  assert (select count(*) from storage.objects where bucket_id = 'studio-renders') = current_setting('lumalab.nvis')::int, 'only audio of releases I may see is readable';
  assert current_setting('lumalab.nall')::int > current_setting('lumalab.nvis')::int, 'private / unpublished renders exist but stay unreadable';
end $$;
reset role;

-- ---------- interactions ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
do $$ declare pub uuid := (select id from rel9 where name = 'public'); j json; c json; begin
  j := toggle_release_like(pub); assert (j->>'liked')::boolean and (j->>'likes')::int = 1, 'like';
  j := toggle_release_like(pub); assert not (j->>'liked')::boolean and (j->>'likes')::int = 0, 'unlike';
  perform toggle_release_like(pub);
  j := toggle_release_save(pub); assert (j->>'saved')::boolean, 'save';
  c := add_release_comment(pub, 'Ganda!'); assert (c->>'comments')::int = 1, 'comment';
  perform add_release_comment(pub, 'reply', (c->>'id')::uuid);
  assert (select count(*) from list_release_comments(pub)) = 2, 'comments listed';
  assert (select count(*) from list_release_comments(pub) where parent_id is not null) = 1, 'reply';
  perform record_release_play(pub); perform record_release_play(pub);
  assert record_release_share(pub, 'link') = 1, 'share counted';
  assert (select count(*) from library_page('liked')) = 1, 'Liked Music';
  assert (select (row_to_json(x)->>'likes')::int from release_rows(array[pub]) x) = 1 and (select (row_to_json(x)->>'plays')::int from release_rows(array[pub]) x) = 1, 'real counts (plays de-duplicated within 30 s)';
end $$;
select pg_temp.expect_error($q$select toggle_release_like((select id from rel9 where name = 'beat'))$q$, 'cannot like a private release');
select pg_temp.expect_error($q$select add_release_comment((select id from rel9 where name = 'ep'), 'hi')$q$, 'cannot comment on followers-only as a stranger');
select pg_temp.expect_error($q$select add_release_comment((select id from rel9 where name = 'public'), '')$q$, 'empty comment');
insert into reports (reporter, release_id, reason, details) values (auth.uid(), (select id from rel9 where name = 'public'), 'inappropriate', 'test');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c06'); set role authenticated;
select pg_temp.expect_error($q$select add_release_comment((select id from rel9 where name = 'public'), 'hi')$q$, 'blocked user cannot comment');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01'); set role authenticated;
do $$ declare pub uuid := (select id from rel9 where name = 'public'); begin
  perform delete_release_comment((select id from release_comments where release_id = pub and parent_id is null));
  assert (select count(*) from list_release_comments(pub)) = 0, 'owner removes a comment (and its replies)';
  assert exists (select 1 from notifications where user_id = auth.uid() and type = 'release_like'), 'like notification';
  assert (select count(*) from library_page('singles')) >= 3 and (select count(*) from library_page('eps')) = 1 and (select count(*) from library_page('drafts')) = 2, 'library sections';
  perform set_release_visibility((select id from rel9 where name = 'beat'), 'public');
  assert (select visibility from releases where id = (select id from rel9 where name = 'beat')) = 'public', 'owner changes visibility';
  perform unpublish_release((select id from rel9 where name = 'beat'));
  assert (select status from releases where id = (select id from rel9 where name = 'beat')) = 'draft', 'unpublish = back to draft';
end $$;
reset role;

-- ---------- feed paging: keyset pages never repeat a row ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000c01');
do $$ declare r uuid; i int; begin
  for i in 1..5 loop r := pg_temp.ready_render('song9'); perform publish_release(jsonb_build_object('kind', 'single', 'title', 'Page ' || i, 'artist_name', 'A', 'tracks', jsonb_build_array(jsonb_build_object('render_id', r)))); end loop;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000c05'); set role authenticated;
do $$ declare p1 uuid[]; p2 uuid[]; p3 uuid[]; last record; allids uuid[]; begin
  p1 := feed_release_ids('recently_published', 'all', 3);
  select published_at, id into last from releases where id = p1[3];
  p2 := feed_release_ids('recently_published', 'all', 3, last.published_at, last.id);
  select published_at, id into last from releases where id = p2[array_length(p2, 1)];
  p3 := feed_release_ids('recently_published', 'all', 3, last.published_at, last.id);
  allids := p1 || p2 || p3;
  assert array_length(p1, 1) = 3 and array_length(p2, 1) = 3, 'full pages';
  assert (select count(distinct x) from unnest(allids) x) = array_length(allids, 1), 'no duplicates across pages';
  assert array_length(allids, 1) = (select count(*) from releases where status = 'published' and visibility = 'public' and (release_date is null or release_date <= current_date)), 'all public releases reached';
  assert array_length(feed_release_ids('trending', 'all', 2, null, null, 2), 1) = 2, 'ranked sections page with offsets';
end $$;
reset role;

select 'RELEASES SQL TESTS OK';
