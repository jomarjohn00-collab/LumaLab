-- LumaLab Studio 1.6.8 — artist profiles. Additive and safe to re-run (idempotent). Needs the 1.5.0 social and the
-- 1.6.5 verified migrations first (supabase/schema.sql includes all three).
-- Apply: Supabase dashboard -> SQL editor -> paste this whole file -> Run   (or: supabase db push / psql -f this file)
--
-- What it adds (nothing is dropped; existing profiles, follows and projects are kept):
--  * profiles: cover image, artist name, location, accent colour, musician roles, genres, instruments, social links,
--    featured project / featured track. Validated by a trigger (lengths, https links, roles from the catalogue).
--  * musician_roles   — catalogue of the self-selected "What do you do in music?" roles (not verification).
--  * badges           — catalogue of official badges (authority, verified identities, community, specialties).
--  * user_badges      — who holds which badge, issued by whom and when. Public to read; written ONLY through the
--                       grant_badge / revoke_badge / review_verification / sync_owner_privileges functions.
--  * profile_settings — follow policy (everyone / approval / nobody) and what others may see (projects, follower
--                       lists, activity). A "private account" = profile visible to followers + follow approval.
--  * follow_requests  — pending follow requests for accounts that approve followers.
--  * followers (view) — the existing public.follows table seen as (user_id, follower_id); follows stays the table.
--  * verification_requests — users apply; LumaLab admins (or the owner) approve or reject.
--  * profile_projects — a profile's published tracks, releases, credits, compositions, beat collections, links.
--  * storage bucket "tracks" (public audio, 25 MB) for published songs; pictures use the existing "avatars" bucket.
--  * Owner: the account whose CONFIRMED auth e-mail is jomarjohn00@gmail.com is the LumaLab owner. This is checked in
--    the database (auth.users), never from a username or anything the app sends. Only the owner can hold the Founder /
--    Owner badge and only the owner can appoint administrators, moderators and staff.

-- =====================================================================================================
-- 1. who runs LumaLab: owner (by verified e-mail) + staff roles in app_admins
-- =====================================================================================================
alter table public.app_admins add column if not exists role text not null default 'admin';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'app_admins_role_chk') then
    alter table public.app_admins add constraint app_admins_role_chk check (role in ('admin', 'moderator', 'staff')); end if;
end $$;

