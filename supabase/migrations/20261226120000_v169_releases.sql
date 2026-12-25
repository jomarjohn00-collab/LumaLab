-- LumaLab Studio 1.6.9 — Studio-only publishing and the Home music feed. Additive and safe to re-run (idempotent).
-- Needs the 1.5.0, 1.6.5 and 1.6.8 migrations first (supabase/schema.sql includes all of them).
-- Apply: Supabase dashboard -> SQL editor -> paste this whole file -> Run   (or: supabase db push / psql -f this file)
--
-- The rule: only audio RENDERED BY LUMALAB STUDIO FROM A STUDIO PROJECT can be published. The database enforces it:
--  * A render is started with begin_render(project): the project must be in the publisher's LumaLab cloud, have
--    something recorded, and the caller must be its owner or a collaborator the owner allowed to publish
--    (project_collaborators.can_publish). The render row records the ORIGINAL PROJECT ID, the project revision and the
--    publishing user, and reserves one storage path.
--  * The rendered file may only be uploaded to that reserved path in the private "studio-renders" bucket (storage RLS),
--    and complete_render() accepts it only if the file exists, its size matches, the length covers the project's
--    content, the peak/sample rate are sane, and the project was not changed while it rendered.
--  * publish_release() accepts only "ready" renders made by the caller from projects the caller may still publish.
--    Releases and their tracks cannot be written any other way (no insert/update policies) — never from a filename or
--    a flag the app sends.
--  * Uploading audio files as songs (the 1.6.8 profile "Publish a song" upload) is switched off: no new 'track' items
--    or audio_url values in profile_projects, and no more uploads to the public "tracks" bucket. Existing 1.6.8 uploads
--    stay where they are (playable on the owner's profile, never in the Home feed) until the owner deletes them.
--  * Visibility: public (everyone allowed to see the artist's profile), followers only, private (owner only), unlisted
--    (people who opened the share link), drafts (owner only); a future release date keeps it hidden until that day;
--    blocked people never see each other's releases. Home feeds show public + followers-only releases only.
--  * Likes, saves, comments + replies, shares, plays (listening history) and reports, with counts always COUNTED from
--    the rows (never stored), personalised "For You" and a chronological feed, with keyset/offset pagination.

-- =====================================================================================================
-- 1. who may publish a project
-- =====================================================================================================
alter table public.project_collaborators add column if not exists can_publish boolean not null default false;

create or replace function public.can_publish_project(p text, u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and (
    exists (select 1 from projects where id = p and owner = u)
    or exists (select 1 from project_collaborators c join projects pr on pr.id = c.project_id
                where c.project_id = p and c.user_id = u and c.can_publish and c.role in ('editor', 'contributor')
                  and not public.is_blocked_between(u, pr.owner)));
$$;

-- only the project owner may give or take publishing permission (RLS already limits collaborator updates to the owner;
-- this also stops a collaborator row being created with the permission already on)
create or replace function public.collab_publish_rules() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' and new.can_publish and public.project_owner(new.project_id) is distinct from auth.uid() then new.can_publish := false; end if;
  if tg_op = 'UPDATE' and new.can_publish is distinct from old.can_publish and auth.uid() is not null
     and public.project_owner(new.project_id) is distinct from auth.uid() then
    raise exception 'Only the project owner can change publishing permission' using errcode = '42501'; end if;
  return new;
end $$;
drop trigger if exists collab_publish_rules on public.project_collaborators;
create trigger collab_publish_rules before insert or update on public.project_collaborators for each row execute function public.collab_publish_rules();

create or replace function public.set_collaborator_publish(p_project text, p_user uuid, p_allow boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if public.project_owner(p_project) is distinct from auth.uid() then raise exception 'Only the project owner can change publishing permission' using errcode = '42501'; end if;
  update project_collaborators set can_publish = coalesce(p_allow, false) where project_id = p_project and user_id = p_user;
  if not found then raise exception 'That person is not a collaborator on this project' using errcode = '22023'; end if;
end $$;

-- end of the last clip of a cloud project (seconds) — what a render of it has to cover
create or replace function public.project_content_seconds(p text) returns real
language sql stable security definer set search_path = public as $$
  select coalesce(max(
           (case when jsonb_typeof(c->'start') = 'number' then (c->>'start')::float8 else 0 end)
         + (case when jsonb_typeof(c->'duration') = 'number' then (c->>'duration')::float8 else 0 end)), 0)::real
    from projects pr
    cross join lateral jsonb_array_elements(case when jsonb_typeof(pr.data->'clips') = 'array' then pr.data->'clips' else '[]'::jsonb end) c
   where pr.id = p;
$$;

-- =====================================================================================================
-- 2. renders, releases, tracks, interactions
-- =====================================================================================================
create table if not exists public.studio_renders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,   -- the publishing user
  project_id text references public.projects(id) on delete set null,                     -- live link to the project
  origin_project_id text not null,                                                        -- kept even if the project is deleted
  project_rev timestamptz not null,                                                       -- projects.updated_at when the render started
  project_name text,
  format text not null default 'mp3' check (format in ('mp3', 'wav')),
  storage_path text not null unique,
  status text not null default 'uploading' check (status in ('uploading', 'ready', 'failed')),
  duration_s real, sample_rate int, peak_dbfs real, lufs real, bytes bigint, sha256 text, error text,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists studio_renders_user on public.studio_renders (user_id, created_at desc);
create index if not exists studio_renders_project on public.studio_renders (origin_project_id);
alter table public.studio_renders enable row level security;

create table if not exists public.releases (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('single', 'ep', 'album')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  artist_name text check (artist_name is null or char_length(artist_name) <= 80),
  featured_artists text[] not null default '{}' check (cardinality(featured_artists) <= 10),
  caption text check (caption is null or char_length(caption) <= 500),
  description text check (description is null or char_length(description) <= 2000),
  genre text check (genre is null or char_length(genre) <= 30),
  mood text check (mood is null or char_length(mood) <= 30),
  language text check (language is null or char_length(language) <= 40),
  content_type text not null default 'song' check (content_type in ('song', 'beat', 'vocals', 'instrumental')),
  credits jsonb not null default '{}' check (jsonb_typeof(credits) = 'object' and pg_column_size(credits) < 8000),
  artwork_url text check (artwork_url is null or (artwork_url ~ '^https://[^\s<>"]+$' and char_length(artwork_url) <= 500)),
  visibility text not null default 'public' check (visibility in ('public', 'followers', 'private', 'unlisted')),
  status text not null default 'draft' check (status in ('draft', 'published')),
  release_date date,
  share_token text not null unique default replace(gen_random_uuid()::text, '-', ''),
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists releases_feed on public.releases (status, visibility, published_at desc, id desc);
create index if not exists releases_user on public.releases (user_id, status, published_at desc);
alter table public.releases enable row level security;

create table if not exists public.release_tracks (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.releases(id) on delete cascade,
  position int not null check (position between 1 and 40),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  render_id uuid not null references public.studio_renders(id) on delete cascade,
  origin_project_id text not null,
  published_by uuid not null references auth.users(id) on delete cascade,
  credits jsonb not null default '{}' check (jsonb_typeof(credits) = 'object' and pg_column_size(credits) < 4000),
  duration_s real,
  created_at timestamptz not null default now()
);
create index if not exists release_tracks_release on public.release_tracks (release_id, position);
create index if not exists release_tracks_project on public.release_tracks (origin_project_id);
alter table public.release_tracks enable row level security;

create table if not exists public.release_likes (release_id uuid not null references public.releases(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, created_at timestamptz not null default now(), primary key (release_id, user_id));
create table if not exists public.release_saves (release_id uuid not null references public.releases(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, created_at timestamptz not null default now(), primary key (release_id, user_id));
create table if not exists public.release_link_grants (release_id uuid not null references public.releases(id) on delete cascade, user_id uuid not null references auth.users(id) on delete cascade, created_at timestamptz not null default now(), primary key (release_id, user_id));
create table if not exists public.release_comments (
  id uuid primary key default gen_random_uuid(),
  release_id uuid not null references public.releases(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  parent_id uuid references public.release_comments(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists release_comments_release on public.release_comments (release_id, created_at);
create table if not exists public.release_plays (id bigserial primary key, release_id uuid not null references public.releases(id) on delete cascade, user_id uuid references auth.users(id) on delete cascade, created_at timestamptz not null default now());
create index if not exists release_plays_release on public.release_plays (release_id, created_at desc);
create index if not exists release_plays_user on public.release_plays (user_id, created_at desc);
create table if not exists public.release_shares (id bigserial primary key, release_id uuid not null references public.releases(id) on delete cascade, user_id uuid references auth.users(id) on delete cascade, channel text check (channel is null or char_length(channel) <= 30), created_at timestamptz not null default now());
create index if not exists release_shares_release on public.release_shares (release_id, created_at desc);
create index if not exists release_likes_user on public.release_likes (user_id, created_at desc);
alter table public.release_likes enable row level security;
alter table public.release_saves enable row level security;
alter table public.release_link_grants enable row level security;
alter table public.release_comments enable row level security;
alter table public.release_plays enable row level security;
alter table public.release_shares enable row level security;

-- reports can now point at a release or a comment
alter table public.reports add column if not exists release_id uuid references public.releases(id) on delete set null;
alter table public.reports add column if not exists comment_id uuid references public.release_comments(id) on delete set null;
alter table public.reports drop constraint if exists reports_check;
alter table public.reports drop constraint if exists reports_target_chk;
alter table public.reports add constraint reports_target_chk check (target_user is not null or project_id is not null or message_id is not null or release_id is not null or comment_id is not null);

-- notifications: release activity
alter table public.notifications add column if not exists release_id uuid references public.releases(id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in ('invite', 'invite_accepted', 'invite_declined', 'follow',
  'project_update', 'role_changed', 'removed', 'left', 'joined', 'follow_request', 'follow_accepted', 'badge', 'verification',
  'release_like', 'release_comment', 'comment_reply'));

-- =====================================================================================================
-- 3. visibility (the one rule every read goes through)
-- =====================================================================================================
create or replace function public.can_view_release(p_release uuid, p_viewer uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select case
      when p_viewer is not null and r.user_id = p_viewer then true
      when r.status <> 'published' then false
      when r.release_date is not null and r.release_date > current_date then false
      when p_viewer is not null and public.is_blocked_between(r.user_id, p_viewer) then false
      when r.visibility = 'public' then public.profile_visible_to(r.user_id, p_viewer)
      when r.visibility = 'followers' then p_viewer is not null and exists (select 1 from follows f where f.follower = p_viewer and f.followee = r.user_id)
      when r.visibility = 'unlisted' then p_viewer is not null and exists (select 1 from release_link_grants g where g.release_id = r.id and g.user_id = p_viewer)
      else false end
    from releases r where r.id = p_release), false);
$$;

-- may this release appear in Home / Discover feeds? (unlisted, private and drafts never do)
create or replace function public.release_in_feeds(p_release uuid, p_viewer uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from releases r where r.id = p_release and r.status = 'published' and r.visibility in ('public', 'followers'))
     and public.can_view_release(p_release, p_viewer);
$$;

drop policy if exists "releases: read visible" on public.releases;
create policy "releases: read visible" on public.releases for select using (public.can_view_release(id, auth.uid()));
drop policy if exists "releases: owner deletes" on public.releases;
create policy "releases: owner deletes" on public.releases for delete using (user_id = auth.uid());
-- no insert / update policies: releases are written only by publish_release() and the owner functions below
drop policy if exists "release_tracks: read visible" on public.release_tracks;
create policy "release_tracks: read visible" on public.release_tracks for select using (public.can_view_release(release_id, auth.uid()));
drop policy if exists "studio_renders: own read" on public.studio_renders;
create policy "studio_renders: own read" on public.studio_renders for select using (user_id = auth.uid());
drop policy if exists "release_likes: own" on public.release_likes;
create policy "release_likes: own" on public.release_likes for select using (user_id = auth.uid());
drop policy if exists "release_saves: own" on public.release_saves;
create policy "release_saves: own" on public.release_saves for select using (user_id = auth.uid());
drop policy if exists "release_link_grants: own" on public.release_link_grants;
create policy "release_link_grants: own" on public.release_link_grants for select using (user_id = auth.uid());
drop policy if exists "release_comments: read visible" on public.release_comments;
create policy "release_comments: read visible" on public.release_comments for select using (
  public.can_view_release(release_id, auth.uid()) and (auth.uid() is null or not public.is_blocked_between(user_id, auth.uid())));
drop policy if exists "release_comments: delete own or on own release" on public.release_comments;
create policy "release_comments: delete own or on own release" on public.release_comments for delete using (
  user_id = auth.uid() or exists (select 1 from releases r where r.id = release_id and r.user_id = auth.uid()));
-- plays / shares: written and counted only by the functions below
revoke insert, update, delete on public.releases, public.release_tracks, public.studio_renders, public.release_likes, public.release_saves,
  public.release_link_grants, public.release_comments, public.release_plays, public.release_shares from anon;
revoke insert, update on public.releases, public.release_tracks, public.studio_renders, public.release_likes, public.release_saves,
  public.release_link_grants, public.release_comments, public.release_plays, public.release_shares from authenticated;
revoke delete on public.release_tracks, public.studio_renders, public.release_likes, public.release_saves, public.release_link_grants,
  public.release_plays, public.release_shares from authenticated;
revoke select on public.release_plays, public.release_shares from anon, authenticated;

-- =====================================================================================================
-- 4. rendering (Studio render pipeline -> secure storage)
-- =====================================================================================================
create or replace function public.begin_render(p_project text, p_format text default 'mp3') returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); pr projects; rid uuid := gen_random_uuid(); path text; n int; secs real;
begin
  if me is null then raise exception 'Sign in to publish music' using errcode = '28000'; end if;
  if p_format is null or p_format not in ('mp3', 'wav') then raise exception 'Renders are MP3 or WAV' using errcode = '22023'; end if;
  select * into pr from projects where id = p_project;
  if pr.id is null then raise exception 'Save this project to your LumaLab cloud first' using errcode = '22023'; end if;
  if not public.can_publish_project(p_project, me) then raise exception 'You don''t have permission to publish this project' using errcode = '42501'; end if;
  secs := public.project_content_seconds(p_project);
  if secs < 1 then raise exception 'This project has nothing recorded yet' using errcode = '22023'; end if;
  select count(*) into n from studio_renders where user_id = me and status = 'uploading' and created_at > now() - interval '1 day';
  if n >= 20 then raise exception 'Too many unfinished renders — try again later' using errcode = '54000'; end if;
  path := me::text || '/' || rid::text || '.' || p_format;
  insert into studio_renders (id, user_id, project_id, origin_project_id, project_rev, project_name, format, storage_path)
  values (rid, me, p_project, p_project, pr.updated_at, pr.name, p_format, path);
  return json_build_object('id', rid, 'bucket', 'studio-renders', 'path', path, 'expected_seconds', secs, 'project_rev', pr.updated_at);
end $$;

create or replace function public.fail_render(p_render uuid, p_error text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  update studio_renders set status = 'failed', error = left(coalesce(p_error, 'Render failed'), 300), completed_at = now()
   where id = p_render and user_id = auth.uid() and status = 'uploading';
end $$;

create or replace function public.complete_render(p_render uuid, p_duration real, p_sample_rate int, p_peak_dbfs real, p_lufs real, p_bytes bigint, p_sha256 text)
returns json language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); r studio_renders; obj_size bigint; found_obj boolean; expected real; cur_rev timestamptz; err text;
begin
  select * into r from studio_renders where id = p_render for update;
  if r.id is null or r.user_id is distinct from me then raise exception 'Unknown render' using errcode = '42501'; end if;
  if r.status <> 'uploading' then return json_build_object('id', r.id, 'status', r.status, 'error', r.error); end if;
  select true, nullif(o.metadata->>'size', '')::bigint into found_obj, obj_size from storage.objects o where o.bucket_id = 'studio-renders' and o.name = r.storage_path;
  if not coalesce(found_obj, false) then raise exception 'The rendered audio has not been uploaded yet' using errcode = '22023'; end if;
  expected := public.project_content_seconds(r.project_id);
  select updated_at into cur_rev from projects where id = r.project_id;
  err := case
    when p_sample_rate is null or p_sample_rate not in (44100, 48000) then 'Renders are 44.1 or 48 kHz'
    when p_duration is null or p_duration < 1 then 'The render is shorter than one second'
    when p_duration > 3600 then 'Songs can be up to 60 minutes long'
    when r.project_id is null then 'The project was deleted while it rendered'
    when cur_rev is distinct from r.project_rev then 'The project changed while it rendered — render it again'
    when p_duration + 0.5 < expected then 'The render stopped before the end of the project'
    when p_duration > expected + 60 then 'The render is longer than the project'
    when p_peak_dbfs is null or p_peak_dbfs < -80 then 'The render is silent'
    when p_peak_dbfs > 0.1 then 'The render clips above 0 dBFS'
    when p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then 'Missing checksum'
    when p_bytes is null or p_bytes < 1024 then 'The rendered file is empty'
    when obj_size is not null and obj_size <> p_bytes then 'The uploaded file is incomplete — upload it again'
    else null end;
  if err is not null then
    update studio_renders set status = 'failed', error = err, completed_at = now() where id = r.id;
    return json_build_object('id', r.id, 'status', 'failed', 'error', err);
  end if;
  update studio_renders set status = 'ready', duration_s = p_duration, sample_rate = p_sample_rate, peak_dbfs = p_peak_dbfs, lufs = p_lufs,
         bytes = p_bytes, sha256 = p_sha256, error = null, completed_at = now() where id = r.id;
  return json_build_object('id', r.id, 'status', 'ready', 'duration_s', p_duration);
end $$;

-- storage: the private bucket for rendered audio
create or replace function public.render_upload_allowed(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from studio_renders where storage_path = p_name and user_id = auth.uid() and status = 'uploading');
$$;
create or replace function public.can_listen_render(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from studio_renders r where r.storage_path = p_name and r.user_id = auth.uid())
      or exists (select 1 from release_tracks t join studio_renders r on r.id = t.render_id
                  where r.storage_path = p_name and r.status = 'ready' and public.can_view_release(t.release_id, auth.uid()));
$$;
create or replace function public.render_deletable(p_name text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from studio_renders r where r.storage_path = p_name and r.user_id = auth.uid()
                   and not exists (select 1 from release_tracks t where t.render_id = r.id));
$$;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('studio-renders', 'studio-renders', false, 62914560, array['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/wave'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "studio-renders: upload reserved" on storage.objects;
create policy "studio-renders: upload reserved" on storage.objects for insert with check (bucket_id = 'studio-renders' and public.render_upload_allowed(name));
drop policy if exists "studio-renders: retry reserved" on storage.objects;
create policy "studio-renders: retry reserved" on storage.objects for update using (bucket_id = 'studio-renders' and public.render_upload_allowed(name)) with check (bucket_id = 'studio-renders' and public.render_upload_allowed(name));
drop policy if exists "studio-renders: listen" on storage.objects;
create policy "studio-renders: listen" on storage.objects for select using (bucket_id = 'studio-renders' and public.can_listen_render(name));
drop policy if exists "studio-renders: delete unused" on storage.objects;
create policy "studio-renders: delete unused" on storage.objects for delete using (bucket_id = 'studio-renders' and public.render_deletable(name));

-- no more audio-file uploads as songs (1.6.8 profile upload): the public "tracks" bucket takes no new files
drop policy if exists "tracks: write own" on storage.objects;
drop policy if exists "tracks: update own" on storage.objects;
create or replace function public.profile_projects_rules() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then new.user_id := old.user_id; new.created_at := old.created_at; end if;
  new.updated_at := now();
  -- 1.6.9: songs are published from LumaLab Studio projects only (Create -> Publish music)
  if (tg_op = 'INSERT' and new.kind = 'track') or (tg_op = 'UPDATE' and new.kind = 'track' and old.kind <> 'track') then
    raise exception 'Songs are published from your LumaLab Studio projects (Create → Publish music). Uploading audio files is not supported.' using errcode = '42501'; end if;
  if new.audio_url is not null and (tg_op = 'INSERT' or new.audio_url is distinct from old.audio_url) then
    raise exception 'Audio can only be published from a LumaLab Studio render' using errcode = '42501'; end if;
  if tg_op = 'INSERT' and (select count(*) from profile_projects where user_id = new.user_id) >= 200 then
    raise exception 'A profile can hold up to 200 items' using errcode = '22023'; end if;
  if new.project_id is not null and not public.can_read_project(new.project_id) then raise exception 'Unknown project' using errcode = '22023'; end if;
  return new;
end $$;

-- =====================================================================================================
-- 5. publishing
-- =====================================================================================================
create or replace function public.publish_release(p jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); k text := p->>'kind'; st text := coalesce(p->>'status', 'published'); n int; t jsonb; r studio_renders;
        rid uuid; ex releases; i int := 0; vis text := coalesce(p->>'visibility', 'public'); ttl text; ct text := coalesce(p->>'content_type', 'song');
begin
  if me is null then raise exception 'Sign in to publish music' using errcode = '28000'; end if;
  if k is null or k not in ('single', 'ep', 'album') then raise exception 'Choose Single, EP or Album' using errcode = '22023'; end if;
  if st not in ('draft', 'published') then raise exception 'Unknown status' using errcode = '22023'; end if;
  if vis not in ('public', 'followers', 'private', 'unlisted') then raise exception 'Unknown visibility' using errcode = '22023'; end if;
  if ct not in ('song', 'beat', 'vocals', 'instrumental') then ct := 'song'; end if;
  n := case when jsonb_typeof(p->'tracks') = 'array' then jsonb_array_length(p->'tracks') else 0 end;
  if n > 40 then raise exception 'A release can hold up to 40 tracks' using errcode = '22023'; end if;
  if st = 'published' and ((k = 'single' and n <> 1) or (k = 'ep' and (n < 2 or n > 8)) or (k = 'album' and n < 2)) then
    raise exception 'A single has 1 track, an EP 2–8 and an album 2–40' using errcode = '22023'; end if;
  if k = 'single' and n > 1 then raise exception 'A single has one track' using errcode = '22023'; end if;
  if st = 'published' and coalesce(btrim(p->>'artist_name'), '') = '' then raise exception 'Add the artist name' using errcode = '22023'; end if;
  if (select count(distinct x->>'render_id') from jsonb_array_elements(coalesce(p->'tracks', '[]'::jsonb)) x) <> n then
    raise exception 'The same render is in the tracklist twice' using errcode = '22023'; end if;
  if p->>'id' is not null then
    select * into ex from releases where id = (p->>'id')::uuid for update;
    if ex.id is null or ex.user_id <> me then raise exception 'Unknown release' using errcode = '42501'; end if;
    rid := ex.id;
  end if;
  -- every track must be a finished Studio render made by this user from a project they may (still) publish
  for t in select * from jsonb_array_elements(coalesce(p->'tracks', '[]'::jsonb)) loop
    i := i + 1;
    if coalesce(t->>'render_id', '') !~ '^[0-9a-fA-F-]{36}$' then raise exception 'Track % is not a LumaLab Studio render', i using errcode = '22023'; end if;
    select * into r from studio_renders where id = (t->>'render_id')::uuid;
    if r.id is null or r.user_id <> me then raise exception 'Track % is not one of your LumaLab Studio renders', i using errcode = '42501'; end if;
    if r.status <> 'ready' then raise exception 'Track %: its Studio render is not finished', i using errcode = '22023'; end if;
    if r.project_id is null or not public.can_publish_project(r.project_id, me) then raise exception 'Track %: you don''t have permission to publish that project', i using errcode = '42501'; end if;
  end loop;
  if rid is null then
    insert into releases (user_id, kind, title, artist_name, featured_artists, caption, description, genre, mood, language, content_type, credits, artwork_url, visibility, status, release_date, published_at)
    values (me, k, btrim(coalesce(p->>'title', '')), nullif(btrim(coalesce(p->>'artist_name', '')), ''),
            coalesce((select array_agg(left(btrim(x), 80)) from jsonb_array_elements_text(case when jsonb_typeof(p->'featured_artists') = 'array' then p->'featured_artists' else '[]'::jsonb end) x where btrim(x) <> ''), '{}'),
            nullif(btrim(coalesce(p->>'caption', '')), ''), nullif(btrim(coalesce(p->>'description', '')), ''), nullif(p->>'genre', ''), nullif(p->>'mood', ''), nullif(p->>'language', ''), ct,
            case when jsonb_typeof(p->'credits') = 'object' then p->'credits' else '{}'::jsonb end, nullif(p->>'artwork_url', ''), vis, st, nullif(p->>'release_date', '')::date,
            case when st = 'published' then now() end)
    returning id into rid;
  else
    update releases set kind = k, title = btrim(coalesce(p->>'title', '')), artist_name = nullif(btrim(coalesce(p->>'artist_name', '')), ''),
           featured_artists = coalesce((select array_agg(left(btrim(x), 80)) from jsonb_array_elements_text(case when jsonb_typeof(p->'featured_artists') = 'array' then p->'featured_artists' else '[]'::jsonb end) x where btrim(x) <> ''), '{}'),
           caption = nullif(btrim(coalesce(p->>'caption', '')), ''), description = nullif(btrim(coalesce(p->>'description', '')), ''), genre = nullif(p->>'genre', ''),
           mood = nullif(p->>'mood', ''), language = nullif(p->>'language', ''), content_type = ct,
           credits = case when jsonb_typeof(p->'credits') = 'object' then p->'credits' else '{}'::jsonb end, artwork_url = nullif(p->>'artwork_url', ''),
           visibility = vis, status = st, release_date = nullif(p->>'release_date', '')::date,
           published_at = case when st = 'published' then coalesce(ex.published_at, now()) else null end, updated_at = now()
     where id = rid;
    delete from release_tracks where release_id = rid;
  end if;
  i := 0;
  for t in select * from jsonb_array_elements(coalesce(p->'tracks', '[]'::jsonb)) loop
    i := i + 1;
    select * into r from studio_renders where id = (t->>'render_id')::uuid;
    ttl := left(coalesce(nullif(btrim(coalesce(t->>'title', '')), ''), r.project_name, 'Track ' || i), 120);
    insert into release_tracks (release_id, position, title, render_id, origin_project_id, published_by, credits, duration_s)
    values (rid, i, ttl, r.id, r.origin_project_id, me, case when jsonb_typeof(t->'credits') = 'object' then t->'credits' else '{}'::jsonb end, r.duration_s);
  end loop;
  return rid;
end $$;

create or replace function public.set_release_visibility(p_release uuid, p_visibility text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_visibility not in ('public', 'followers', 'private', 'unlisted') then raise exception 'Unknown visibility' using errcode = '22023'; end if;
  update releases set visibility = p_visibility, updated_at = now() where id = p_release and user_id = auth.uid();
  if not found then raise exception 'Unknown release' using errcode = '42501'; end if;
end $$;

create or replace function public.unpublish_release(p_release uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update releases set status = 'draft', published_at = null, updated_at = now() where id = p_release and user_id = auth.uid();
  if not found then raise exception 'Unknown release' using errcode = '42501'; end if;
end $$;

-- =====================================================================================================
-- 6. reading releases (cards, release page, feeds, library)
-- =====================================================================================================
create or replace function public.release_rows(p_ids uuid[])
returns table (id uuid, kind text, title text, artist_name text, featured_artists text[], caption text, description text, genre text, mood text, language text,
               content_type text, credits jsonb, artwork_url text, visibility text, status text, release_date date, published_at timestamptz, created_at timestamptz,
               track_count int, duration_s real, first_track_id uuid, user_id uuid, username text, display_name text, avatar_url text, verified boolean,
               likes bigint, comments bigint, saves bigint, shares bigint, plays bigint, i_like boolean, i_saved boolean, i_follow boolean, is_owner boolean)
language sql stable security definer set search_path = public as $$
  select r.id, r.kind, r.title, coalesce(r.artist_name, pf.display_name, pf.username), r.featured_artists, r.caption, r.description, r.genre, r.mood, r.language,
         r.content_type, r.credits, r.artwork_url, r.visibility, r.status, r.release_date, r.published_at, r.created_at,
         (select count(*)::int from release_tracks t where t.release_id = r.id),
         (select coalesce(sum(t.duration_s), 0)::real from release_tracks t where t.release_id = r.id),
         (select t.id from release_tracks t where t.release_id = r.id order by t.position limit 1),
         r.user_id, pf.username, pf.display_name, pf.avatar_url, coalesce(pf.verified, false),
         (select count(*) from release_likes l where l.release_id = r.id),
         (select count(*) from release_comments c where c.release_id = r.id),
         (select count(*) from release_saves s where s.release_id = r.id),
         (select count(*) from release_shares s where s.release_id = r.id),
         (select count(*) from release_plays pl where pl.release_id = r.id),
         exists (select 1 from release_likes l where l.release_id = r.id and l.user_id = auth.uid()),
         exists (select 1 from release_saves s where s.release_id = r.id and s.user_id = auth.uid()),
         exists (select 1 from follows f where f.follower = auth.uid() and f.followee = r.user_id),
         r.user_id = auth.uid()
    from unnest(p_ids) with ordinality u(rid, ord)
    join releases r on r.id = u.rid
    left join profiles pf on pf.id = r.user_id
   where public.can_view_release(r.id, auth.uid())
   order by u.ord;
$$;

-- Home sections + chronological "Latest" feed: the ids of one page, best first. Chronological sections page with
-- (p_before, p_before_id) = the last row shown (keyset: no duplicates or gaps when new releases arrive while scrolling);
-- ranked ones (for_you, trending, popular_beats) with p_offset.
create or replace function public.feed_release_ids(p_section text default 'latest', p_filter text default 'all', p_limit int default 12,
                                                   p_before timestamptz default null, p_before_id uuid default null, p_offset int default 0)
returns uuid[] language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  mygenres as (
    select distinct lower(g) as g from (
      select unnest(pf.genres) as g from profiles pf, me where pf.id = me.id
      union all select r.genre from release_likes l join releases r on r.id = l.release_id, me where l.user_id = me.id and r.genre is not null
      union all select r.genre from release_plays pl join releases r on r.id = pl.release_id, me where pl.user_id = me.id and pl.created_at > now() - interval '60 days' and r.genre is not null
    ) x where g is not null),
  base as (
    select r.*, extract(epoch from (now() - coalesce(r.published_at, r.created_at))) / 3600.0 as age_h
      from releases r, me
     where r.status = 'published' and r.visibility in ('public', 'followers')
       and public.can_view_release(r.id, me.id)
       and (coalesce(p_filter, 'all') in ('all', 'artists', 'producers')
            or (p_filter = 'singles' and r.kind = 'single') or (p_filter = 'albums' and r.kind = 'album') or (p_filter = 'eps' and r.kind = 'ep')
            or (p_filter = 'beats' and r.content_type = 'beat') or (p_filter = 'vocals' and r.content_type = 'vocals')
            or (p_filter = 'instrumentals' and r.content_type in ('instrumental', 'beat')))
       and (p_section <> 'latest_albums' or r.kind in ('album', 'ep'))
       and (p_section <> 'popular_beats' or r.content_type = 'beat')
       and (p_section <> 'new_releases' or coalesce(r.release_date::timestamptz, r.published_at) > now() - interval '30 days')
       and (p_section <> 'community' or (r.caption is not null and btrim(r.caption) <> ''))
       and (p_section <> 'for_you' or me.id is null or r.user_id <> me.id)),
  scored as (
    select b.id, b.published_at,
      case p_section
        when 'trending' then ((select count(*) from release_plays x where x.release_id = b.id and x.created_at > now() - interval '7 days')
                             + 3 * (select count(*) from release_likes x where x.release_id = b.id and x.created_at > now() - interval '7 days')
                             + 4 * (select count(*) from release_comments x where x.release_id = b.id and x.created_at > now() - interval '7 days')
                             + 5 * (select count(*) from release_shares x where x.release_id = b.id and x.created_at > now() - interval '7 days') + 1)
                             / power(b.age_h + 2, 0.8)
        when 'popular_beats' then (select count(*) from release_plays x where x.release_id = b.id) + 3 * (select count(*) from release_likes x where x.release_id = b.id) + 1.0 / (b.age_h + 1)
        when 'for_you' then (
            40 * (exists (select 1 from follows f, me where f.follower = me.id and f.followee = b.user_id))::int
          + 20 * (b.genre is not null and lower(b.genre) in (select g from mygenres))::int
          + 15 * (exists (select 1 from release_likes l join releases o on o.id = l.release_id, me where l.user_id = me.id and o.user_id = b.user_id and o.id <> b.id))::int
          + 10 * (exists (select 1 from release_plays pl join releases o on o.id = pl.release_id, me where pl.user_id = me.id and o.user_id = b.user_id and pl.created_at > now() - interval '30 days'))::int
          + 6 * (not exists (select 1 from releases o where o.user_id = b.user_id and o.status = 'published' and o.published_at < now() - interval '30 days'))::int
          + 3 * ln(1 + (select count(*) from release_likes x where x.release_id = b.id) + (select count(*) from release_plays x where x.release_id = b.id) / 5.0)
          + 1) / power(b.age_h / 24.0 + 1, 0.5)
        else 0 end as score
      from base b
     where p_section in ('for_you', 'trending', 'popular_beats')
        or p_before is null or (b.published_at, b.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
  select coalesce(array_agg(id), '{}') from (
    select id from scored
     order by case when p_section in ('for_you', 'trending', 'popular_beats') then score end desc nulls last, published_at desc, id desc
     limit least(greatest(coalesce(p_limit, 12), 1), 50)
     offset case when p_section in ('for_you', 'trending', 'popular_beats') then greatest(coalesce(p_offset, 0), 0) else 0 end) page;
$$;

create or replace function public.feed_page(p_section text default 'latest', p_filter text default 'all', p_limit int default 12,
                                            p_before timestamptz default null, p_before_id uuid default null, p_offset int default 0)
returns setof json language sql stable security definer set search_path = public as $$
  select row_to_json(x) from public.release_rows(public.feed_release_ids(p_section, p_filter, p_limit, p_before, p_before_id, p_offset)) x;
$$;

-- artists for New Artists / Featured Artists / Recommended Producers and the Artists / Producers filters
create or replace function public.feed_artists(p_section text default 'artists', p_limit int default 12, p_offset int default 0)
returns table (id uuid, username text, display_name text, artist_name text, avatar_url text, cover_url text, accent_color text, musician_roles text[],
               verified boolean, followers bigint, releases bigint, i_follow boolean, latest_release uuid, latest_title text, latest_artwork text, first_release timestamptz)
language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as id),
  vis as (select r.user_id, r.id, r.title, r.artwork_url, r.published_at, r.content_type from releases r, me
           where r.status = 'published' and r.visibility in ('public', 'followers') and public.can_view_release(r.id, me.id)),
  a as (
    select p.id, p.username, p.display_name, p.artist_name, p.avatar_url, p.cover_url, p.accent_color, p.musician_roles, coalesce(p.verified, false) as verified,
           (select count(*) from follows f where f.followee = p.id) as followers,
           (select count(*) from vis v where v.user_id = p.id) as releases,
           exists (select 1 from follows f, me where f.follower = me.id and f.followee = p.id) as i_follow,
           (select v.id from vis v where v.user_id = p.id order by v.published_at desc limit 1) as latest_release,
           (select v.title from vis v where v.user_id = p.id order by v.published_at desc limit 1) as latest_title,
           (select v.artwork_url from vis v where v.user_id = p.id order by v.published_at desc limit 1) as latest_artwork,
           (select min(r.published_at) from releases r where r.user_id = p.id and r.status = 'published') as first_release,
           exists (select 1 from user_badges b where b.user_id = p.id and b.badge = 'featured_artist' and b.status = 'active') as featured,
           (p.musician_roles && array['music_producer', 'beatmaker', 'vocal_producer', 'mixing_engineer', 'mastering_engineer']
             or exists (select 1 from vis v where v.user_id = p.id and v.content_type = 'beat')) as producer
      from profiles p, me
     where p.username is not null and p.visibility <> 'private' and public.profile_visible_to(p.id, me.id)
       and (me.id is null or not public.is_blocked_between(p.id, me.id)))
  select a.id, a.username, a.display_name, a.artist_name, a.avatar_url, a.cover_url, a.accent_color, a.musician_roles, a.verified, a.followers, a.releases, a.i_follow,
         a.latest_release, a.latest_title, a.latest_artwork, a.first_release
    from a, me
   where case p_section
           when 'new_artists' then a.releases > 0 and a.first_release > now() - interval '45 days'
           when 'featured_artists' then a.releases > 0 and (a.featured or a.verified)
           when 'recommended_producers' then a.releases > 0 and a.producer and (me.id is null or (a.id <> me.id and not a.i_follow))
           when 'producers' then a.releases > 0 and a.producer
           else a.releases > 0 end
   order by case p_section when 'new_artists' then extract(epoch from a.first_release) else 0 end desc,
            case when p_section = 'featured_artists' then a.featured::int else 0 end desc,
            a.verified desc, a.followers desc, a.releases desc, lower(a.username)
   limit least(greatest(coalesce(p_limit, 12), 1), 50) offset greatest(coalesce(p_offset, 0), 0);
$$;

-- one release with its tracks (for the release page / album tracklist / player). p_token opens an unlisted release
-- (signed-in listeners get a lasting grant so they can play it); returns null when the caller may not see it.
create or replace function public.get_release(p_id uuid default null, p_token text default null) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); rid uuid := p_id; via_token boolean := false; r releases; can boolean;
begin
  if p_token is not null then
    select * into r from releases where share_token = p_token and status = 'published' and visibility <> 'private';
    if r.id is null then return null; end if;
    rid := r.id; via_token := true;
    if me is not null and r.visibility = 'unlisted' and not public.is_blocked_between(r.user_id, me) then
      insert into release_link_grants (release_id, user_id) values (r.id, me) on conflict do nothing; end if;
  end if;
  select * into r from releases where id = rid;
  if r.id is null then return null; end if;
  can := public.can_view_release(r.id, me);
  if not can and not (via_token and r.status = 'published' and (r.release_date is null or r.release_date <= current_date)
                      and (me is null or not public.is_blocked_between(r.user_id, me))) then return null; end if;
  return json_build_object(
    'release', case when can then (select row_to_json(x) from public.release_rows(array[r.id]) x)
                    else (select json_build_object('id', r.id, 'kind', r.kind, 'title', r.title, 'artist_name', coalesce(r.artist_name, pf.display_name, pf.username),
                            'caption', r.caption, 'description', r.description, 'genre', r.genre, 'artwork_url', r.artwork_url, 'visibility', r.visibility,
                            'release_date', r.release_date, 'published_at', r.published_at, 'user_id', r.user_id, 'username', pf.username,
                            'display_name', pf.display_name, 'avatar_url', pf.avatar_url, 'verified', coalesce(pf.verified, false),
                            'track_count', (select count(*) from release_tracks t where t.release_id = r.id))
                            from profiles pf where pf.id = r.user_id) end,
    'preview_only', not can,
    'share_token', case when r.user_id = me or via_token or r.visibility in ('public', 'followers') then r.share_token end,
    'tracks', case when can then coalesce((select json_agg(json_build_object('id', t.id, 'position', t.position, 'title', t.title, 'duration_s', t.duration_s,
                     'credits', t.credits, 'path', s.storage_path, 'format', s.format, 'render_id', case when r.user_id = me then t.render_id end,
                     'origin_project_id', case when r.user_id = me then t.origin_project_id end) order by t.position)
                     from release_tracks t join studio_renders s on s.id = t.render_id where t.release_id = r.id), '[]'::json)
                   else coalesce((select json_agg(json_build_object('id', t.id, 'position', t.position, 'title', t.title, 'duration_s', t.duration_s) order by t.position)
                     from release_tracks t where t.release_id = r.id), '[]'::json) end);
end $$;

-- the Library: my singles / albums / EPs / drafts, collaborations and liked music
create or replace function public.library_page(p_section text, p_limit int default 30, p_offset int default 0)
returns setof json language sql stable security definer set search_path = public as $$
  select row_to_json(x) from public.release_rows(coalesce((select array_agg(id) from (
    select r.id from releases r
     where auth.uid() is not null and case p_section
       when 'singles' then r.user_id = auth.uid() and r.status = 'published' and r.kind = 'single'
       when 'albums' then r.user_id = auth.uid() and r.status = 'published' and r.kind = 'album'
       when 'eps' then r.user_id = auth.uid() and r.status = 'published' and r.kind = 'ep'
       when 'drafts' then r.user_id = auth.uid() and (r.status = 'draft' or r.release_date > current_date)
       when 'liked' then exists (select 1 from release_likes l where l.release_id = r.id and l.user_id = auth.uid()) and public.can_view_release(r.id, auth.uid())
       when 'saved' then exists (select 1 from release_saves s where s.release_id = r.id and s.user_id = auth.uid()) and public.can_view_release(r.id, auth.uid())
       when 'shared' then public.can_view_release(r.id, auth.uid()) and (
             (r.user_id <> auth.uid() and exists (select 1 from release_tracks t join project_collaborators c on c.project_id = t.origin_project_id where t.release_id = r.id and c.user_id = auth.uid()))
          or (r.user_id <> auth.uid() and exists (select 1 from release_tracks t join projects pr on pr.id = t.origin_project_id where t.release_id = r.id and pr.owner = auth.uid()))
          or (r.user_id = auth.uid() and exists (select 1 from release_tracks t join projects pr on pr.id = t.origin_project_id where t.release_id = r.id and pr.owner <> auth.uid())))
       else false end
     order by coalesce(r.published_at, r.updated_at) desc, r.id
     limit least(greatest(coalesce(p_limit, 30), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) q), '{}')) x;
$$;

-- an artist's releases (profile Music tab)
create or replace function public.artist_releases(p_user uuid, p_limit int default 50, p_offset int default 0)
returns setof json language sql stable security definer set search_path = public as $$
  select row_to_json(x) from public.release_rows(coalesce((select array_agg(id) from (
    select r.id from releases r where r.user_id = p_user and public.can_view_release(r.id, auth.uid())
       and (r.user_id = auth.uid() or (r.status = 'published' and r.visibility <> 'unlisted'))
     order by coalesce(r.published_at, r.updated_at) desc, r.id
     limit least(greatest(coalesce(p_limit, 50), 1), 100) offset greatest(coalesce(p_offset, 0), 0)) q), '{}')) x;
$$;

-- =====================================================================================================
-- 7. interactions
-- =====================================================================================================
create or replace function public.toggle_release_like(p_release uuid) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); owner uuid; liked boolean;
begin
  if me is null then raise exception 'Sign in to like music' using errcode = '28000'; end if;
  if not public.can_view_release(p_release, me) then raise exception 'Unknown release' using errcode = '42501'; end if;
  if exists (select 1 from release_likes where release_id = p_release and user_id = me) then
    delete from release_likes where release_id = p_release and user_id = me; liked := false;
  else
    insert into release_likes (release_id, user_id) values (p_release, me); liked := true;
    select user_id into owner from releases where id = p_release;
    if owner <> me and not exists (select 1 from notifications where user_id = owner and actor = me and type = 'release_like' and release_id = p_release) then
      insert into notifications (user_id, actor, type, release_id, body) values (owner, me, 'release_like', p_release, (select left(title, 300) from releases where id = p_release)); end if;
  end if;
  return json_build_object('liked', liked, 'likes', (select count(*) from release_likes where release_id = p_release));
end $$;

create or replace function public.toggle_release_save(p_release uuid) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); saved boolean;
begin
  if me is null then raise exception 'Sign in to save music' using errcode = '28000'; end if;
  if not public.can_view_release(p_release, me) then raise exception 'Unknown release' using errcode = '42501'; end if;
  if exists (select 1 from release_saves where release_id = p_release and user_id = me) then delete from release_saves where release_id = p_release and user_id = me; saved := false;
  else insert into release_saves (release_id, user_id) values (p_release, me); saved := true; end if;
  return json_build_object('saved', saved, 'saves', (select count(*) from release_saves where release_id = p_release));
end $$;

create or replace function public.add_release_comment(p_release uuid, p_body text, p_parent uuid default null) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); owner uuid; pa release_comments; cid uuid; b text := btrim(coalesce(p_body, ''));
begin
  if me is null then raise exception 'Sign in to comment' using errcode = '28000'; end if;
  if not public.can_view_release(p_release, me) then raise exception 'Unknown release' using errcode = '42501'; end if;
  if char_length(b) < 1 or char_length(b) > 1000 then raise exception 'Comments are 1–1000 characters' using errcode = '22023'; end if;
  select user_id into owner from releases where id = p_release;
  if public.is_blocked_between(owner, me) then raise exception 'You can''t comment on this release' using errcode = '42501'; end if;
  if (select count(*) from release_comments where user_id = me and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'You are commenting too fast — wait a moment' using errcode = '54000'; end if;
  if p_parent is not null then
    select * into pa from release_comments where id = p_parent;
    if pa.id is null or pa.release_id <> p_release then raise exception 'Unknown comment' using errcode = '22023'; end if;
    if pa.parent_id is not null then p_parent := pa.parent_id; end if; -- replies stay one level deep
  end if;
  insert into release_comments (release_id, user_id, parent_id, body) values (p_release, me, p_parent, b) returning id into cid;
  if owner <> me then insert into notifications (user_id, actor, type, release_id, body) values (owner, me, 'release_comment', p_release, left(b, 300)); end if;
  if pa.id is not null and pa.user_id <> me and pa.user_id <> owner then insert into notifications (user_id, actor, type, release_id, body) values (pa.user_id, me, 'comment_reply', p_release, left(b, 300)); end if;
  return json_build_object('id', cid, 'comments', (select count(*) from release_comments where release_id = p_release));
end $$;

create or replace function public.list_release_comments(p_release uuid, p_limit int default 50, p_offset int default 0)
returns table (id uuid, parent_id uuid, user_id uuid, username text, display_name text, avatar_url text, verified boolean, body text, created_at timestamptz, can_delete boolean)
language sql stable security definer set search_path = public as $$
  select c.id, c.parent_id, c.user_id, p.username, p.display_name, p.avatar_url, coalesce(p.verified, false), c.body, c.created_at,
         (c.user_id = auth.uid() or r.user_id = auth.uid())
    from release_comments c join releases r on r.id = c.release_id left join profiles p on p.id = c.user_id
   where c.release_id = p_release and public.can_view_release(p_release, auth.uid())
     and (auth.uid() is null or not public.is_blocked_between(c.user_id, auth.uid()))
   order by coalesce((select pc.created_at from release_comments pc where pc.id = c.parent_id), c.created_at), c.parent_id nulls first, c.created_at
   limit least(greatest(coalesce(p_limit, 50), 1), 200) offset greatest(coalesce(p_offset, 0), 0);
$$;

create or replace function public.delete_release_comment(p_comment uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  delete from release_comments c where c.id = p_comment and (c.user_id = auth.uid() or exists (select 1 from releases r where r.id = c.release_id and r.user_id = auth.uid()));
  if not found then raise exception 'Unknown comment' using errcode = '42501'; end if;
end $$;

-- listening history (signed-in listeners; one play per release per 30 s) and share counts
create or replace function public.record_release_play(p_release uuid) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null or not public.can_view_release(p_release, me) then return; end if;
  if exists (select 1 from release_plays where release_id = p_release and user_id = me and created_at > now() - interval '30 seconds') then return; end if;
  insert into release_plays (release_id, user_id) values (p_release, me);
end $$;

create or replace function public.record_release_share(p_release uuid, p_channel text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not public.can_view_release(p_release, me) then raise exception 'Unknown release' using errcode = '42501'; end if;
  if me is null or not exists (select 1 from release_shares where release_id = p_release and user_id = me and created_at > now() - interval '1 minute') then
    insert into release_shares (release_id, user_id, channel) values (p_release, me, left(p_channel, 30)); end if;
  return (select count(*) from release_shares where release_id = p_release);
end $$;

-- my Studio renders (publish wizard: reuse a finished render of an unchanged project)
drop function if exists public.my_renders(text);
create or replace function public.my_renders(p_project text default null)
returns table (id uuid, project_id text, origin_project_id text, project_rev timestamptz, status text, duration_s real, error text, created_at timestamptz, used boolean, storage_path text)
language sql stable security definer set search_path = public as $$
  select r.id, r.project_id, r.origin_project_id, r.project_rev, r.status, r.duration_s, r.error, r.created_at, exists (select 1 from release_tracks t where t.render_id = r.id), r.storage_path
    from studio_renders r where r.user_id = auth.uid() and (p_project is null or r.origin_project_id = p_project)
   order by r.created_at desc limit 100;
$$;

grant execute on function public.can_view_release(uuid, uuid), public.release_rows(uuid[]), public.feed_release_ids(text, text, int, timestamptz, uuid, int),
  public.feed_page(text, text, int, timestamptz, uuid, int), public.feed_artists(text, int, int), public.get_release(uuid, text),
  public.artist_releases(uuid, int, int), public.list_release_comments(uuid, int, int), public.record_release_share(uuid, text), public.release_in_feeds(uuid, uuid) to anon, authenticated;
grant execute on function public.begin_render(text, text), public.complete_render(uuid, real, int, real, real, bigint, text), public.fail_render(uuid, text),
  public.publish_release(jsonb), public.set_release_visibility(uuid, text), public.unpublish_release(uuid), public.library_page(text, int, int),
  public.toggle_release_like(uuid), public.toggle_release_save(uuid), public.add_release_comment(uuid, text, uuid), public.delete_release_comment(uuid),
  public.record_release_play(uuid), public.my_renders(text), public.set_collaborator_publish(text, uuid, boolean), public.can_publish_project(text, uuid) to authenticated;

-- Realtime (best effort): new comments
do $$ begin
  begin alter publication supabase_realtime add table public.release_comments; exception when others then null; end;
end $$;