create or replace function public.is_app_owner(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and exists (select 1 from auth.users where id = u and lower(email) = 'jomarjohn00@gmail.com' and email_confirmed_at is not null);
$$;
revoke all on function public.is_app_owner(uuid) from public, anon, authenticated;

-- 1.6.5's is_app_admin now means: the owner, or an app_admins row with role 'admin' (moderators/staff are not admins)
create or replace function public.is_app_admin(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and (public.is_app_owner(u) or exists (select 1 from app_admins where user_id = u and role = 'admin'));
$$;
-- used inside an RLS policy below, so app roles need EXECUTE (it only answers yes/no)
grant execute on function public.is_app_admin(uuid) to authenticated;

create or replace function public.my_privileges() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('owner', public.is_app_owner(auth.uid()), 'admin', public.is_app_admin(auth.uid()),
    'role', case when public.is_app_owner(auth.uid()) then 'owner' else (select role from app_admins where user_id = auth.uid()) end);
$$;
grant execute on function public.my_privileges() to authenticated;

-- =====================================================================================================
-- 2. catalogues
-- =====================================================================================================
create table if not exists public.musician_roles (
  key text primary key check (key ~ '^[a-z_]{2,30}$'),
  label text not null,
  category text not null check (category in ('vocalists', 'instrumentalists', 'production', 'other')),
  sort int not null default 0
);
alter table public.musician_roles enable row level security;
drop policy if exists "musician_roles: read" on public.musician_roles;
create policy "musician_roles: read" on public.musician_roles for select using (true);
revoke insert, update, delete on public.musician_roles from anon, authenticated;
insert into public.musician_roles (key, label, category, sort) values
 ('singer', 'Singer', 'vocalists', 10), ('lead_vocalist', 'Lead Vocalist', 'vocalists', 11), ('backup_vocalist', 'Backup Vocalist', 'vocalists', 12),
 ('rapper', 'Rapper', 'vocalists', 13), ('songwriter', 'Songwriter', 'vocalists', 14), ('vocal_producer', 'Vocal Producer', 'vocalists', 15),
 ('guitarist', 'Guitarist', 'instrumentalists', 20), ('bassist', 'Bassist', 'instrumentalists', 21), ('drummer', 'Drummer', 'instrumentalists', 22),
 ('pianist', 'Pianist', 'instrumentalists', 23), ('keyboardist', 'Keyboardist', 'instrumentalists', 24), ('violinist', 'Violinist', 'instrumentalists', 25),
 ('percussionist', 'Percussionist', 'instrumentalists', 26),
 ('music_producer', 'Music Producer', 'production', 30), ('beatmaker', 'Beatmaker', 'production', 31), ('mixing_engineer', 'Mixing Engineer', 'production', 32),
 ('mastering_engineer', 'Mastering Engineer', 'production', 33), ('audio_engineer', 'Audio Engineer', 'production', 34), ('sound_designer', 'Sound Designer', 'production', 35),
 ('dj', 'DJ', 'production', 36), ('composer', 'Composer', 'production', 37),
 ('independent_artist', 'Independent Artist', 'other', 40), ('beginner_artist', 'Beginner Artist', 'other', 41),
 ('music_enthusiast', 'Music Enthusiast', 'other', 42), ('music_creator', 'Music Creator', 'other', 43)
on conflict (key) do update set label = excluded.label, category = excluded.category, sort = excluded.sort;

create table if not exists public.badges (
  key text primary key check (key ~ '^[a-z_]{2,30}$'),
  name text not null,
  category text not null check (category in ('authority', 'verified', 'community', 'specialty')),
  color text not null check (color ~ '^#[0-9a-fA-F]{6}$'),
  description text,
  sort int not null default 0
);
alter table public.badges enable row level security;
drop policy if exists "badges: read" on public.badges;
create policy "badges: read" on public.badges for select using (true);
revoke insert, update, delete on public.badges from anon, authenticated;
insert into public.badges (key, name, category, color, description, sort) values
 ('founder', 'Founder / Owner', 'authority', '#f5b301', 'Founded and owns LumaLab', 1),
 ('admin', 'Administrator', 'authority', '#e5342b', 'Runs the LumaLab community', 2),
 ('moderator', 'Moderator', 'authority', '#9b5cf6', 'Keeps the community safe', 3),
 ('staff', 'Official Staff', 'authority', '#22c55e', 'Works on LumaLab', 4),
 ('verified_artist', 'Verified Artist', 'verified', '#2f8cff', 'Identity confirmed by LumaLab as an artist', 10),
 ('verified_producer', 'Verified Producer', 'verified', '#a259ff', 'Identity confirmed by LumaLab as a producer', 11),
 ('verified_musician', 'Verified Musician', 'verified', '#1fbf6a', 'Identity confirmed by LumaLab as a musician', 12),
 ('verified_vocalist', 'Verified Vocalist', 'verified', '#14c8d8', 'Identity confirmed by LumaLab as a vocalist', 13),
 ('verified_songwriter', 'Verified Songwriter', 'verified', '#e8b10e', 'Identity confirmed by LumaLab as a songwriter', 14),
 ('verified_engineer', 'Verified Audio Engineer', 'verified', '#b8c0cc', 'Identity confirmed by LumaLab as an audio engineer', 15),
 ('official_creator', 'Official LumaLab Creator', 'verified', '#ff3b47', 'An official LumaLab creator', 16),
 ('og_creator', 'OG Creator', 'community', '#ff8a3d', 'One of the first creators on LumaLab', 20),
 ('elite_creator', 'Elite Creator', 'community', '#c084fc', 'Consistently outstanding work', 21),
 ('top_creator', 'Top Creator', 'community', '#f43f5e', 'Among the top creators', 22),
 ('rising_star', 'Rising Star', 'community', '#facc15', 'A creator to watch', 23),
 ('legend', 'Legend', 'community', '#fbbf24', 'A LumaLab legend', 24),
 ('beta_tester', 'Beta Tester', 'community', '#38bdf8', 'Helped test LumaLab before release', 25),
 ('featured_artist', 'Featured Artist', 'community', '#fb7185', 'Featured by LumaLab', 26),
 ('community_contributor', 'Community Contributor', 'community', '#34d399', 'Helps other creators', 27),
 ('spec_singer', 'Singer', 'specialty', '#f472b6', 'Recognised singer', 30),
 ('spec_drummer', 'Drummer', 'specialty', '#fb923c', 'Recognised drummer', 31),
 ('spec_guitarist', 'Guitarist', 'specialty', '#f59e0b', 'Recognised guitarist', 32),
 ('spec_pianist', 'Pianist', 'specialty', '#a3a3a3', 'Recognised pianist', 33),
 ('spec_beatmaker', 'Beatmaker', 'specialty', '#ef4444', 'Recognised beatmaker', 34),
 ('spec_rapper', 'Rapper', 'specialty', '#8b5cf6', 'Recognised rapper', 35),
 ('spec_dj', 'DJ', 'specialty', '#06b6d4', 'Recognised DJ', 36),
 ('spec_composer', 'Composer', 'specialty', '#10b981', 'Recognised composer', 37)
on conflict (key) do update set name = excluded.name, category = excluded.category, color = excluded.color, description = excluded.description, sort = excluded.sort;

-- =====================================================================================================
-- 3. profile fields
-- =====================================================================================================
alter table public.profiles add column if not exists cover_url text;
alter table public.profiles add column if not exists artist_name text;
alter table public.profiles add column if not exists location text;
alter table public.profiles add column if not exists accent_color text;
alter table public.profiles add column if not exists musician_roles text[] not null default '{}';
alter table public.profiles add column if not exists genres text[] not null default '{}';
alter table public.profiles add column if not exists instruments text[] not null default '{}';
alter table public.profiles add column if not exists social_links jsonb not null default '{}';
alter table public.profiles add column if not exists featured_project text;
alter table public.profiles add column if not exists featured_track uuid;

create or replace function public.profiles_v168_rules() returns trigger language plpgsql set search_path = public as $$
declare k text; v text;
begin
  new.artist_name := nullif(btrim(new.artist_name), ''); new.location := nullif(btrim(new.location), '');
  if char_length(new.artist_name) > 60 then raise exception 'Artist name: at most 60 characters' using errcode = '22023'; end if;
  if char_length(new.location) > 60 then raise exception 'Location: at most 60 characters' using errcode = '22023'; end if;
  if new.accent_color is not null and new.accent_color !~ '^#[0-9a-fA-F]{6}$' then raise exception 'Accent colour must look like #e5342b' using errcode = '22023'; end if;
  if new.cover_url is not null and (new.cover_url !~ '^https://' or char_length(new.cover_url) > 500) then raise exception 'Cover image must be an https link' using errcode = '22023'; end if;
  new.musician_roles := coalesce((select array_agg(r order by o) from (select r, min(o) o from unnest(coalesce(new.musician_roles, '{}')) with ordinality x(r, o) group by r) d), '{}');
  if cardinality(new.musician_roles) > 12 then raise exception 'Pick at most 12 roles' using errcode = '22023'; end if;
  if exists (select 1 from unnest(new.musician_roles) r where r not in (select key from musician_roles)) then raise exception 'Unknown musician role' using errcode = '22023'; end if;
  new.genres := coalesce((select array_agg(g order by o) from (select btrim(g) g, min(o) o from unnest(coalesce(new.genres, '{}')) with ordinality x(g, o) where btrim(g) <> '' group by btrim(g)) d), '{}');
  new.instruments := coalesce((select array_agg(g order by o) from (select btrim(g) g, min(o) o from unnest(coalesce(new.instruments, '{}')) with ordinality x(g, o) where btrim(g) <> '' group by btrim(g)) d), '{}');
  if cardinality(new.genres) > 10 or exists (select 1 from unnest(new.genres) g where char_length(g) > 30) then raise exception 'Up to 10 genres, 30 characters each' using errcode = '22023'; end if;
  if cardinality(new.instruments) > 12 or exists (select 1 from unnest(new.instruments) g where char_length(g) > 30) then raise exception 'Up to 12 instruments, 30 characters each' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(new.social_links, '{}')) <> 'object' then raise exception 'Social links must be an object' using errcode = '22023'; end if;
  new.social_links := coalesce(new.social_links, '{}');
  if (select count(*) from jsonb_object_keys(new.social_links)) > 12 then raise exception 'At most 12 social links' using errcode = '22023'; end if;
  for k, v in select key, value #>> '{}' from jsonb_each(new.social_links) loop
    if k !~ '^[a-z0-9_]{2,20}$' or v is null or v !~ '^https://[^\s<>"]+$' or char_length(v) > 300 then raise exception 'Social links must be https links' using errcode = '22023'; end if;
  end loop;
  if new.featured_project is not null and not exists (select 1 from projects where id = new.featured_project and owner = new.id and visibility = 'public') then
    raise exception 'The featured project must be one of your public projects' using errcode = '22023'; end if;
  if new.featured_track is not null and not exists (select 1 from profile_projects where id = new.featured_track and user_id = new.id) then
    raise exception 'The featured track must be one of your published tracks' using errcode = '22023'; end if;
  return new;
end $$;

-- =====================================================================================================
-- 4. published music / portfolio
-- =====================================================================================================
create table if not exists public.profile_projects (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind text not null check (kind in ('track', 'release', 'credit', 'composition', 'production', 'beat_collection', 'collaboration', 'link')),
  title text not null check (char_length(btrim(title)) between 1 and 120),
  description text check (description is null or char_length(description) <= 1000),
  url text check (url is null or (url ~ '^https://[^\s<>"]+$' and char_length(url) <= 500)),
  audio_url text check (audio_url is null or (audio_url ~ '^https://[^\s<>"]+$' and char_length(audio_url) <= 500)),
  artwork_url text check (artwork_url is null or (artwork_url ~ '^https://[^\s<>"]+$' and char_length(artwork_url) <= 500)),
  duration_s real check (duration_s is null or duration_s between 0 and 7200),
  project_id text references public.projects(id) on delete set null,
  credit_role text check (credit_role is null or char_length(credit_role) <= 60),
  genre text check (genre is null or char_length(genre) <= 30),
  released_on date,
  is_public boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists profile_projects_user on public.profile_projects (user_id, kind, created_at desc);
alter table public.profile_projects enable row level security;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_featured_track_fk') then
    alter table public.profiles add constraint profiles_featured_track_fk foreign key (featured_track) references public.profile_projects(id) on delete set null; end if;
end $$;
drop trigger if exists profiles_v168_rules on public.profiles;
create trigger profiles_v168_rules before insert or update on public.profiles for each row execute function public.profiles_v168_rules();

create or replace function public.profile_projects_rules() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'UPDATE' then new.user_id := old.user_id; new.created_at := old.created_at; end if;
  new.updated_at := now();
  if tg_op = 'INSERT' and (select count(*) from profile_projects where user_id = new.user_id) >= 200 then
    raise exception 'A profile can hold up to 200 items' using errcode = '22023'; end if;
  if new.kind = 'track' and new.audio_url is null then raise exception 'A track needs its audio file' using errcode = '22023'; end if;
  if new.project_id is not null and not public.can_read_project(new.project_id) then raise exception 'Unknown project' using errcode = '22023'; end if;
  return new;
end $$;
drop trigger if exists profile_projects_rules on public.profile_projects;
create trigger profile_projects_rules before insert or update on public.profile_projects for each row execute function public.profile_projects_rules();

-- =====================================================================================================
-- 5. settings, follow requests, followers view
-- =====================================================================================================
create table if not exists public.profile_settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  follow_policy text not null default 'everyone' check (follow_policy in ('everyone', 'approval', 'nobody')),
  show_projects boolean not null default true,
  show_followers boolean not null default true,
  show_activity boolean not null default true,
  updated_at timestamptz not null default now()
);
alter table public.profile_settings enable row level security;
drop policy if exists "settings: own read" on public.profile_settings;
create policy "settings: own read" on public.profile_settings for select using (user_id = auth.uid());
drop policy if exists "settings: own insert" on public.profile_settings;
create policy "settings: own insert" on public.profile_settings for insert with check (user_id = auth.uid());
drop policy if exists "settings: own update" on public.profile_settings;
create policy "settings: own update" on public.profile_settings for update using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public.setting_of(u uuid) returns profile_settings language sql stable security definer set search_path = public as $$
  select coalesce((select s from profile_settings s where s.user_id = u), row(u, 'everyone', true, true, true, now())::profile_settings);
$$;
-- used inside RLS policies, so app roles may call it (it returns only the follow policy and visibility switches)
grant execute on function public.setting_of(uuid) to anon, authenticated;

create table if not exists public.follow_requests (
  requester uuid not null default auth.uid() references auth.users(id) on delete cascade,
  target uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (requester, target),
  check (requester <> target)
);
create index if not exists follow_requests_target on public.follow_requests (target, created_at desc);
alter table public.follow_requests enable row level security;
drop policy if exists "follow_requests: parties read" on public.follow_requests;
create policy "follow_requests: parties read" on public.follow_requests for select using (requester = auth.uid() or target = auth.uid());
drop policy if exists "follow_requests: parties delete" on public.follow_requests;
create policy "follow_requests: parties delete" on public.follow_requests for delete using (requester = auth.uid() or target = auth.uid());
revoke insert, update on public.follow_requests from anon, authenticated;

-- following someone directly is only allowed when they accept followers without approval
drop policy if exists "follows: follow" on public.follows;
create policy "follows: follow" on public.follows for insert with check (
  follower = auth.uid() and not public.is_blocked_between(follower, followee)
  and (public.setting_of(followee)).follow_policy = 'everyone');

create or replace view public.followers with (security_invoker = true) as
  select followee as user_id, follower as follower_id, created_at from public.follows;
grant select on public.followers to authenticated;

-- notifications: new kinds
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in ('invite', 'invite_accepted', 'invite_declined', 'follow',
  'project_update', 'role_changed', 'removed', 'left', 'joined', 'follow_request', 'follow_accepted', 'badge', 'verification'));

create or replace function public.request_follow(p_target uuid) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); pol text;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_target is null or p_target = me then raise exception 'You can''t follow yourself' using errcode = '22023'; end if;
  if not exists (select 1 from profiles where id = p_target) or public.is_blocked_between(me, p_target) then raise exception 'Profile not found' using errcode = '22023'; end if;
  if exists (select 1 from follows where follower = me and followee = p_target) then return 'following'; end if;
  pol := (public.setting_of(p_target)).follow_policy;
  if pol = 'nobody' then raise exception 'This account isn''t accepting new followers' using errcode = '42501'; end if;
  if pol = 'approval' then
    insert into follow_requests (requester, target) values (me, p_target) on conflict do nothing;
    if found then perform public.notify(p_target, 'follow_request'); end if;
    return 'requested';
  end if;
  insert into follows (follower, followee) values (me, p_target) on conflict do nothing;
  return 'following';
end $$;
grant execute on function public.request_follow(uuid) to authenticated;

create or replace function public.respond_follow_request(p_requester uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  delete from follow_requests where requester = p_requester and target = me;
  if not found then raise exception 'Request not found' using errcode = '22023'; end if;
  if coalesce(p_accept, false) and not public.is_blocked_between(me, p_requester) then
    insert into follows (follower, followee) values (p_requester, me) on conflict do nothing;
    perform public.notify(p_requester, 'follow_accepted');
  end if;
end $$;
grant execute on function public.respond_follow_request(uuid, boolean) to authenticated;

create or replace function public.my_follow_requests()
returns table (id uuid, username text, display_name text, avatar_url text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.display_name, p.avatar_url, r.created_at from follow_requests r join profiles p on p.id = r.requester
   where r.target = auth.uid() order by r.created_at desc limit 200;
$$;
grant execute on function public.my_follow_requests() to authenticated;

-- blocking also drops follow requests between the two people
create or replace function public.blocks_drop_requests() returns trigger language plpgsql security definer set search_path = public as $$
begin delete from follow_requests where (requester = new.blocker and target = new.blocked) or (requester = new.blocked and target = new.blocker); return null; end $$;
drop trigger if exists blocks_drop_requests on public.blocks;
create trigger blocks_drop_requests after insert on public.blocks for each row execute function public.blocks_drop_requests();

-- profile_projects visibility (needs setting_of)
drop policy if exists "profile_projects: read" on public.profile_projects;
create policy "profile_projects: read" on public.profile_projects for select using (
  user_id = auth.uid() or (is_public and public.profile_visible_to(user_id, auth.uid())
    and (kind = 'track' or (public.setting_of(user_id)).show_projects)));
drop policy if exists "profile_projects: insert own" on public.profile_projects;
create policy "profile_projects: insert own" on public.profile_projects for insert with check (user_id = auth.uid());
drop policy if exists "profile_projects: update own" on public.profile_projects;
create policy "profile_projects: update own" on public.profile_projects for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "profile_projects: delete own" on public.profile_projects;
create policy "profile_projects: delete own" on public.profile_projects for delete using (user_id = auth.uid());

-- =====================================================================================================
-- 6. badges held by users
-- =====================================================================================================
create table if not exists public.user_badges (
  user_id uuid not null references auth.users(id) on delete cascade,
  badge text not null references public.badges(key) on delete cascade,
  issued_by uuid references auth.users(id) on delete set null,
  issued_at timestamptz not null default now(),
  status text not null default 'active' check (status in ('active', 'revoked')),
  note text check (note is null or char_length(note) <= 200),
  primary key (user_id, badge)
);
alter table public.user_badges enable row level security;
drop policy if exists "user_badges: read active" on public.user_badges;
create policy "user_badges: read active" on public.user_badges for select using (status = 'active' or user_id = auth.uid());
revoke insert, update, delete on public.user_badges from anon, authenticated;

-- the Founder / Owner badge can only ever sit on the owner's account
create or replace function public.user_badges_rules() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.badge = 'founder' and new.status = 'active' and not public.is_app_owner(new.user_id) then
    raise exception 'Only the LumaLab owner can hold the Founder badge' using errcode = '42501'; end if;
  return new;
end $$;
drop trigger if exists user_badges_rules on public.user_badges;
create trigger user_badges_rules before insert or update on public.user_badges for each row execute function public.user_badges_rules();

-- keep the 1.6.5 profiles.verified flag (used by every list) in step with the verified / authority badges
create or replace function public.user_badges_sync_verified() returns trigger language plpgsql security definer set search_path = public as $$
declare u uuid := coalesce(new.user_id, old.user_id); v boolean;
begin
  v := exists (select 1 from user_badges ub join badges b on b.key = ub.badge where ub.user_id = u and ub.status = 'active' and b.category in ('verified', 'authority'));
  update profiles set verified = v, verified_at = case when v then coalesce(verified_at, now()) else null end where id = u and verified is distinct from v;
  return null;
end $$;
drop trigger if exists user_badges_sync_verified on public.user_badges;
create trigger user_badges_sync_verified after insert or update or delete on public.user_badges for each row execute function public.user_badges_sync_verified();

create or replace function public.grant_badge(p_user uuid, p_badge text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare cat text; me uuid := auth.uid();
begin
  select category into cat from badges where key = p_badge;
  if cat is null then raise exception 'Unknown badge' using errcode = '22023'; end if;
  if p_badge = 'founder' then raise exception 'The Founder badge belongs to the LumaLab owner only' using errcode = '42501'; end if;
  if cat = 'authority' then
    if not public.is_app_owner(me) then raise exception 'Only the LumaLab owner can appoint administrators, moderators and staff' using errcode = '42501'; end if;
    insert into app_admins (user_id, role) values (p_user, p_badge) on conflict (user_id) do update set role = excluded.role;
    delete from user_badges where user_id = p_user and badge in ('admin', 'moderator', 'staff') and badge <> p_badge;
  elsif not public.is_app_admin(me) then
    raise exception 'Only LumaLab administrators can issue official badges' using errcode = '42501';
  end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'Profile not found' using errcode = '22023'; end if;
  insert into user_badges (user_id, badge, issued_by, issued_at, status, note) values (p_user, p_badge, me, now(), 'active', left(p_note, 200))
  on conflict (user_id, badge) do update set issued_by = excluded.issued_by, issued_at = case when user_badges.status = 'active' then user_badges.issued_at else now() end,
    status = 'active', note = excluded.note;
  perform public.notify(p_user, 'badge', null, null, (select name from badges where key = p_badge));
end $$;
grant execute on function public.grant_badge(uuid, text, text) to authenticated;

create or replace function public.revoke_badge(p_user uuid, p_badge text) returns void
language plpgsql security definer set search_path = public as $$
declare cat text := (select category from badges where key = p_badge); me uuid := auth.uid();
begin
  if cat is null then raise exception 'Unknown badge' using errcode = '22023'; end if;
  if p_badge = 'founder' then raise exception 'The Founder badge can''t be removed' using errcode = '42501'; end if;
  if cat = 'authority' then
    if not public.is_app_owner(me) then raise exception 'Only the LumaLab owner can change administrators, moderators and staff' using errcode = '42501'; end if;
    delete from app_admins where user_id = p_user and role = p_badge;
  elsif not public.is_app_admin(me) then raise exception 'Only LumaLab administrators can remove official badges' using errcode = '42501';
  end if;
  update user_badges set status = 'revoked' where user_id = p_user and badge = p_badge;
end $$;
grant execute on function public.revoke_badge(uuid, text) to authenticated;

-- public: active badges of these users (for lists) — keys only, the catalogue gives names/colours
create or replace function public.badges_of(p_ids uuid[]) returns table (user_id uuid, badge text, issued_at timestamptz)
language sql stable security definer set search_path = public as $$
  select ub.user_id, ub.badge, ub.issued_at from user_badges ub join badges b on b.key = ub.badge
   where ub.user_id = any (coalesce(p_ids, '{}')) and ub.status = 'active'
     and (auth.uid() is null or not public.is_blocked_between(ub.user_id, auth.uid()))
   order by ub.user_id, b.sort limit 2000;
$$;
grant execute on function public.badges_of(uuid[]) to anon, authenticated;

-- the badge information panel
create or replace function public.badge_info(p_user uuid, p_badge text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('badge', b.key, 'name', b.name, 'category', b.category, 'color', b.color, 'description', b.description,
           'issued_at', ub.issued_at, 'status', ub.status,
           'issuer', case when ub.issued_by is null or ub.issued_by = ub.user_id or public.is_app_owner(ub.issued_by) then 'LumaLab'
                          else 'LumaLab · @' || coalesce((select username from profiles where id = ub.issued_by), 'admin') end)
    from user_badges ub join badges b on b.key = ub.badge
   where ub.user_id = p_user and ub.badge = p_badge and (ub.status = 'active' or ub.user_id = auth.uid());
$$;
grant execute on function public.badge_info(uuid, text) to anon, authenticated;

-- =====================================================================================================
-- 7. verification applications
-- =====================================================================================================
create table if not exists public.verification_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  category text not null check (category in ('artist', 'producer', 'musician', 'vocalist', 'songwriter', 'audio_engineer')),
  artist_name text not null check (char_length(btrim(artist_name)) between 1 and 60),
  username text check (username is null or char_length(username) <= 30),
  bio text check (bio is null or char_length(bio) <= 1000),
  portfolio_links text[] not null default '{}',
  music_links text[] not null default '{}',
  reason text not null check (char_length(btrim(reason)) between 10 and 1000),
  status text not null default 'pending' check (status in ('pending', 'under_review', 'approved', 'rejected')),
  reviewer uuid references auth.users(id) on delete set null,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists verification_requests_open on public.verification_requests (user_id, category) where status in ('pending', 'under_review');
alter table public.verification_requests enable row level security;
drop policy if exists "verification: own read" on public.verification_requests;
create policy "verification: own read" on public.verification_requests for select using (user_id = auth.uid() or public.is_app_admin(auth.uid()));
drop policy if exists "verification: apply" on public.verification_requests;
create policy "verification: apply" on public.verification_requests for insert with check (user_id = auth.uid());
drop policy if exists "verification: withdraw" on public.verification_requests;
create policy "verification: withdraw" on public.verification_requests for delete using (user_id = auth.uid() and status = 'pending');
revoke update on public.verification_requests from anon, authenticated;

create or replace function public.verification_rules() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.status := 'pending'; new.reviewer := null; new.review_note := null; new.reviewed_at := null; new.created_at := now();
    new.username := (select username from profiles where id = new.user_id);
  end if;
  if cardinality(new.portfolio_links) > 8 or cardinality(new.music_links) > 8
     or exists (select 1 from unnest(new.portfolio_links || new.music_links) l where l !~ '^https://[^\s<>"]+$' or char_length(l) > 300) then
    raise exception 'Links must be https links (up to 8 of each)' using errcode = '22023'; end if;
  if cardinality(new.music_links) = 0 then raise exception 'Add at least one link to your original music' using errcode = '22023'; end if;
  return new;
end $$;
drop trigger if exists verification_rules on public.verification_requests;
create trigger verification_rules before insert on public.verification_requests for each row execute function public.verification_rules();

create or replace function public.review_verification(p_id uuid, p_status text, p_note text default null) returns json
language plpgsql security definer set search_path = public as $$
declare r verification_requests; b text;
begin
  if not public.is_app_admin(auth.uid()) then raise exception 'Only LumaLab administrators can review verification' using errcode = '42501'; end if;
  if p_status not in ('under_review', 'approved', 'rejected') then raise exception 'Unknown status' using errcode = '22023'; end if;
  update verification_requests set status = p_status, reviewer = auth.uid(), review_note = left(p_note, 500), reviewed_at = now()
   where id = p_id and status in ('pending', 'under_review') returning * into r;
  if not found then raise exception 'Request not found or already decided' using errcode = '22023'; end if;
  if p_status = 'approved' then
    b := case r.category when 'artist' then 'verified_artist' when 'producer' then 'verified_producer' when 'musician' then 'verified_musician'
              when 'vocalist' then 'verified_vocalist' when 'songwriter' then 'verified_songwriter' else 'verified_engineer' end;
    perform public.grant_badge(r.user_id, b, 'Verification request approved');
  end if;
  if p_status <> 'under_review' then perform public.notify(r.user_id, 'verification', null, null, p_status || ':' || r.category); end if;
  return json_build_object('id', r.id, 'status', r.status);
end $$;
grant execute on function public.review_verification(uuid, text, text) to authenticated;

create or replace function public.verification_queue(p_status text default null)
returns table (id uuid, user_id uuid, username text, display_name text, avatar_url text, category text, artist_name text, bio text,
               portfolio_links text[], music_links text[], reason text, status text, review_note text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select v.id, v.user_id, p.username, p.display_name, p.avatar_url, v.category, v.artist_name, v.bio, v.portfolio_links, v.music_links,
         v.reason, v.status, v.review_note, v.created_at
    from verification_requests v join profiles p on p.id = v.user_id
   where public.is_app_admin(auth.uid()) and (p_status is null or v.status = p_status)
   order by (v.status in ('pending', 'under_review')) desc, v.created_at limit 200;
$$;
grant execute on function public.verification_queue(text) to authenticated;

-- =====================================================================================================
-- 8. owner set-up (server-side, by verified e-mail only)
-- =====================================================================================================
create or replace function public.apply_owner_privileges(u uuid) returns boolean
language plpgsql security definer set search_path = public as $$
declare k text;
begin
  if not public.is_app_owner(u) then return false; end if;
  insert into profiles (id) values (u) on conflict (id) do nothing;
  insert into app_admins (user_id, role) values (u, 'admin') on conflict (user_id) do update set role = 'admin';
  foreach k in array array['founder', 'verified_artist', 'verified_producer', 'verified_musician', 'official_creator'] loop
    insert into user_badges (user_id, badge, issued_by, status, note) values (u, k, u, 'active', 'LumaLab owner')
    on conflict (user_id, badge) do update set status = 'active';
  end loop;
  -- first-time profile details (kept if the owner has already filled in roles)
  update profiles set display_name = 'Jomar John Andres',
                      username = case when exists (select 1 from profiles x where lower(x.username) = 'jomarjohn00' and x.id <> u) then username else 'jomarjohn00' end,
                      musician_roles = array['singer', 'music_producer', 'beatmaker'],
                      bio = 'Independent artist, singer, and music producer creating music and exploring new sounds through LumaLab.'
   where id = u and cardinality(musician_roles) = 0;
  return true;
end $$;
revoke all on function public.apply_owner_privileges(uuid) from public, anon, authenticated;

create or replace function public.sync_owner_privileges() returns boolean
language sql security definer set search_path = public as $$ select public.apply_owner_privileges(auth.uid()); $$;
grant execute on function public.sync_owner_privileges() to authenticated;

-- new accounts: profile + self-selected roles from sign-up; the owner's account is set up as soon as it exists
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare roles text[];
begin
  roles := coalesce((select array_agg(r) from jsonb_array_elements_text(case when jsonb_typeof(new.raw_user_meta_data->'musician_roles') = 'array'
             then new.raw_user_meta_data->'musician_roles' else '[]'::jsonb end) r where r in (select key from musician_roles)), '{}');
  begin
    insert into public.profiles (id, username, created_at, musician_roles) values (new.id, nullif(lower(new.raw_user_meta_data->>'username'), ''), new.created_at, roles)
    on conflict (id) do nothing;
  exception when others then
    insert into public.profiles (id, created_at, musician_roles) values (new.id, new.created_at, roles) on conflict (id) do nothing;
  end;
  perform public.apply_owner_privileges(new.id);
  return new;
end $$;

create or replace function public.owner_email_confirmed() returns trigger language plpgsql security definer set search_path = public as $$
begin perform public.apply_owner_privileges(new.id); return new; end $$;
drop trigger if exists owner_email_confirmed on auth.users;
create trigger owner_email_confirmed after update of email_confirmed_at, email on auth.users for each row
  when (lower(new.email) = 'jomarjohn00@gmail.com' and new.email_confirmed_at is not null) execute function public.owner_email_confirmed();

select public.apply_owner_privileges(id) from auth.users where lower(email) = 'jomarjohn00@gmail.com' and email_confirmed_at is not null;

-- =====================================================================================================
-- 9. profile + discovery RPCs (never return e-mail addresses)
-- =====================================================================================================
create or replace function public.get_profile(p_username text) returns json language plpgsql stable security definer set search_path = public as $$
declare p profiles; me uuid := auth.uid(); vis boolean; s profile_settings; self boolean;
begin
  select * into p from profiles where lower(username) = lower(ltrim(p_username, '@'));
  if not found then return null; end if;
  if me is not null and me <> p.id and public.is_blocked_between(me, p.id) then
    if exists (select 1 from blocks where blocker = me and blocked = p.id) then
      return json_build_object('id', p.id, 'username', p.username, 'blocked_by_me', true, 'visible', false, 'is_self', false);
    end if;
    return null;
  end if;
  vis := public.profile_visible_to(p.id, me); s := public.setting_of(p.id); self := coalesce(me = p.id, false);
  return json_build_object(
    'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_url', p.avatar_url, 'cover_url', p.cover_url,
    'artist_name', p.artist_name, 'accent_color', p.accent_color, 'verified', p.verified, 'musician_roles', p.musician_roles,
    'bio', case when vis then p.bio end, 'created_at', case when vis then p.created_at end,
    'location', case when vis then p.location end, 'genres', case when vis then p.genres end,
    'instruments', case when vis then p.instruments end, 'social_links', case when vis then p.social_links end,
    'featured_project', case when vis and (s.show_projects or self) then p.featured_project end,
    'featured_track', case when vis then p.featured_track end,
    'visibility', p.visibility, 'visible', vis, 'is_self', self, 'blocked_by_me', false,
    'follow_policy', s.follow_policy, 'show_projects', s.show_projects or self, 'show_followers', s.show_followers or self,
    'show_activity', s.show_activity or self,
    'followers', (select count(*) from follows where followee = p.id),
    'following', (select count(*) from follows where follower = p.id),
    'published', (select count(*) from projects where owner = p.id and visibility = 'public') + (select count(*) from profile_projects where user_id = p.id and is_public),
    'i_follow', coalesce(exists (select 1 from follows where follower = me and followee = p.id), false),
    'requested', coalesce(exists (select 1 from follow_requests where requester = me and target = p.id), false),
    'follows_me', coalesce(exists (select 1 from follows where follower = p.id and followee = me), false),
    'can_invite', coalesce(me is not null and me <> p.id and public.can_invite_user(p.id, me), false),
    'badges', coalesce((select json_agg(json_build_object('badge', ub.badge, 'issued_at', ub.issued_at) order by b.sort)
                          from user_badges ub join badges b on b.key = ub.badge where ub.user_id = p.id and ub.status = 'active'), '[]'::json));
end $$;
grant execute on function public.get_profile(text) to anon, authenticated;

-- follower / following lists respect "visible follower list"
create or replace function public.list_follows(p_user uuid, p_kind text, lim int default 50, off int default 0)
returns table (id uuid, username text, display_name text, avatar_url text, i_follow boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.display_name, p.avatar_url, exists (select 1 from follows x where x.follower = auth.uid() and x.followee = p.id)
    from follows f join profiles p on p.id = case when p_kind = 'followers' then f.follower else f.followee end
   where public.profile_visible_to(p_user, auth.uid())
     and (p_user = auth.uid() or (public.setting_of(p_user)).show_followers)
     and ((p_kind = 'followers' and f.followee = p_user) or (p_kind = 'following' and f.follower = p_user))
     and not public.is_blocked_between(p.id, auth.uid())
   order by f.created_at desc
   limit least(greatest(lim, 1), 100) offset greatest(off, 0);
$$;

-- public projects on a profile respect "visible projects"
create or replace function public.profile_projects(p_user uuid)
returns table (id text, name text, updated_at timestamptz, owner uuid, owner_username text, kind text)
language sql stable security definer set search_path = public as $$
  select pr.id, pr.name, pr.updated_at, pr.owner, op.username, case when pr.owner = p_user then 'own' else 'collab' end
    from projects pr left join profiles op on op.id = pr.owner
   where public.profile_visible_to(p_user, auth.uid()) and pr.visibility = 'public'
     and (p_user = auth.uid() or (public.setting_of(p_user)).show_projects)
     and public.profile_visible_to(pr.owner, auth.uid())
     and (pr.owner = p_user or exists (select 1 from project_collaborators c where c.project_id = pr.id and c.user_id = p_user))
   order by pr.updated_at desc limit 100;
$$;

create or replace function public.profile_activity(p_user uuid, lim int default 20)
returns table (kind text, title text, ref text, at timestamptz)
language sql stable security definer set search_path = public as $$
  select * from (
    select 'posted_' || pp.kind as kind, pp.title as title, pp.id::text as ref, pp.created_at as at from profile_projects pp
     where pp.user_id = p_user and pp.is_public and (pp.kind = 'track' or (public.setting_of(p_user)).show_projects or p_user = auth.uid())
    union all
    select 'project', pr.name, pr.id, pr.updated_at from projects pr
     where pr.owner = p_user and pr.visibility = 'public' and ((public.setting_of(p_user)).show_projects or p_user = auth.uid())
    union all
    select 'badge', b.name, b.key, ub.issued_at from user_badges ub join badges b on b.key = ub.badge where ub.user_id = p_user and ub.status = 'active'
    union all
    select 'joined', null, null, p.created_at from profiles p where p.id = p_user
  ) a
  where public.profile_visible_to(p_user, auth.uid()) and (p_user = auth.uid() or (public.setting_of(p_user)).show_activity)
  order by a.at desc nulls last limit least(greatest(lim, 1), 50);
$$;
grant execute on function public.profile_activity(uuid, int) to anon, authenticated;

-- Discover Artists: search by @username, artist/display name, specialty or genre, with filters
create or replace function public.discover_profiles(q text default null, p_filter text default null, lim int default 24, off int default 0)
returns table (id uuid, username text, display_name text, artist_name text, avatar_url text, cover_url text, accent_color text,
               musician_roles text[], genres text[], verified boolean, i_follow boolean, followers bigint, featured text)
language sql stable security definer set search_path = public as $$
  with s as (select lower(btrim(ltrim(btrim(coalesce(q, '')), '@'))) as t),
  f as (select case p_filter when 'singers' then array['singer', 'lead_vocalist', 'backup_vocalist'] when 'rappers' then array['rapper']
                             when 'guitarists' then array['guitarist'] when 'drummers' then array['drummer'] when 'pianists' then array['pianist', 'keyboardist']
                             when 'producers' then array['music_producer', 'vocal_producer'] when 'beatmakers' then array['beatmaker'] when 'djs' then array['dj']
                             else null end as roles)
  select p.id, p.username, p.display_name, p.artist_name, p.avatar_url, p.cover_url, p.accent_color, p.musician_roles,
         case when public.profile_visible_to(p.id, auth.uid()) then p.genres else '{}' end, p.verified,
         exists (select 1 from follows x where x.follower = auth.uid() and x.followee = p.id),
         (select count(*) from follows x where x.followee = p.id),
         case when public.profile_visible_to(p.id, auth.uid()) then (select title from profile_projects t where t.id = p.featured_track and t.is_public) end
    from profiles p, s, f
   where p.username is not null and (p.visibility <> 'private' or p.id = auth.uid())
     and (auth.uid() is null or not public.is_blocked_between(p.id, auth.uid()))
     and (f.roles is null or p.musician_roles && f.roles or (p_filter = 'singers' and exists (select 1 from user_badges u where u.user_id = p.id and u.badge in ('spec_singer', 'verified_vocalist') and u.status = 'active')))
     and (p_filter is distinct from 'verified' or p.verified)
     and (p_filter is distinct from 'rising_star' or exists (select 1 from user_badges u where u.user_id = p.id and u.badge = 'rising_star' and u.status = 'active'))
     and (s.t = '' or position(s.t in lower(p.username)) > 0 or position(s.t in lower(coalesce(p.display_name, ''))) > 0
          or position(s.t in lower(coalesce(p.artist_name, ''))) > 0
          or exists (select 1 from unnest(p.musician_roles) r join musician_roles m on m.key = r where position(s.t in lower(m.label)) > 0)
          or (public.profile_visible_to(p.id, auth.uid()) and exists (select 1 from unnest(p.genres) g where position(s.t in lower(g)) > 0)))
   order by (s.t <> '' and lower(p.username) = s.t) desc, p.verified desc, (select count(*) from follows x where x.followee = p.id) desc, lower(p.username)
   limit least(greatest(lim, 1), 50) offset greatest(off, 0);
$$;
grant execute on function public.discover_profiles(text, text, int, int) to anon, authenticated;

-- =====================================================================================================
-- 10. storage: published audio
-- =====================================================================================================
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tracks', 'tracks', true, 26214400, array['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg', 'audio/webm', 'audio/flac'])
on conflict (id) do nothing;
drop policy if exists "tracks: write own" on storage.objects;
create policy "tracks: write own" on storage.objects for insert with check (bucket_id = 'tracks' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "tracks: update own" on storage.objects;
create policy "tracks: update own" on storage.objects for update using (bucket_id = 'tracks' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "tracks: delete own" on storage.objects;
create policy "tracks: delete own" on storage.objects for delete using (bucket_id = 'tracks' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "avatars: delete own" on storage.objects;
create policy "avatars: delete own" on storage.objects for delete using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- Realtime: follow requests (best effort; ignored where the publication doesn't exist)
do $$ begin
  begin alter publication supabase_realtime add table public.follow_requests; exception when others then null; end;
end $$;
