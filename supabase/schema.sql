-- LumaLab Studio 1.6.9 — complete Supabase schema: the 1.3.0 base (accounts, profiles, cloud projects, sharing) followed by
-- the 1.5.0 social/collaboration migration (identical to supabase/migrations/20261223120000_v150_social.sql) and the 1.6.5
-- verified-profiles migration (identical to supabase/migrations/20261224120000_v165_verified.sql) and the 1.6.8
-- artist-profiles migration (identical to supabase/migrations/20261225120000_v168_profiles.sql) and the 1.6.9
-- Studio-only publishing + music feed migration (identical to supabase/migrations/20261226120000_v169_releases.sql).
-- Run in the Supabase SQL editor (safe to re-run; existing data is kept). If you already ran the 1.3.0 schema you can run
-- just the migration file instead. Everything is protected by Row Level Security: the app only
-- ever uses the public anon key. Never put the service_role key in the app, config.js or repository variables.

-- ---------- profiles ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique check (username is null or username ~ '^[A-Za-z0-9_.]{3,24}$'),
  display_name text check (char_length(display_name) <= 60),
  avatar_url text check (char_length(avatar_url) <= 500),
  updated_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "profiles: read own" on public.profiles;
create policy "profiles: read own" on public.profiles for select using (auth.uid() = id);
drop policy if exists "profiles: write own" on public.profiles;
create policy "profiles: write own" on public.profiles for insert with check (auth.uid() = id);
drop policy if exists "profiles: update own" on public.profiles;
create policy "profiles: update own" on public.profiles for update using (auth.uid() = id) with check (auth.uid() = id);

create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, username) values (new.id, nullif(new.raw_user_meta_data->>'username', ''))
  on conflict (id) do nothing;
  return new;
exception when unique_violation then
  insert into public.profiles (id) values (new.id) on conflict (id) do nothing; return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ---------- cloud projects ----------
create table if not exists public.projects (
  id text primary key check (char_length(id) <= 80),
  owner uuid not null references auth.users(id) on delete cascade default auth.uid(),
  name text not null check (char_length(name) <= 120),
  data jsonb not null check (pg_column_size(data) < 5000000),
  app_version text,
  updated_at timestamptz not null default now()
);
create index if not exists projects_owner on public.projects(owner);

create table if not exists public.project_shares (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.projects(id) on delete cascade,
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  invitee_email text not null check (invitee_email ~ '^[^@\s]+@[^@\s]+$'),
  invitee uuid references auth.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('viewer', 'editor')),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  unique (project_id, invitee_email)
);

-- helpers (security definer so policies don't recurse)
create or replace function public.can_read_project(p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from projects where id = p and owner = auth.uid())
      or exists (select 1 from project_shares where project_id = p and invitee = auth.uid() and status = 'accepted');
$$;
create or replace function public.can_edit_project(p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from projects where id = p and owner = auth.uid())
      or exists (select 1 from project_shares where project_id = p and invitee = auth.uid() and status = 'accepted' and role = 'editor');
$$;
create or replace function public.owns_project(p text) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from projects where id = p and owner = auth.uid());
$$;

alter table public.projects enable row level security;
drop policy if exists "projects: read" on public.projects;
create policy "projects: read" on public.projects for select using (public.can_read_project(id));
drop policy if exists "projects: insert own" on public.projects;
create policy "projects: insert own" on public.projects for insert with check (owner = auth.uid());
drop policy if exists "projects: update" on public.projects;
create policy "projects: update" on public.projects for update using (public.can_edit_project(id)) with check (public.can_edit_project(id));
drop policy if exists "projects: delete own" on public.projects;
create policy "projects: delete own" on public.projects for delete using (owner = auth.uid());
-- collaborators may not take ownership
create or replace function public.keep_owner() returns trigger language plpgsql as $$ begin new.owner := old.owner; return new; end $$;
drop trigger if exists projects_keep_owner on public.projects;
create trigger projects_keep_owner before update on public.projects for each row execute function public.keep_owner();

alter table public.project_shares enable row level security;
drop policy if exists "shares: owner manages" on public.project_shares;
create policy "shares: owner manages" on public.project_shares for all using (owner = auth.uid() and public.owns_project(project_id)) with check (owner = auth.uid() and public.owns_project(project_id));
drop policy if exists "shares: invitee reads" on public.project_shares;
create policy "shares: invitee reads" on public.project_shares for select using (lower(invitee_email) = lower(auth.jwt()->>'email') or invitee = auth.uid());
-- invitee name lookup through the join in the app needs the project name readable for pending invites:
create or replace function public.invite_project_name(s uuid) returns text language sql stable security definer set search_path = public as $$
  select p.name from project_shares x join projects p on p.id = x.project_id where x.id = s and lower(x.invitee_email) = lower(auth.jwt()->>'email');
$$;

-- accept / decline (only the invited, email-verified account can answer)
create or replace function public.respond_to_invite(p_share uuid, p_accept boolean) returns void language plpgsql security definer set search_path = public as $$
declare v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if coalesce((select email_confirmed_at is not null from auth.users where id = auth.uid()), false) = false then raise exception 'Verify your email address first'; end if;
  update project_shares set status = case when p_accept then 'accepted' else 'declined' end, invitee = auth.uid()
   where id = p_share and lower(invitee_email) = v_email and status = 'pending';
  if not found then raise exception 'Invitation not found'; end if;
end $$;

-- ---------- storage ----------
insert into storage.buckets (id, name, public) values ('audio', 'audio', false) on conflict (id) do nothing;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('avatars', 'avatars', true, 2097152, array['image/png','image/jpeg','image/webp']) on conflict (id) do nothing;
-- audio objects live at <owner uuid>/<project id>/<audio id>.bin
drop policy if exists "audio: read" on storage.objects;
create policy "audio: read" on storage.objects for select using (bucket_id = 'audio' and public.can_read_project((storage.foldername(name))[2]) or (bucket_id = 'audio' and (storage.foldername(name))[1] = auth.uid()::text));
drop policy if exists "audio: write" on storage.objects;
create policy "audio: write" on storage.objects for insert with check (bucket_id = 'audio' and ((storage.foldername(name))[1] = auth.uid()::text or public.can_edit_project((storage.foldername(name))[2])));
drop policy if exists "audio: update" on storage.objects;
create policy "audio: update" on storage.objects for update using (bucket_id = 'audio' and ((storage.foldername(name))[1] = auth.uid()::text or public.can_edit_project((storage.foldername(name))[2])));
drop policy if exists "audio: delete own" on storage.objects;
create policy "audio: delete own" on storage.objects for delete using (bucket_id = 'audio' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "avatars: write own" on storage.objects;
create policy "avatars: write own" on storage.objects for insert with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "avatars: update own" on storage.objects;
create policy "avatars: update own" on storage.objects for update using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- ================================ 1.5.0 ================================
-- LumaLab Studio 1.5.0 — social + collaboration migration (ADDITIVE, safe to re-run).
-- Run AFTER supabase/schema.sql 1.3.0 (or just run the updated schema.sql, which includes this file at the end).
-- Adds: profile fields (bio, visibility, who-can-invite-me, join date) + case-insensitive unique @usernames,
-- follows, blocks, reports, project_collaborators (membership; access is granted only by accepting an invite or
-- joining through an owner-enabled link), richer invitations (project_shares: invite by @username, roles incl.
-- contributor, message), invite links, notifications, project chat, project visibility (public on profile),
-- contributor write limits, and the Realtime publication for notifications + chat.
-- Nothing is dropped and no user data is changed, except: accepted 1.3 shares are copied into project_collaborators.

-- =====================================================================================================
-- 1. profiles: new columns, rules, case-insensitive unique usernames
-- =====================================================================================================
alter table public.profiles add column if not exists bio text;
alter table public.profiles add column if not exists visibility text not null default 'public';
alter table public.profiles add column if not exists invite_policy text not null default 'everyone';
alter table public.profiles add column if not exists created_at timestamptz not null default now();

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_bio_len') then
    alter table public.profiles add constraint profiles_bio_len check (bio is null or char_length(bio) <= 300); end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_visibility_chk') then
    alter table public.profiles add constraint profiles_visibility_chk check (visibility in ('public', 'followers', 'private')); end if;
  if not exists (select 1 from pg_constraint where conname = 'profiles_invite_policy_chk') then
    alter table public.profiles add constraint profiles_invite_policy_chk check (invite_policy in ('everyone', 'following', 'nobody')); end if;
end $$;

-- join date = the account's creation time (only ever moves earlier)
update public.profiles p set created_at = u.created_at from auth.users u where u.id = p.id and u.created_at < p.created_at;

-- @usernames are unique ignoring case. If two existing accounts differ only by case the index can't be built; the
-- migration then continues and tells you which names to fix (new and changed names are still checked by the trigger).
do $$ begin
  create unique index if not exists profiles_username_lower_key on public.profiles (lower(username));
exception when unique_violation then
  raise warning 'profiles_username_lower_key not created: some usernames differ only by case. Rename them, then re-run this migration. %',
    (select string_agg(lower(username), ', ') from public.profiles group by lower(username) having count(*) > 1);
end $$;

-- new/changed usernames: lower-case, 3–20 chars a–z 0–9 _ . (not starting/ending with . or _), not reserved, unique
create or replace function public.profiles_rules() returns trigger language plpgsql set search_path = public as $$
begin
  if new.username is not null and (tg_op = 'INSERT' or new.username is distinct from old.username) then
    new.username := lower(btrim(ltrim(btrim(new.username), '@')));
    if new.username = '' then new.username := null;
    elsif new.username !~ '^[a-z0-9_.]{3,20}$' or new.username ~ '^[._]' or new.username ~ '[._]$' or position('..' in new.username) > 0 then
      raise exception 'Usernames are 3–20 characters: a–z, 0–9, _ and . (not at the start or end)' using errcode = '22023';
    elsif new.username = any (array['admin','administrator','lumalab','luma','support','help','root','system','moderator','staff','official','null','undefined','me','settings','u','join']) then
      raise exception 'That username is reserved' using errcode = '22023';
    elsif exists (select 1 from public.profiles x where lower(x.username) = new.username and x.id <> new.id) then
      raise exception 'That username is taken' using errcode = '23505';
    end if;
  end if;
  if tg_op = 'UPDATE' then new.created_at := old.created_at; end if;
  return new;
end $$;
drop trigger if exists profiles_rules on public.profiles;
create trigger profiles_rules before insert or update on public.profiles for each row execute function public.profiles_rules();

-- sign-up: a username that breaks the rules (or is taken) no longer blocks account creation — the profile starts
-- without one and the app asks the user to pick one.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into public.profiles (id, username, created_at) values (new.id, nullif(lower(new.raw_user_meta_data->>'username'), ''), new.created_at)
    on conflict (id) do nothing;
  exception when others then
    insert into public.profiles (id, created_at) values (new.id, new.created_at) on conflict (id) do nothing;
  end;
  return new;
end $$;

-- =====================================================================================================
-- 2. new tables
-- =====================================================================================================
create table if not exists public.follows (
  follower uuid not null default auth.uid() references auth.users(id) on delete cascade,
  followee uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (follower, followee),
  check (follower <> followee)
);
create index if not exists follows_followee on public.follows (followee);

create table if not exists public.blocks (
  blocker uuid not null default auth.uid() references auth.users(id) on delete cascade,
  blocked uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker, blocked),
  check (blocker <> blocked)
);
create index if not exists blocks_blocked on public.blocks (blocked);

create table if not exists public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter uuid not null default auth.uid() references auth.users(id) on delete cascade,
  target_user uuid references auth.users(id) on delete set null,
  project_id text references public.projects(id) on delete set null,
  message_id uuid,
  reason text not null check (reason in ('spam', 'harassment', 'inappropriate', 'impersonation', 'other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'reviewed', 'closed')),
  created_at timestamptz not null default now(),
  check (target_user is not null or project_id is not null or message_id is not null)
);

alter table public.projects add column if not exists visibility text not null default 'private';
alter table public.projects add column if not exists updated_by uuid references auth.users(id) on delete set null;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'projects_visibility_chk') then
    alter table public.projects add constraint projects_visibility_chk check (visibility in ('private', 'public')); end if;
end $$;

create table if not exists public.project_collaborators (
  project_id text not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('editor', 'contributor', 'viewer')),
  added_by uuid references auth.users(id) on delete set null,
  via text not null default 'invite' check (via in ('invite', 'link', 'legacy')),
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists project_collaborators_user on public.project_collaborators (user_id);

-- invitations: extend the 1.3 project_shares table (email invites keep working; @username invites set invitee)
alter table public.project_shares alter column invitee_email drop not null;
alter table public.project_shares add column if not exists message text;
alter table public.project_shares add column if not exists invited_by uuid references auth.users(id) on delete set null;
alter table public.project_shares add column if not exists updated_at timestamptz not null default now();
alter table public.project_shares drop constraint if exists project_shares_role_check;
alter table public.project_shares add constraint project_shares_role_check check (role in ('viewer', 'contributor', 'editor'));
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'project_shares_message_len') then
    alter table public.project_shares add constraint project_shares_message_len check (message is null or char_length(message) <= 250); end if;
  if not exists (select 1 from pg_constraint where conname = 'project_shares_target_chk') then
    alter table public.project_shares add constraint project_shares_target_chk check (invitee_email is not null or invitee is not null); end if;
end $$;
create unique index if not exists project_shares_project_invitee on public.project_shares (project_id, invitee) where invitee is not null;
create index if not exists project_shares_invitee on public.project_shares (invitee);

create table if not exists public.project_invite_links (
  project_id text primary key references public.projects(id) on delete cascade,
  token text not null unique check (token ~ '^[A-Za-z0-9_-]{24,80}$'),
  role text not null default 'viewer' check (role in ('viewer', 'contributor', 'editor')),
  enabled boolean not null default true,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  actor uuid references auth.users(id) on delete set null,
  type text not null check (type in ('invite', 'invite_accepted', 'invite_declined', 'follow', 'project_update', 'role_changed', 'removed', 'left', 'joined')),
  project_id text references public.projects(id) on delete cascade,
  share_id uuid references public.project_shares(id) on delete cascade,
  body text check (body is null or char_length(body) <= 300),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user on public.notifications (user_id, created_at desc);

create table if not exists public.project_messages (
  id uuid primary key default gen_random_uuid(),
  project_id text not null references public.projects(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists project_messages_project on public.project_messages (project_id, created_at);

-- 1.3 accepted shares become collaborators (nothing else changes for them)
insert into public.project_collaborators (project_id, user_id, role, added_by, via, created_at)
  select s.project_id, s.invitee, s.role, s.owner, 'legacy', s.created_at from public.project_shares s
  where s.status = 'accepted' and s.invitee is not null
on conflict (project_id, user_id) do nothing;

-- =====================================================================================================
-- 3. helper functions (security definer so policies never recurse)
-- =====================================================================================================
create or replace function public.is_blocked_between(a uuid, b uuid) returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from blocks where (blocker = a and blocked = b) or (blocker = b and blocked = a));
$$;

create or replace function public.profile_visible_to(p_owner uuid, p_viewer uuid) returns boolean language sql stable security definer set search_path = public as $$
  select case
    when p_viewer is not null and p_owner = p_viewer then true
    when p_viewer is not null and public.is_blocked_between(p_owner, p_viewer) then false
    else coalesce((select case visibility when 'public' then true
                                          when 'followers' then exists (select 1 from follows where follower = p_viewer and followee = p_owner)
                                          else false end from profiles where id = p_owner), true)
  end;
$$;

create or replace function public.project_owner(p text) returns uuid language sql stable security definer set search_path = public as $$
  select owner from projects where id = p;
$$;

create or replace function public.project_role(p text, u uuid default auth.uid()) returns text language sql stable security definer set search_path = public as $$
  select case when exists (select 1 from projects where id = p and owner = u) then 'owner'
              else (select role from project_collaborators where project_id = p and user_id = u) end;
$$;

create or replace function public.is_project_member(p text) returns boolean language sql stable security definer set search_path = public as $$
  select public.project_role(p, auth.uid()) is not null;
$$;

-- 1.3 helpers, now backed by project_collaborators (+ public projects for reading)
create or replace function public.can_read_project(p text) returns boolean language sql stable security definer set search_path = public as $$
  select public.project_role(p, auth.uid()) is not null
      or exists (select 1 from projects where id = p and visibility = 'public' and public.profile_visible_to(owner, auth.uid()));
$$;
create or replace function public.can_edit_project(p text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.project_role(p, auth.uid()) in ('owner', 'editor', 'contributor'), false);
$$;

create or replace function public.can_invite_user(p_target uuid, p_inviter uuid default auth.uid()) returns boolean language sql stable security definer set search_path = public as $$
  select p_target is distinct from p_inviter
     and not public.is_blocked_between(p_target, p_inviter)
     and coalesce((select case invite_policy when 'everyone' then true
                                              when 'following' then exists (select 1 from follows where follower = p_target and followee = p_inviter)
                                              else false end from profiles where id = p_target), true);
$$;

-- internal: write a notification (not callable by clients)
create or replace function public.notify(p_user uuid, p_type text, p_project text default null, p_share uuid default null, p_body text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_user is null or p_user = auth.uid() then return; end if;
  insert into notifications (user_id, actor, type, project_id, share_id, body) values (p_user, auth.uid(), p_type, p_project, p_share, left(p_body, 300));
end $$;
revoke all on function public.notify(uuid, text, text, uuid, text) from public, anon, authenticated;

-- =====================================================================================================
-- 4. Row Level Security
-- =====================================================================================================
-- profiles: everyone may read profiles visible to them (search/profile pages go through the RPCs below, which never
-- return e-mail addresses — e-mail is not stored in profiles at all)
drop policy if exists "profiles: read visible" on public.profiles;
create policy "profiles: read visible" on public.profiles for select using (public.profile_visible_to(id, auth.uid()));

alter table public.follows enable row level security;
drop policy if exists "follows: read" on public.follows;
create policy "follows: read" on public.follows for select using (follower = auth.uid() or followee = auth.uid() or public.profile_visible_to(followee, auth.uid()));
drop policy if exists "follows: follow" on public.follows;
create policy "follows: follow" on public.follows for insert with check (follower = auth.uid() and not public.is_blocked_between(follower, followee));
drop policy if exists "follows: unfollow or remove follower" on public.follows;
create policy "follows: unfollow or remove follower" on public.follows for delete using (follower = auth.uid() or followee = auth.uid());

alter table public.blocks enable row level security;
drop policy if exists "blocks: own" on public.blocks;
create policy "blocks: own" on public.blocks for select using (blocker = auth.uid());
drop policy if exists "blocks: add" on public.blocks;
create policy "blocks: add" on public.blocks for insert with check (blocker = auth.uid());
drop policy if exists "blocks: remove" on public.blocks;
create policy "blocks: remove" on public.blocks for delete using (blocker = auth.uid());

-- reports are write-only for users; review them in the Supabase dashboard (service role)
alter table public.reports enable row level security;
drop policy if exists "reports: file" on public.reports;
create policy "reports: file" on public.reports for insert with check (reporter = auth.uid());
drop policy if exists "reports: read own" on public.reports;
create policy "reports: read own" on public.reports for select using (reporter = auth.uid());

-- projects: public ones are readable (read-only) by people allowed to see the owner's profile
drop policy if exists "projects: read" on public.projects;
create policy "projects: read" on public.projects for select using (public.can_read_project(id));

-- collaborators: members see each other; the owner changes roles / removes; anyone may leave.
-- There is deliberately NO insert policy: membership is created only by respond_to_invite() / join_project_via_link().
alter table public.project_collaborators enable row level security;
drop policy if exists "collab: members read" on public.project_collaborators;
create policy "collab: members read" on public.project_collaborators for select using (public.is_project_member(project_id));
drop policy if exists "collab: owner changes role" on public.project_collaborators;
create policy "collab: owner changes role" on public.project_collaborators for update using (public.owns_project(project_id)) with check (public.owns_project(project_id));
drop policy if exists "collab: owner removes or member leaves" on public.project_collaborators;
create policy "collab: owner removes or member leaves" on public.project_collaborators for delete using (public.owns_project(project_id) or user_id = auth.uid());

-- invitations: the owner reads/cancels; direct inserts are e-mail invites only (pending). @username invites must go
-- through invite_user_to_project(), which checks blocks and the invitee's "who can invite me" setting.
alter table public.project_shares enable row level security;
drop policy if exists "shares: owner manages" on public.project_shares;
drop policy if exists "shares: owner reads" on public.project_shares;
create policy "shares: owner reads" on public.project_shares for select using (owner = auth.uid() and public.owns_project(project_id));
drop policy if exists "shares: owner invites by email" on public.project_shares;
create policy "shares: owner invites by email" on public.project_shares for insert with check (owner = auth.uid() and public.owns_project(project_id) and invitee is null and status = 'pending' and invitee_email is not null);
drop policy if exists "shares: owner cancels" on public.project_shares;
create policy "shares: owner cancels" on public.project_shares for delete using (owner = auth.uid() and public.owns_project(project_id));
drop policy if exists "shares: invitee reads" on public.project_shares;
create policy "shares: invitee reads" on public.project_shares for select using (invitee = auth.uid() or (invitee is null and lower(invitee_email) = lower(auth.jwt()->>'email')));

alter table public.project_invite_links enable row level security;
drop policy if exists "links: owner manages" on public.project_invite_links;
create policy "links: owner manages" on public.project_invite_links for all using (public.owns_project(project_id)) with check (public.owns_project(project_id));

alter table public.notifications enable row level security;
drop policy if exists "notifications: own read" on public.notifications;
create policy "notifications: own read" on public.notifications for select using (user_id = auth.uid());
drop policy if exists "notifications: own mark read" on public.notifications;
create policy "notifications: own mark read" on public.notifications for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "notifications: own delete" on public.notifications;
create policy "notifications: own delete" on public.notifications for delete using (user_id = auth.uid());

alter table public.project_messages enable row level security;
drop policy if exists "messages: members read" on public.project_messages;
create policy "messages: members read" on public.project_messages for select using (public.is_project_member(project_id));
drop policy if exists "messages: members write" on public.project_messages;
create policy "messages: members write" on public.project_messages for insert with check (user_id = auth.uid() and public.is_project_member(project_id) and not public.is_blocked_between(auth.uid(), public.project_owner(project_id)));
drop policy if exists "messages: delete own (owner moderates)" on public.project_messages;
create policy "messages: delete own (owner moderates)" on public.project_messages for delete using (user_id = auth.uid() or public.owns_project(project_id));

-- =====================================================================================================
-- 5. triggers
-- =====================================================================================================
-- projects: only the owner changes visibility; contributors may only add tracks and change their own tracks
create or replace function public.projects_write_scope() returns trigger language plpgsql security definer set search_path = public as $$
declare
  r text := public.project_role(new.id, auth.uid());
  me text := auth.uid()::text;
  locked text[];
  ot jsonb; nt jsonb;
  skip text[] := array['tracks', 'clips', 'updated', 'created', 'cloud', 'folder', 'archived', 'loop', 'version'];
begin
  if auth.uid() is null then return new; end if;             -- service role / SQL editor
  new.updated_by := auth.uid();
  if r is distinct from 'owner' and new.visibility is distinct from old.visibility then
    raise exception 'Only the owner can change who can see this project' using errcode = '42501';
  end if;
  if r is distinct from 'contributor' then return new; end if;
  if new.name is distinct from old.name or (old.data - skip) is distinct from (new.data - skip) then
    raise exception 'Contributors can add tracks and edit their own tracks, not the project settings or master' using errcode = '42501';
  end if;
  select coalesce(array_agg(x->>'id'), '{}') into locked from jsonb_array_elements(coalesce(old.data->'tracks', '[]'::jsonb)) x
   where coalesce(x->>'createdBy', '') <> me;
  for ot in select x from jsonb_array_elements(coalesce(old.data->'tracks', '[]'::jsonb)) x where coalesce(x->>'createdBy', '') <> me loop
    nt := (select y from jsonb_array_elements(coalesce(new.data->'tracks', '[]'::jsonb)) y where y->>'id' = ot->>'id' limit 1);
    if nt is null or nt is distinct from ot then
      raise exception 'Contributors can only edit tracks they created ("%")', ot->>'name' using errcode = '42501';
    end if;
  end loop;
  if (select coalesce(jsonb_agg(c order by c->>'id'), '[]'::jsonb) from jsonb_array_elements(coalesce(old.data->'clips', '[]'::jsonb)) c where c->>'trackId' = any (locked))
     is distinct from
     (select coalesce(jsonb_agg(c order by c->>'id'), '[]'::jsonb) from jsonb_array_elements(coalesce(new.data->'clips', '[]'::jsonb)) c where c->>'trackId' = any (locked)) then
    raise exception 'Contributors can only edit clips on their own tracks' using errcode = '42501';
  end if;
  if exists (select 1 from jsonb_array_elements(coalesce(new.data->'tracks', '[]'::jsonb)) y where not (y->>'id' = any (locked)) and coalesce(y->>'createdBy', '') <> me) then
    raise exception 'New tracks must be created by you' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists projects_write_scope on public.projects;
create trigger projects_write_scope before update on public.projects for each row execute function public.projects_write_scope();

-- "project updated" notification to the other members (at most one unread per project every 30 minutes)
create or replace function public.projects_notify_update() returns trigger language plpgsql security definer set search_path = public as $$
declare m uuid;
begin
  if auth.uid() is null or new.data is not distinct from old.data then return null; end if;
  for m in select new.owner union select user_id from project_collaborators where project_id = new.id loop
    if m <> auth.uid() and not exists (select 1 from notifications where user_id = m and project_id = new.id and type = 'project_update' and read_at is null and created_at > now() - interval '30 minutes') then
      perform public.notify(m, 'project_update', new.id, null, new.name);
    end if;
  end loop;
  return null;
end $$;
drop trigger if exists projects_notify_update on public.projects;
create trigger projects_notify_update after update on public.projects for each row execute function public.projects_notify_update();

create or replace function public.follows_notify() returns trigger language plpgsql security definer set search_path = public as $$
begin perform public.notify(new.followee, 'follow'); return null; end $$;
drop trigger if exists follows_notify on public.follows;
create trigger follows_notify after insert on public.follows for each row execute function public.follows_notify();

-- blocking removes follows both ways and pending invitations between the two people
create or replace function public.blocks_apply() returns trigger language plpgsql security definer set search_path = public as $$
begin
  delete from follows where (follower = new.blocker and followee = new.blocked) or (follower = new.blocked and followee = new.blocker);
  delete from project_shares where status = 'pending' and ((owner = new.blocker and invitee = new.blocked) or (owner = new.blocked and invitee = new.blocker));
  return null;
end $$;
drop trigger if exists blocks_apply on public.blocks;
create trigger blocks_apply after insert on public.blocks for each row execute function public.blocks_apply();

create or replace function public.collab_changed() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    if new.role is distinct from old.role then perform public.notify(new.user_id, 'role_changed', new.project_id, null, new.role); end if;
    return null;
  end if;
  -- the whole project is being deleted (cascade): nothing to tell anyone
  if not exists (select 1 from projects where id = old.project_id) then return null; end if;
  -- removed by the owner, or left
  delete from project_shares where project_id = old.project_id and invitee = old.user_id;
  if auth.uid() = old.user_id then perform public.notify(public.project_owner(old.project_id), 'left', old.project_id);
  else perform public.notify(old.user_id, 'removed', old.project_id); end if;
  return null;
end $$;
drop trigger if exists collab_changed on public.project_collaborators;
create trigger collab_changed after update or delete on public.project_collaborators for each row execute function public.collab_changed();

-- 1.3 clients revoke an accepted share by deleting it: that removes the membership too
create or replace function public.shares_deleted() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.status = 'accepted' and old.invitee is not null then delete from project_collaborators where project_id = old.project_id and user_id = old.invitee; end if;
  return null;
end $$;
drop trigger if exists shares_deleted on public.project_shares;
create trigger shares_deleted after delete on public.project_shares for each row execute function public.shares_deleted();

-- =====================================================================================================
-- 6. RPCs used by the app
-- =====================================================================================================
create or replace function public.username_available(p_username text) returns boolean language sql stable security definer set search_path = public as $$
  select not exists (select 1 from profiles where lower(username) = lower(btrim(ltrim(btrim(p_username), '@')))
                       and id is distinct from auth.uid());
$$;

create or replace function public.get_profile(p_username text) returns json language plpgsql stable security definer set search_path = public as $$
declare p profiles; me uuid := auth.uid(); vis boolean;
begin
  select * into p from profiles where lower(username) = lower(ltrim(p_username, '@'));
  if not found then return null; end if;
  if me is not null and me <> p.id and public.is_blocked_between(me, p.id) then
    if exists (select 1 from blocks where blocker = me and blocked = p.id) then
      return json_build_object('id', p.id, 'username', p.username, 'blocked_by_me', true, 'visible', false, 'is_self', false);
    end if;
    return null;
  end if;
  vis := public.profile_visible_to(p.id, me);
  return json_build_object(
    'id', p.id, 'username', p.username, 'display_name', p.display_name, 'avatar_url', p.avatar_url,
    'bio', case when vis then p.bio end, 'created_at', case when vis then p.created_at end,
    'visibility', p.visibility, 'visible', vis, 'is_self', coalesce(me = p.id, false), 'blocked_by_me', false,
    'followers', (select count(*) from follows where followee = p.id),
    'following', (select count(*) from follows where follower = p.id),
    'i_follow', coalesce(exists (select 1 from follows where follower = me and followee = p.id), false),
    'follows_me', coalesce(exists (select 1 from follows where follower = p.id and followee = me), false),
    'can_invite', coalesce(me is not null and me <> p.id and public.can_invite_user(p.id, me), false));
end $$;

create or replace function public.search_profiles(q text, lim int default 20, off int default 0)
returns table (id uuid, username text, display_name text, avatar_url text, bio text, i_follow boolean, can_invite boolean)
language sql stable security definer set search_path = public as $$
  with s as (select lower(btrim(ltrim(btrim(coalesce(q, '')), '@'))) as t)
  select p.id, p.username, p.display_name, p.avatar_url,
         case when public.profile_visible_to(p.id, auth.uid()) then left(p.bio, 140) end,
         exists (select 1 from follows f where f.follower = auth.uid() and f.followee = p.id),
         public.can_invite_user(p.id, auth.uid())
    from profiles p, s
   where auth.uid() is not null and char_length(s.t) >= 1 and p.username is not null
     and (p.visibility <> 'private' or p.id = auth.uid())
     and not public.is_blocked_between(p.id, auth.uid())
     and (position(s.t in lower(p.username)) > 0 or position(s.t in lower(coalesce(p.display_name, ''))) > 0)
   order by (lower(p.username) = s.t) desc, (left(lower(p.username), char_length(s.t)) = s.t) desc, lower(p.username)
   limit least(greatest(lim, 1), 50) offset greatest(off, 0);
$$;

create or replace function public.list_follows(p_user uuid, p_kind text, lim int default 50, off int default 0)
returns table (id uuid, username text, display_name text, avatar_url text, i_follow boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.username, p.display_name, p.avatar_url, exists (select 1 from follows x where x.follower = auth.uid() and x.followee = p.id)
    from follows f join profiles p on p.id = case when p_kind = 'followers' then f.follower else f.followee end
   where public.profile_visible_to(p_user, auth.uid())
     and ((p_kind = 'followers' and f.followee = p_user) or (p_kind = 'following' and f.follower = p_user))
     and not public.is_blocked_between(p.id, auth.uid())
   order by f.created_at desc
   limit least(greatest(lim, 1), 100) offset greatest(off, 0);
$$;

-- public projects on a profile: the user's own public projects + public projects they collaborate on
create or replace function public.profile_projects(p_user uuid)
returns table (id text, name text, updated_at timestamptz, owner uuid, owner_username text, kind text)
language sql stable security definer set search_path = public as $$
  select pr.id, pr.name, pr.updated_at, pr.owner, op.username, case when pr.owner = p_user then 'own' else 'collab' end
    from projects pr left join profiles op on op.id = pr.owner
   where public.profile_visible_to(p_user, auth.uid()) and pr.visibility = 'public'
     and public.profile_visible_to(pr.owner, auth.uid())
     and (pr.owner = p_user or exists (select 1 from project_collaborators c where c.project_id = pr.id and c.user_id = p_user))
   order by pr.updated_at desc limit 100;
$$;

-- projects shared with me (I'm a collaborator), with my role
create or replace function public.my_shared_projects()
returns table (id text, name text, owner uuid, owner_username text, role text, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select pr.id, pr.name, pr.owner, op.username, c.role, pr.updated_at
    from project_collaborators c join projects pr on pr.id = c.project_id left join profiles op on op.id = pr.owner
   where c.user_id = auth.uid() order by pr.updated_at desc;
$$;

-- members of a project (owner first) — only for members
create or replace function public.project_members(p text)
returns table (user_id uuid, username text, display_name text, avatar_url text, role text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select pr.owner, op.username, op.display_name, op.avatar_url, 'owner'::text, null::timestamptz
    from projects pr left join profiles op on op.id = pr.owner
   where pr.id = p and public.is_project_member(p)
  union all
  select c.user_id, cp.username, cp.display_name, cp.avatar_url, c.role, c.created_at
    from project_collaborators c left join profiles cp on cp.id = c.user_id
   where c.project_id = p and public.is_project_member(p);
$$;

-- invitations I received (pending), with project + inviter names
create or replace function public.my_invitations()
returns table (id uuid, project_id text, project_name text, role text, message text, inviter uuid, inviter_username text, inviter_display_name text, inviter_avatar text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.id, s.project_id, pr.name, s.role, s.message, s.owner, ip.username, ip.display_name, ip.avatar_url, s.created_at
    from project_shares s join projects pr on pr.id = s.project_id left join profiles ip on ip.id = s.owner
   where s.status = 'pending' and (s.invitee = auth.uid() or (s.invitee is null and lower(s.invitee_email) = lower(auth.jwt()->>'email')))
     and not public.is_blocked_between(s.owner, auth.uid())
   order by s.created_at desc;
$$;

-- invitations the owner sent for a project, with invitee names (e-mail shown only for e-mail invites, to the owner)
create or replace function public.project_invitations(p text)
returns table (id uuid, invitee uuid, invitee_email text, username text, display_name text, avatar_url text, role text, status text, message text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select s.id, s.invitee, case when s.invitee is null then s.invitee_email end, ip.username, ip.display_name, ip.avatar_url, s.role, s.status, s.message, s.updated_at
    from project_shares s left join profiles ip on ip.id = s.invitee
   where s.project_id = p and public.owns_project(p) and s.status <> 'accepted'
   order by s.updated_at desc;
$$;

create or replace function public.invite_project_name(s uuid) returns text language sql stable security definer set search_path = public as $$
  select p.name from project_shares x join projects p on p.id = x.project_id
   where x.id = s and (x.invitee = auth.uid() or lower(x.invitee_email) = lower(auth.jwt()->>'email'));
$$;

-- invite (or re-send to) an @username
create or replace function public.invite_user_to_project(p_project text, p_user uuid, p_role text default 'editor', p_message text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_name text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if not public.owns_project(p_project) then raise exception 'Only the project owner can invite people' using errcode = '42501'; end if;
  if p_role not in ('editor', 'contributor', 'viewer') then raise exception 'Unknown role %', p_role using errcode = '22023'; end if;
  if p_user = auth.uid() then raise exception 'You already own this project' using errcode = '22023'; end if;
  if not exists (select 1 from profiles where id = p_user) then raise exception 'User not found' using errcode = 'P0002'; end if;
  if exists (select 1 from project_collaborators where project_id = p_project and user_id = p_user) then raise exception 'Already a collaborator' using errcode = '23505'; end if;
  if not public.can_invite_user(p_user, auth.uid()) then raise exception 'This person isn''t accepting invitations from you' using errcode = '42501'; end if;
  if (select count(*) from project_shares where owner = auth.uid() and updated_at > now() - interval '1 hour') > 100 then raise exception 'Too many invitations — try again later' using errcode = '54000'; end if;
  insert into project_shares (project_id, owner, invitee, invitee_email, role, status, message, invited_by, created_at, updated_at)
  values (p_project, auth.uid(), p_user, null, p_role, 'pending', nullif(left(btrim(coalesce(p_message, '')), 250), ''), auth.uid(), now(), now())
  on conflict (project_id, invitee) where invitee is not null
  do update set role = excluded.role, status = 'pending', message = excluded.message, invited_by = excluded.invited_by, updated_at = now()
  returning id into v_id;
  delete from notifications where share_id = v_id;            -- a re-send replaces the earlier notification
  select name into v_name from projects where id = p_project;
  perform public.notify(p_user, 'invite', p_project, v_id, v_name);
  return v_id;
end $$;

-- accept / decline (1.3 signature kept). Access is granted ONLY here (or by an owner-enabled invite link).
create or replace function public.respond_to_invite(p_share uuid, p_accept boolean) returns void language plpgsql security definer set search_path = public as $$
declare s project_shares; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into s from project_shares where id = p_share and status = 'pending' for update;
  if not found then raise exception 'Invitation not found'; end if;
  if s.invitee is not null then
    if s.invitee <> auth.uid() then raise exception 'Invitation not found'; end if;
  else
    if s.invitee_email is null or lower(s.invitee_email) <> v_email then raise exception 'Invitation not found'; end if;
    if coalesce((select email_confirmed_at is not null from auth.users where id = auth.uid()), false) = false then raise exception 'Verify your email address first'; end if;
  end if;
  if public.is_blocked_between(auth.uid(), s.owner) then raise exception 'Invitation not found'; end if;
  delete from project_shares where project_id = s.project_id and invitee = auth.uid() and id <> s.id;
  update project_shares set status = case when p_accept then 'accepted' else 'declined' end, invitee = auth.uid(), updated_at = now() where id = s.id;
  if p_accept then
    insert into project_collaborators (project_id, user_id, role, added_by, via) values (s.project_id, auth.uid(), s.role, s.owner, 'invite')
    on conflict (project_id, user_id) do update set role = excluded.role;
  end if;
  update notifications set read_at = coalesce(read_at, now()) where share_id = s.id and user_id = auth.uid();
  perform public.notify(s.owner, case when p_accept then 'invite_accepted' else 'invite_declined' end, s.project_id, null, (select name from projects where id = s.project_id));
end $$;

-- invite links
create or replace function public.invite_link_info(p_token text) returns json language sql stable security definer set search_path = public as $$
  select json_build_object('project_id', l.project_id, 'project_name', pr.name, 'role', l.role, 'owner_username', op.username,
                           'already_member', public.project_role(l.project_id, auth.uid()) is not null)
    from project_invite_links l join projects pr on pr.id = l.project_id left join profiles op on op.id = pr.owner
   where l.token = p_token and l.enabled and auth.uid() is not null and not public.is_blocked_between(pr.owner, auth.uid());
$$;

create or replace function public.join_project_via_link(p_token text) returns json language plpgsql security definer set search_path = public as $$
declare l project_invite_links; v_owner uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into l from project_invite_links where token = p_token and enabled;
  if not found then raise exception 'This invite link is disabled or no longer exists'; end if;
  v_owner := public.project_owner(l.project_id);
  if v_owner = auth.uid() then return json_build_object('project_id', l.project_id, 'role', 'owner'); end if;
  if public.is_blocked_between(v_owner, auth.uid()) then raise exception 'This invite link is disabled or no longer exists'; end if;
  insert into project_collaborators (project_id, user_id, role, added_by, via) values (l.project_id, auth.uid(), l.role, v_owner, 'link')
  on conflict (project_id, user_id) do nothing;
  if found then perform public.notify(v_owner, 'joined', l.project_id, null, (select name from projects where id = l.project_id)); end if;
  return json_build_object('project_id', l.project_id, 'role', public.project_role(l.project_id, auth.uid()));
end $$;

-- =====================================================================================================
-- 7. Realtime (notifications + project chat). Presence needs no table.
-- =====================================================================================================
do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'notifications') then
      alter publication supabase_realtime add table public.notifications;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'project_messages') then
      alter publication supabase_realtime add table public.project_messages;
    end if;
  else
    raise warning 'Publication supabase_realtime not found: the app will poll for notifications and messages instead of receiving them live.';
  end if;
end $$;

-- =====================================================================================================
-- LumaLab 1.6.5 — verified profiles (same as supabase/migrations/20261224120000_v165_verified.sql)
-- =====================================================================================================
-- LumaLab Studio 1.6.5 — verified profiles (blue check). Additive and safe to re-run (idempotent).
-- Apply: Supabase dashboard -> SQL editor -> paste this whole file -> Run   (or: supabase db push / psql -f this file)
--
--  * profiles.verified (boolean, default false) + profiles.verified_at (timestamptz)
--  * App users can NOT set these on themselves: a BEFORE INSERT/UPDATE trigger refuses any change made by the
--    PostgREST roles (anon / authenticated). Only the service role, the SQL editor (postgres) or the admin RPC below
--    (security definer, checks public.app_admins) can change them. A table-level UPDATE grant cannot be narrowed per
--    column in Postgres, so the trigger is the guard.
--  * public.app_admins: who may verify people from inside the app. RLS on, no policies = nobody can read or write it
--    through the API; manage it in the SQL editor:  insert into public.app_admins (user_id) values ('<auth user id>');
--  * RPCs: set_profile_verified(user, bool) [admins only], verified_users(uuid[]) [public: which of these are
--    verified], am_i_app_admin().
--  * Marks the LumaLab owner's account (auth e-mail jomarjohn00@gmail.com) as verified — no-op if it doesn't exist yet;
--    re-run this file after that account signs up.

alter table public.profiles add column if not exists verified boolean not null default false;
alter table public.profiles add column if not exists verified_at timestamptz;

create table if not exists public.app_admins (
  user_id uuid primary key references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.app_admins enable row level security;
revoke all on public.app_admins from anon, authenticated;

create or replace function public.is_app_admin(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and exists (select 1 from app_admins where user_id = u);
$$;
revoke all on function public.is_app_admin(uuid) from public, anon, authenticated;
create or replace function public.am_i_app_admin() returns boolean
language sql stable security definer set search_path = public as $$ select public.is_app_admin(auth.uid()); $$;

-- the guard: app users (anon/authenticated) cannot create a verified profile or change verified / verified_at
create or replace function public.profiles_protect_verified() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.verified := false; new.verified_at := null;
    elsif new.verified is distinct from old.verified or new.verified_at is distinct from old.verified_at then
      raise exception 'Only a LumaLab admin can change the verified badge' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_protect_verified on public.profiles;
create trigger profiles_protect_verified before insert or update on public.profiles
  for each row execute function public.profiles_protect_verified();

-- admin action (used by the in-app admin toggle on profile pages)
create or replace function public.set_profile_verified(p_user uuid, p_verified boolean) returns json
language plpgsql security definer set search_path = public as $$
declare r profiles;
begin
  if not public.is_app_admin(auth.uid()) then raise exception 'Only a LumaLab admin can verify profiles' using errcode = '42501'; end if;
  update profiles set verified = coalesce(p_verified, false),
                      verified_at = case when coalesce(p_verified, false) then coalesce(verified_at, now()) else null end
   where id = p_user returning * into r;
  if not found then raise exception 'Profile not found'; end if;
  return json_build_object('id', r.id, 'username', r.username, 'verified', r.verified, 'verified_at', r.verified_at);
end $$;
revoke all on function public.set_profile_verified(uuid, boolean) from public, anon;
grant execute on function public.set_profile_verified(uuid, boolean) to authenticated;

-- the badge is public information: which of these users are verified (works for every list the app shows,
-- including collaborators whose profile is otherwise private)
create or replace function public.verified_users(p_ids uuid[]) returns table (id uuid)
language sql stable security definer set search_path = public as $$
  select p.id from profiles p where p.id = any (coalesce(p_ids, '{}')) and p.verified limit 500;
$$;
grant execute on function public.verified_users(uuid[]) to anon, authenticated;

create index if not exists profiles_verified_idx on public.profiles (id) where verified;

-- the LumaLab owner's account
update public.profiles p set verified = true, verified_at = coalesce(p.verified_at, now())
  from auth.users u
 where u.id = p.id and lower(u.email) = 'jomarjohn00@gmail.com' and not p.verified;

-- =====================================================================================================
-- LumaLab 1.6.8 — artist profiles (same as supabase/migrations/20261225120000_v168_profiles.sql)
-- =====================================================================================================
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

-- =====================================================================================================
-- LumaLab 1.6.9 — Studio-only publishing + Home music feed (same as supabase/migrations/20261226120000_v169_releases.sql)
-- =====================================================================================================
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

-- ================================ 1.7.0 ================================
-- LumaLab Studio 1.7.0 — storage fix for profile pictures, covers and release artwork (ADDITIVE, safe to re-run).
-- Run after the 1.6.9 migration (supabase/schema.sql includes it).
--
-- Why: uploads to the public "avatars" bucket used `upsert: true`. Supabase Storage then writes with
-- INSERT … ON CONFLICT DO UPDATE … RETURNING, which Row Level Security only allows when the user also has SELECT (and
-- UPDATE) rights on the object. The bucket had INSERT / UPDATE / DELETE policies for the owner's folder but no SELECT
-- policy, so every picture upload failed with "new row violates row-level security policy" ("You don't have permission
-- to do that" in the app). LumaLab 1.7.0 uploads with a plain INSERT (always a new file name), which works without this
-- file; this migration adds the missing owner SELECT policy so older app versions (and any upsert) work too.
-- Nothing else changes: files are still only writable in the owner's own folder (<user id>/…), and the bucket stays
-- public for reading through its public URLs.

drop policy if exists "avatars: read own" on storage.objects;
create policy "avatars: read own" on storage.objects for select
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- the update policy also states its WITH CHECK, so a file can't be moved into someone else's folder by an update
drop policy if exists "avatars: update own" on storage.objects;
create policy "avatars: update own" on storage.objects for update
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- ================================ 1.7.1 ================================
-- (same as supabase/migrations/20261228120000_v171_custom_fx.sql)
-- LumaLab Studio 1.7.1 — My FX cloud sync + appearance on the profile. Re-runnable (idempotent).
--  * custom_fx: one row per custom effect (owner only, RLS). def = the effect chain + identity (name, description, category,
--    creator, dates) without the artwork bytes; artwork_url = public URL of the cover in the "fx-artwork" bucket.
--    deleted = tombstone so a delete on one device reaches the others.
--  * storage bucket "fx-artwork" (public read, 1 MB, JPEG/PNG/WebP); each user writes only inside <uid>/.
--  * profiles.appearance: { accent: '#rrggbb', theme: 'amoled'|'midnight'|'dark'|'light' }.
create table if not exists public.custom_fx (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{3,64}$'),
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  name text not null check (char_length(name) between 1 and 40),
  category text not null default 'Other' check (char_length(category) <= 40),
  def jsonb not null default '{}'::jsonb check (pg_column_size(def) < 200000),
  artwork_url text check (artwork_url is null or artwork_url ~ '^https://'),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists custom_fx_user on public.custom_fx (user_id, updated_at desc);
alter table public.custom_fx enable row level security;
drop policy if exists "custom_fx: read own" on public.custom_fx;
create policy "custom_fx: read own" on public.custom_fx for select using (user_id = auth.uid());
drop policy if exists "custom_fx: insert own" on public.custom_fx;
create policy "custom_fx: insert own" on public.custom_fx for insert with check (user_id = auth.uid());
drop policy if exists "custom_fx: update own" on public.custom_fx;
create policy "custom_fx: update own" on public.custom_fx for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "custom_fx: delete own" on public.custom_fx;
create policy "custom_fx: delete own" on public.custom_fx for delete using (user_id = auth.uid());
grant select, insert, update, delete on public.custom_fx to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('fx-artwork', 'fx-artwork', true, 1048576, array['image/jpeg','image/png','image/webp']) on conflict (id) do nothing;
drop policy if exists "fx-artwork: read" on storage.objects;
create policy "fx-artwork: read" on storage.objects for select using (bucket_id = 'fx-artwork');
drop policy if exists "fx-artwork: write own" on storage.objects;
create policy "fx-artwork: write own" on storage.objects for insert with check (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fx-artwork: update own" on storage.objects;
create policy "fx-artwork: update own" on storage.objects for update using (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fx-artwork: delete own" on storage.objects;
create policy "fx-artwork: delete own" on storage.objects for delete using (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);

alter table public.profiles add column if not exists appearance jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_appearance_shape') then
    alter table public.profiles add constraint profiles_appearance_shape check (appearance is null or (jsonb_typeof(appearance) = 'object' and pg_column_size(appearance) < 400));
  end if;
end $$;

-- =====================================================================================================
-- 1.7.3 (same as supabase/migrations/20261229120000_v173_badges_bugs.sql)
-- =====================================================================================================
-- LumaLab Studio 1.7.3 — badge offers (accept / decline), badge applications and stored bug reports.
-- Additive and safe to re-run (idempotent). Needs the 1.5.0, 1.6.5 and 1.6.8 migrations first (supabase/schema.sql has all).
-- Apply: Supabase dashboard -> SQL editor -> paste this whole file -> Run   (or: supabase db push / psql -f this file)
--
--  * badges: new catalogue entries 'verified' (Verified) and 'platform_authority' (Platform Authority).
--  * user_badges.status gains 'pending' (offered, waiting for the recipient) and 'declined'. Only 'active' badges show on
--    profiles (badges_of / badge_info already filter on 'active'), so a badge appears only after the recipient accepts.
--  * give_badge(username, badge, note): the founder / LumaLab admins offer a badge to any user BY USERNAME; the user gets
--    a 'badge_offer' notification and answers with respond_badge(badge, accept) — the giver gets a 'badge_reply'.
--  * badge_applications: users apply for Verified, Beta Tester, Community or Platform Authority (reason, specialty,
--    portfolio links); admins see badge_application_queue() and decide with review_badge_application(id, approve, note);
--    the applicant gets a 'badge_application' notification (approved badges are active at once — they asked for them).
--  * bug_reports: what the in-app "Report a bug" form sends (insert-only for app users, readable by admins only).
--  * notifications.type: + 'badge_offer', 'badge_reply', 'badge_application'.

-- 1. catalogue -----------------------------------------------------------------------------------------------------
insert into public.badges (key, name, category, color, description, sort) values
 ('verified', 'Verified', 'verified', '#1d9bf0', 'Identity confirmed by LumaLab', 9),
 ('platform_authority', 'Platform Authority', 'verified', '#f59e0b', 'A recognised authority in the LumaLab community', 17)
on conflict (key) do update set name = excluded.name, category = excluded.category, color = excluded.color, description = excluded.description, sort = excluded.sort;

-- 2. offers: pending / declined -------------------------------------------------------------------------------------
alter table public.user_badges drop constraint if exists user_badges_status_check;
alter table public.user_badges add constraint user_badges_status_check check (status in ('active', 'revoked', 'pending', 'declined'));
alter table public.user_badges add column if not exists responded_at timestamptz;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in ('invite', 'invite_accepted', 'invite_declined', 'follow',
  'project_update', 'role_changed', 'removed', 'left', 'joined', 'follow_request', 'follow_accepted', 'badge', 'verification',
  'release_like', 'release_comment', 'comment_reply', 'badge_offer', 'badge_reply', 'badge_application'));

-- who may give badges: the owner (founder) and LumaLab administrators, or anyone holding the active Founder badge
create or replace function public.can_issue_badges(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and (public.is_app_admin(u) or exists (select 1 from user_badges where user_id = u and badge = 'founder' and status = 'active'));
$$;
grant execute on function public.can_issue_badges(uuid) to authenticated;

create or replace function public.give_badge(p_username text, p_badge text, p_note text default null) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); target uuid; cat text; cur text; bname text;
begin
  if not public.can_issue_badges(me) then raise exception 'Only the LumaLab founder or an administrator can give badges' using errcode = '42501'; end if;
  select category, name into cat, bname from badges where key = p_badge;
  if cat is null then raise exception 'Unknown badge' using errcode = '22023'; end if;
  if p_badge = 'founder' then raise exception 'The Founder badge belongs to the LumaLab owner only' using errcode = '42501'; end if;
  if cat = 'authority' then raise exception 'Administrators, moderators and staff are appointed from the profile page' using errcode = '22023'; end if;
  select id into target from profiles where lower(username) = lower(ltrim(btrim(coalesce(p_username, '')), '@'));
  if target is null then raise exception 'No LumaLab user with that username' using errcode = '22023'; end if;
  select status into cur from user_badges where user_id = target and badge = p_badge;
  if cur = 'active' then return json_build_object('status', 'already', 'user_id', target); end if;
  insert into user_badges (user_id, badge, issued_by, issued_at, status, note, responded_at) values (target, p_badge, me, now(), 'pending', left(p_note, 200), null)
  on conflict (user_id, badge) do update set issued_by = excluded.issued_by, issued_at = now(), status = 'pending', note = excluded.note, responded_at = null;
  perform public.notify(target, 'badge_offer', null, null, p_badge || ':' || bname);
  return json_build_object('status', 'pending', 'user_id', target);
end $$;
revoke all on function public.give_badge(text, text, text) from public, anon;
grant execute on function public.give_badge(text, text, text) to authenticated;

create or replace function public.respond_badge(p_badge text, p_accept boolean) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); r user_badges; st text := case when coalesce(p_accept, false) then 'active' else 'declined' end;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  update user_badges set status = st, responded_at = now() where user_id = me and badge = p_badge and status = 'pending' returning * into r;
  if not found then raise exception 'No pending badge to answer' using errcode = '22023'; end if;
  if r.issued_by is not null then perform public.notify(r.issued_by, 'badge_reply', null, null, case when st = 'active' then 'accepted' else 'declined' end || ':' || p_badge); end if;
  return st;
end $$;
revoke all on function public.respond_badge(text, boolean) from public, anon;
grant execute on function public.respond_badge(text, boolean) to authenticated;

-- my offers waiting for an answer (also readable straight from user_badges: own rows are visible)
create or replace function public.my_badge_offers() returns table (badge text, name text, color text, category text, description text, note text, issued_at timestamptz, issuer text)
language sql stable security definer set search_path = public as $$
  select ub.badge, b.name, b.color, b.category, b.description, ub.note, ub.issued_at,
         coalesce((select username from profiles where id = ub.issued_by), 'LumaLab')
    from user_badges ub join badges b on b.key = ub.badge
   where ub.user_id = auth.uid() and ub.status = 'pending' order by ub.issued_at desc limit 50;
$$;
grant execute on function public.my_badge_offers() to authenticated;

-- 3. applications ---------------------------------------------------------------------------------------------------
create table if not exists public.badge_applications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  badge text not null check (badge in ('verified', 'beta_tester', 'community_contributor', 'platform_authority')),
  specialty text check (specialty is null or specialty in ('producer', 'singer', 'rapper', 'engineer', 'songwriter', 'beatmaker', 'musician', 'dj', 'other')),
  specialty_text text check (specialty_text is null or char_length(specialty_text) <= 120),
  reason text not null check (char_length(btrim(reason)) between 3 and 1000),
  portfolio_links text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  reviewer uuid references auth.users(id) on delete set null,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  reviewed_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists badge_applications_open on public.badge_applications (user_id, badge) where status = 'pending';
create index if not exists badge_applications_status on public.badge_applications (status, created_at);
alter table public.badge_applications enable row level security;
drop policy if exists "badge_applications: read" on public.badge_applications;
create policy "badge_applications: read" on public.badge_applications for select using (user_id = auth.uid() or public.can_issue_badges(auth.uid()));
drop policy if exists "badge_applications: apply" on public.badge_applications;
create policy "badge_applications: apply" on public.badge_applications for insert with check (user_id = auth.uid());
drop policy if exists "badge_applications: withdraw" on public.badge_applications;
create policy "badge_applications: withdraw" on public.badge_applications for delete using (user_id = auth.uid() and status = 'pending');
revoke update on public.badge_applications from anon, authenticated;

create or replace function public.badge_application_rules() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then
    new.status := 'pending'; new.reviewer := null; new.review_note := null; new.reviewed_at := null; new.created_at := now();
  end if;
  if cardinality(new.portfolio_links) > 6 or exists (select 1 from unnest(new.portfolio_links) l where l !~ '^https?://[^\s<>"]+$' or char_length(l) > 300) then
    raise exception 'Portfolio links must be web links (up to 6)' using errcode = '22023'; end if;
  if new.badge = 'beta_tester' then
    if char_length(btrim(new.reason)) > 300 then raise exception 'Keep the Beta Tester reason short (300 characters)' using errcode = '22023'; end if;
  else
    if char_length(btrim(new.reason)) < 10 then raise exception 'Tell us a little more (at least 10 characters)' using errcode = '22023'; end if;
    if new.badge in ('verified', 'platform_authority') and (new.specialty is null or cardinality(new.portfolio_links) = 0) then
      raise exception 'Pick your specialty and add at least one portfolio link' using errcode = '22023'; end if;
  end if;
  if exists (select 1 from user_badges where user_id = new.user_id and badge = new.badge and status = 'active') then
    raise exception 'You already have this badge' using errcode = '22023'; end if;
  return new;
end $$;
drop trigger if exists badge_application_rules on public.badge_applications;
create trigger badge_application_rules before insert on public.badge_applications for each row execute function public.badge_application_rules();

create or replace function public.review_badge_application(p_id uuid, p_approve boolean, p_note text default null) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); r badge_applications; st text := case when coalesce(p_approve, false) then 'approved' else 'declined' end;
begin
  if not public.can_issue_badges(me) then raise exception 'Only the LumaLab founder or an administrator can review badge requests' using errcode = '42501'; end if;
  update badge_applications set status = st, reviewer = me, review_note = left(p_note, 500), reviewed_at = now()
   where id = p_id and status = 'pending' returning * into r;
  if not found then raise exception 'Request not found or already decided' using errcode = '22023'; end if;
  if st = 'approved' then
    insert into user_badges (user_id, badge, issued_by, issued_at, status, note, responded_at) values (r.user_id, r.badge, me, now(), 'active', 'Application approved', now())
    on conflict (user_id, badge) do update set issued_by = excluded.issued_by, issued_at = now(), status = 'active', note = excluded.note, responded_at = now();
  end if;
  perform public.notify(r.user_id, 'badge_application', null, null, st || ':' || r.badge);
  return json_build_object('id', r.id, 'status', st);
end $$;
revoke all on function public.review_badge_application(uuid, boolean, text) from public, anon;
grant execute on function public.review_badge_application(uuid, boolean, text) to authenticated;

create or replace function public.badge_application_queue(p_status text default 'pending')
returns table (id uuid, user_id uuid, username text, display_name text, avatar_url text, badge text, specialty text, specialty_text text,
               reason text, portfolio_links text[], status text, review_note text, created_at timestamptz)
language sql stable security definer set search_path = public as $$
  select a.id, a.user_id, p.username, p.display_name, p.avatar_url, a.badge, a.specialty, a.specialty_text, a.reason, a.portfolio_links,
         a.status, a.review_note, a.created_at
    from badge_applications a join profiles p on p.id = a.user_id
   where public.can_issue_badges(auth.uid()) and (p_status is null or a.status = p_status)
   order by (a.status = 'pending') desc, a.created_at limit 200;
$$;
grant execute on function public.badge_application_queue(text) to authenticated;

-- 4. bug reports ----------------------------------------------------------------------------------------------------
-- 1.7.5: an unreleased 1.7.0 draft created a different public.bug_reports (description/category/jsonb device) on some
-- databases. If that draft table is there and EMPTY, replace it with the table below; a non-empty draft is renamed
-- (kept) so nothing is lost.
do $$ begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bug_reports' and column_name = 'description')
     and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'bug_reports' and column_name = 'message') then
    if (select count(*) from public.bug_reports) = 0 then drop table public.bug_reports cascade;
    else alter table public.bug_reports rename to bug_reports_v170_draft; end if;
  end if;
end $$;
create table if not exists public.bug_reports (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  message text not null check (char_length(btrim(message)) between 1 and 4000),
  steps text check (steps is null or char_length(steps) <= 2000),
  error_log text check (error_log is null or char_length(error_log) <= 6000),
  contact_email text check (contact_email is null or char_length(contact_email) <= 120),
  app_version text check (app_version is null or char_length(app_version) <= 60),
  platform text check (platform is null or char_length(platform) <= 120),
  device text check (device is null or char_length(device) <= 200),
  info jsonb not null default '{}'::jsonb check (pg_column_size(info) <= 8000),
  has_screenshot boolean not null default false,
  emailed boolean not null default false,
  status text not null default 'new' check (status in ('new', 'seen', 'fixed', 'wontfix')),
  created_at timestamptz not null default now()
);
create index if not exists bug_reports_created on public.bug_reports (created_at desc);
alter table public.bug_reports enable row level security;
drop policy if exists "bug_reports: send" on public.bug_reports;
create policy "bug_reports: send" on public.bug_reports for insert to anon, authenticated with check (user_id is null or user_id = auth.uid());
drop policy if exists "bug_reports: admins read" on public.bug_reports;
create policy "bug_reports: admins read" on public.bug_reports for select using (public.is_app_admin(auth.uid()));
drop policy if exists "bug_reports: admins update" on public.bug_reports;
create policy "bug_reports: admins update" on public.bug_reports for update using (public.is_app_admin(auth.uid()));
grant insert on public.bug_reports to anon, authenticated;
grant select, update on public.bug_reports to authenticated;
create or replace function public.bug_reports_rules() returns trigger language plpgsql set search_path = public as $$
begin
  if current_user in ('anon', 'authenticated') then new.status := 'new'; new.created_at := now(); end if;
  return new;
end $$;
drop trigger if exists bug_reports_rules on public.bug_reports;
create trigger bug_reports_rules before insert on public.bug_reports for each row execute function public.bug_reports_rules();


-- 1.7.5 (same as supabase/migrations/20261230120000_v175_collab_presets.sql)
-- LumaLab Studio 1.7.5 — cloud save / collaboration permission fix, invite answers, FX presets with a name and a photo.
-- Additive and safe to re-run (idempotent). Needs the earlier migrations (supabase/schema.sql has all of them).
-- Apply: Supabase dashboard -> SQL editor -> paste this whole file -> Run   (or: supabase db push / psql -f this file)
--
-- 1. THE BUG behind "You don't have permission to do that" in Invite collaborators (and every first "Save to cloud"):
--    the app saves a project with  INSERT … ON CONFLICT (id) DO UPDATE  (supabase-js upsert). For that statement
--    PostgreSQL also checks the table's SELECT policy against the NEW row. "projects: read" was
--    can_read_project(id), a function that looks the row up IN the table — where a row that is still being inserted
--    isn't visible yet — so it returned false and every first save failed with "new row violates row-level security
--    policy for table projects". With no cloud row, owns_project() was false, so invitations, the invite link,
--    visibility, members and chat all failed for the owner too. Fix: the owner can always see their own rows.
--    The INSERT check also lets an editor's upsert of an EXISTING project through (a brand-new id has no editors, so
--    nobody can create a project in someone else's name); what an editor may change is still decided by the UPDATE
--    policy (can_edit_project) and the projects_write_scope / keep_owner triggers.
-- 2. respond_to_invite clears the invitation notification (deleted, not just marked read) for Accept and Decline, and an
--    answered invitation can't be answered twice.
-- 3. fx_presets: the user's own FX presets — name, photo, the effect chain and blend — synced across devices.
--    Owner-only writes (RLS); readable by the owner (and by everyone only if the owner marks it public). Photos go to
--    the public "preset-art" bucket inside <user id>/… (only the owner can write there).

-- 1 -----------------------------------------------------------------------------------------------------------------
drop policy if exists "projects: read" on public.projects;
create policy "projects: read" on public.projects for select using (owner = auth.uid() or public.can_read_project(id));
drop policy if exists "projects: insert own" on public.projects;
create policy "projects: insert own" on public.projects for insert with check (owner = auth.uid() or public.can_edit_project(id));

-- 2 -----------------------------------------------------------------------------------------------------------------
create or replace function public.respond_to_invite(p_share uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public as $$
declare s project_shares; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into s from project_shares where id = p_share for update;
  if not found then raise exception 'Invitation not found'; end if;
  if s.status <> 'pending' then
    -- already answered (e.g. a second tap, or another device): clear the notification and say so
    delete from notifications where share_id = s.id and user_id = auth.uid();
    raise exception 'You already answered this invitation' using errcode = '22023';
  end if;
  if s.invitee is not null then
    if s.invitee <> auth.uid() then raise exception 'Invitation not found'; end if;
  else
    if s.invitee_email is null or lower(s.invitee_email) <> v_email then raise exception 'Invitation not found'; end if;
    if coalesce((select email_confirmed_at is not null from auth.users where id = auth.uid()), false) = false then raise exception 'Verify your email address first'; end if;
  end if;
  if public.is_blocked_between(auth.uid(), s.owner) then raise exception 'Invitation not found'; end if;
  delete from project_shares where project_id = s.project_id and invitee = auth.uid() and id <> s.id;
  update project_shares set status = case when p_accept then 'accepted' else 'declined' end, invitee = auth.uid(), updated_at = now() where id = s.id;
  if p_accept then
    insert into project_collaborators (project_id, user_id, role, added_by, via) values (s.project_id, auth.uid(), s.role, s.owner, 'invite')
    on conflict (project_id, user_id) do update set role = excluded.role;
  end if;
  delete from notifications where share_id = s.id and user_id = auth.uid();   -- 1.7.5: the invite card disappears
  perform public.notify(s.owner, case when p_accept then 'invite_accepted' else 'invite_declined' end, s.project_id, null, (select name from projects where id = s.project_id));
end $$;
revoke all on function public.respond_to_invite(uuid, boolean) from public, anon;
grant execute on function public.respond_to_invite(uuid, boolean) to authenticated;

-- 3 -----------------------------------------------------------------------------------------------------------------
create table if not exists public.fx_presets (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{3,64}$'),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  category text not null default 'My Presets' check (char_length(category) <= 40),
  image_url text check (image_url is null or image_url ~ '^https://'),
  chain jsonb not null default '[]'::jsonb check (jsonb_typeof(chain) = 'array' and pg_column_size(chain) < 100000),
  blend real not null default 1 check (blend between 0 and 1),
  is_public boolean not null default false,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fx_presets_user on public.fx_presets (user_id, updated_at desc);
alter table public.fx_presets enable row level security;
drop policy if exists "fx_presets: read" on public.fx_presets;
create policy "fx_presets: read" on public.fx_presets for select using (user_id = auth.uid() or (is_public and not deleted));
drop policy if exists "fx_presets: insert own" on public.fx_presets;
create policy "fx_presets: insert own" on public.fx_presets for insert with check (user_id = auth.uid());
drop policy if exists "fx_presets: update own" on public.fx_presets;
create policy "fx_presets: update own" on public.fx_presets for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "fx_presets: delete own" on public.fx_presets;
create policy "fx_presets: delete own" on public.fx_presets for delete using (user_id = auth.uid());
grant select, insert, update, delete on public.fx_presets to authenticated;
grant select on public.fx_presets to anon;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('preset-art', 'preset-art', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "preset-art: read own" on storage.objects;
create policy "preset-art: read own" on storage.objects for select using (bucket_id = 'preset-art' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "preset-art: write own" on storage.objects;
create policy "preset-art: write own" on storage.objects for insert with check (bucket_id = 'preset-art' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "preset-art: update own" on storage.objects;
create policy "preset-art: update own" on storage.objects for update using (bucket_id = 'preset-art' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'preset-art' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "preset-art: delete own" on storage.objects;
create policy "preset-art: delete own" on storage.objects for delete using (bucket_id = 'preset-art' and (storage.foldername(name))[1] = auth.uid()::text);

-- fx-artwork (1.7.1) gets the same owner SELECT policy so upserts of a cover work as well
drop policy if exists "fx-artwork: read own" on storage.objects;
create policy "fx-artwork: read own" on storage.objects for select using (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);

-- =====================================================================================================
-- 1.7.6 — supabase/migrations/20261231120000_v176_cloud_sync.sql
-- =====================================================================================================
-- LumaLab Studio 1.7.6 — safer cloud saves, invitation answers that always clear, cloud audio limits.
-- Additive and safe to re-run (idempotent). Needs the earlier migrations (supabase/schema.sql has all of them).
-- Apply: Supabase dashboard -> SQL editor -> paste this whole file -> Run   (or: supabase db push / psql -f this file)
-- The 1.7.6 app works without it (it falls back to the 1.7.5 behaviour), but apply it for the fixes below.
--
-- 1. projects.updated_at is set by the DATABASE (now()) whenever a project's name or data changes, never by the
--    phone's clock (clock skew between two phones broke the "the cloud copy changed" check). The app saves with
--    UPDATE … WHERE updated_at = <the version it checked>, so two people saving at the same moment can no longer both
--    pass the check and silently overwrite each other; the second one gets "Cloud copy changed".
--    Changing only the visibility (or other settings) keeps updated_at, so it never looks like a conflict.
-- 2. respond_invite(share, accept) returns 'accepted' | 'declined' | 'already_answered' instead of raising. In 1.7.5,
--    respond_to_invite deleted the invitation notification and then raised "already answered" — the exception rolled
--    the delete back, so the stale invite card never cleared. respond_to_invite (used by 1.7.5 apps) no longer raises
--    for an answered invitation either: it just clears the notification.
-- 3. Cloud audio bucket: 100 MB per file, only LumaLab's audio formats (FLAC from 1.7.6, the raw .bin container from
--    earlier versions), and a 2 GB quota per account (checked on every new file in the owner's folder).

-- 1 -----------------------------------------------------------------------------------------------------------------
create or replace function public.projects_touch() returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' or new.data is distinct from old.data or new.name is distinct from old.name then
    new.updated_at := now();            -- a new version of the project: the server's clock, never the phone's
  end if;                               -- visibility / settings only: the version stays as it was
  return new;
end $$;
drop trigger if exists projects_touch on public.projects;
create trigger projects_touch before insert or update on public.projects for each row execute function public.projects_touch();

-- 2 -----------------------------------------------------------------------------------------------------------------
create or replace function public.respond_invite(p_share uuid, p_accept boolean)
returns text language plpgsql security definer set search_path = public as $$
declare s project_shares; v_email text := lower(auth.jwt()->>'email');
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into s from project_shares where id = p_share for update;
  if not found then raise exception 'Invitation not found'; end if;
  if s.invitee is not null then
    if s.invitee <> auth.uid() then raise exception 'Invitation not found'; end if;
  else
    if s.invitee_email is null or lower(s.invitee_email) <> v_email then raise exception 'Invitation not found'; end if;
  end if;
  if s.status <> 'pending' then
    -- already answered (a second tap, or another device): clear the notification and say so — no exception, so the
    -- delete is kept
    delete from notifications where share_id = s.id and user_id = auth.uid();
    return 'already_answered';
  end if;
  if s.invitee is null and coalesce((select email_confirmed_at is not null from auth.users where id = auth.uid()), false) = false then
    raise exception 'Verify your email address first';
  end if;
  if public.is_blocked_between(auth.uid(), s.owner) then raise exception 'Invitation not found'; end if;
  delete from project_shares where project_id = s.project_id and invitee = auth.uid() and id <> s.id;
  update project_shares set status = case when p_accept then 'accepted' else 'declined' end, invitee = auth.uid(), updated_at = now() where id = s.id;
  if p_accept then
    insert into project_collaborators (project_id, user_id, role, added_by, via) values (s.project_id, auth.uid(), s.role, s.owner, 'invite')
    on conflict (project_id, user_id) do update set role = excluded.role;
  end if;
  delete from notifications where share_id = s.id and user_id = auth.uid();
  perform public.notify(s.owner, case when p_accept then 'invite_accepted' else 'invite_declined' end, s.project_id, null, (select name from projects where id = s.project_id));
  return case when p_accept then 'accepted' else 'declined' end;
end $$;
revoke all on function public.respond_invite(uuid, boolean) from public, anon;
grant execute on function public.respond_invite(uuid, boolean) to authenticated;

-- the 1.5 name keeps its signature (void) for 1.7.5 apps, and no longer raises for an answered invitation
create or replace function public.respond_to_invite(p_share uuid, p_accept boolean)
returns void language plpgsql security definer set search_path = public as $$
begin perform public.respond_invite(p_share, p_accept); end $$;
revoke all on function public.respond_to_invite(uuid, boolean) from public, anon;
grant execute on function public.respond_to_invite(uuid, boolean) to authenticated;

-- 3 -----------------------------------------------------------------------------------------------------------------
update storage.buckets set file_size_limit = 104857600, allowed_mime_types = array['audio/flac', 'application/octet-stream']
 where id = 'audio';

-- bytes stored in an account's cloud audio folder (<user id>/…); internal (not callable by the app)
create or replace function public.audio_folder_bytes(u uuid) returns bigint
language sql stable security definer set search_path = public, storage as $$
  select coalesce(sum(coalesce((metadata->>'size')::bigint, 0)), 0)::bigint from storage.objects
   where bucket_id = 'audio' and (storage.foldername(name))[1] = u::text;
$$;
revoke all on function public.audio_folder_bytes(uuid) from public, anon, authenticated;
-- my own usage (Account screen / "storage full" message)
create or replace function public.audio_usage() returns bigint language sql stable security definer set search_path = public as $$
  select case when auth.uid() is null then 0::bigint else public.audio_folder_bytes(auth.uid()) end;
$$;
revoke all on function public.audio_usage() from public, anon;
grant execute on function public.audio_usage() to authenticated;
create or replace function public.audio_quota_bytes() returns bigint language sql immutable as $$ select 2147483648::bigint $$;
grant execute on function public.audio_quota_bytes() to authenticated;
-- a new file is accepted while the folder owner's account is under its quota
create or replace function public.audio_quota_ok(folder text) returns boolean
language sql stable security definer set search_path = public as $$
  select case when folder ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
              then public.audio_folder_bytes(folder::uuid) < public.audio_quota_bytes() else false end;
$$;
grant execute on function public.audio_quota_ok(text) to authenticated;
drop policy if exists "audio: write" on storage.objects;
create policy "audio: write" on storage.objects for insert with check (bucket_id = 'audio'
  and ((storage.foldername(name))[1] = auth.uid()::text or public.can_edit_project((storage.foldername(name))[2]))
  and public.audio_quota_ok((storage.foldername(name))[1]));

-- =====================================================================================================
-- 1.8.2 — supabase/migrations/20261231180000_v182_moderation.sql (bans, auto-bans, ban evasion, appeals)
-- =====================================================================================================
-- LumaLab 1.8.2 — moderation: bans, auto-bans for abuse and ban evasion, ban appeals with Accept / Decline in the
-- admin's notifications. Additive and safe to re-run (create … if not exists, create or replace, drop … if exists).
-- Run in the Supabase SQL editor AFTER the earlier migrations (supabase/schema.sql already includes this file).
--
-- Who manages bans: public.is_app_admin() from 1.6.8 — the owner (the confirmed account jomarjohn00@gmail.com, see
-- public.is_app_owner) and every public.app_admins row with role 'admin'. Nothing else is needed for the owner. To add
-- another administrator in the SQL editor:  insert into public.app_admins (user_id, role) values ('<auth user id>', 'admin')
--   on conflict (user_id) do update set role = 'admin';
--
--  * bans            one row per ban (history kept); a ban is active while lifted_at is null. Users read their own,
--                    admins read all; nobody writes through the API except through the functions below.
--  * device_links    which accounts signed in on which install (a random id the app keeps per install) + a coarse
--                    device fingerprint. Private: no API access at all.
--  * ban_appeals     the "fill up" form a banned user sends; admins Accept (= unban) or Decline.
--  * abuse_events    one row per guarded write (comments, chat, follows, reports, releases, likes) for rate limits.
--  * moderation_settings  thresholds (one row): edit in the SQL editor.
--  Auto-bans (all security definer, admins and the owner are never auto-banned):
--    - spam / flooding: more guarded writes in a short window than the table allows (see the triggers at the end);
--    - reports: N different people reported the same account within the window (default 3 in 7 days);
--    - ban evasion: an account signs in on an install that a banned account used → banned too ('ban_evasion').
--      A matching fingerprint alone (same phone model / browser) never bans; it only notifies the admins.
--  Banned accounts cannot comment, chat, follow, like, report, publish or request follows (enforced in the database).

-- =====================================================================================================
-- 1. tables
-- =====================================================================================================
create table if not exists public.moderation_settings (
  id int primary key default 1 check (id = 1),
  report_threshold int not null default 3 check (report_threshold between 1 and 100),
  report_window interval not null default interval '7 days',
  ban_evasion boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.moderation_settings (id) values (1) on conflict (id) do nothing;

create table if not exists public.bans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null default 'manual' check (kind in ('manual', 'spam', 'reports', 'ban_evasion')),
  reason text not null check (char_length(reason) between 1 and 300),
  details text check (details is null or char_length(details) <= 1000),
  related_user uuid references auth.users(id) on delete set null,   -- ban evasion: the banned account the install belonged to
  banned_by uuid references auth.users(id) on delete set null,      -- null = automatic
  created_at timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid references auth.users(id) on delete set null,
  lift_note text check (lift_note is null or char_length(lift_note) <= 300)
);
create unique index if not exists bans_one_active on public.bans (user_id) where lifted_at is null;
create index if not exists bans_user on public.bans (user_id, created_at desc);

create table if not exists public.device_links (
  device_id text not null check (char_length(device_id) between 8 and 80),
  user_id uuid not null references auth.users(id) on delete cascade,
  fingerprint text check (fingerprint is null or char_length(fingerprint) <= 80),
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (device_id, user_id)
);
create index if not exists device_links_user on public.device_links (user_id);
create index if not exists device_links_fp on public.device_links (fingerprint) where fingerprint is not null;

create table if not exists public.ban_appeals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  ban_id uuid references public.bans(id) on delete cascade,
  message text not null check (char_length(btrim(message)) between 10 and 1000),
  contact text check (contact is null or char_length(contact) <= 120),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  decision_note text check (decision_note is null or char_length(decision_note) <= 300)
);
create unique index if not exists ban_appeals_one_pending on public.ban_appeals (user_id) where status = 'pending';

create table if not exists public.abuse_events (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null,
  created_at timestamptz not null default now()
);
create index if not exists abuse_events_user on public.abuse_events (user_id, kind, created_at desc);

-- notifications: appeal / ban kinds + a link to the appeal (the bell shows Accept / Decline for 'ban_appeal')
alter table public.notifications add column if not exists appeal_id uuid references public.ban_appeals(id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in ('invite', 'invite_accepted', 'invite_declined', 'follow',
  'project_update', 'role_changed', 'removed', 'left', 'joined', 'follow_request', 'follow_accepted', 'badge', 'verification',
  'release_like', 'release_comment', 'comment_reply', 'badge_offer', 'badge_reply', 'badge_application',
  'ban_appeal', 'auto_ban', 'ban_flag', 'ban_lifted', 'ban_appeal_declined'));

-- =====================================================================================================
-- 2. RLS: read own / admins read all; no direct writes (functions only)
-- =====================================================================================================
alter table public.moderation_settings enable row level security;
alter table public.bans enable row level security;
alter table public.device_links enable row level security;
alter table public.ban_appeals enable row level security;
alter table public.abuse_events enable row level security;
revoke all on public.moderation_settings, public.bans, public.device_links, public.ban_appeals, public.abuse_events from anon;
revoke insert, update, delete, truncate on public.moderation_settings, public.bans, public.device_links, public.ban_appeals, public.abuse_events from authenticated;
revoke all on public.device_links, public.abuse_events from authenticated;

drop policy if exists "bans: own or admin read" on public.bans;
create policy "bans: own or admin read" on public.bans for select using (user_id = auth.uid() or public.is_app_admin(auth.uid()));
drop policy if exists "appeals: own or admin read" on public.ban_appeals;
create policy "appeals: own or admin read" on public.ban_appeals for select using (user_id = auth.uid() or public.is_app_admin(auth.uid()));
drop policy if exists "moderation settings: admin read" on public.moderation_settings;
create policy "moderation settings: admin read" on public.moderation_settings for select using (public.is_app_admin(auth.uid()));
-- device_links / abuse_events: RLS on and no policies = no API access

-- =====================================================================================================
-- 3. helpers
-- =====================================================================================================
create or replace function public.is_banned(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and exists (select 1 from bans where user_id = u and lifted_at is null);
$$;
grant execute on function public.is_banned(uuid) to authenticated;

-- the people who receive appeals and auto-ban notices: the owner + administrators
create or replace function public.moderation_admin_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select id from auth.users where lower(email) in ('jomarjohn00@gmail.com', 'jomarjohngandres@gmail.com') and email_confirmed_at is not null
  union select user_id from app_admins where role = 'admin';
$$;
revoke all on function public.moderation_admin_ids() from public, anon, authenticated;

create or replace function public.moderation_notify_admins(p_type text, p_actor uuid, p_body text, p_appeal uuid default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, actor, type, body, appeal_id)
    select a, p_actor, p_type, left(p_body, 300), p_appeal from public.moderation_admin_ids() a where a is distinct from p_actor;
end $$;
revoke all on function public.moderation_notify_admins(text, uuid, text, uuid) from public, anon, authenticated;

-- the one place a ban is created (manual or automatic); returns the active ban id (an existing one is kept)
create or replace function public.moderation_ban(p_user uuid, p_kind text, p_reason text, p_by uuid default null, p_related uuid default null, p_details text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  if p_user is null then return null; end if;
  select id into v from bans where user_id = p_user and lifted_at is null;
  if v is not null then return v; end if;
  if p_by is null and public.is_app_admin(p_user) then return null; end if;   -- admins / the owner are never auto-banned
  insert into bans (user_id, kind, reason, banned_by, related_user, details) values (p_user, p_kind, left(p_reason, 300), p_by, p_related, left(p_details, 1000))
    on conflict do nothing returning id into v;
  if v is null then select id into v from bans where user_id = p_user and lifted_at is null; end if;
  if p_by is null then perform public.moderation_notify_admins('auto_ban', p_user, p_kind || '|' || p_reason); end if;
  return v;
end $$;
revoke all on function public.moderation_ban(uuid, text, text, uuid, uuid, text) from public, anon, authenticated;

-- =====================================================================================================
-- 4. what the app calls
-- =====================================================================================================
-- my ban, if any, and my latest appeal: {banned, kind, reason, since, appeal: {id, status, created_at, note}}
create or replace function public.my_ban_status() returns json
language sql stable security definer set search_path = public as $$
  select json_build_object(
    'banned', b.id is not null, 'kind', b.kind, 'reason', b.reason, 'since', b.created_at,
    'appeal', (select json_build_object('id', a.id, 'status', a.status, 'created_at', a.created_at, 'note', a.decision_note)
                 from ban_appeals a where a.user_id = auth.uid() order by a.created_at desc limit 1))
  from (select 1) one left join bans b on b.user_id = auth.uid() and b.lifted_at is null;
$$;
grant execute on function public.my_ban_status() to authenticated;

-- called by the app after every sign-in with its install id (+ a coarse fingerprint). Links the account to the install;
-- an install a banned account used bans this account too (ban evasion). Returns my_ban_status().
create or replace function public.register_device(p_device text, p_fingerprint text default null) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); s moderation_settings; other uuid; fp_other uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_device is null or char_length(p_device) not between 8 and 80 then raise exception 'Bad device id' using errcode = '22023'; end if;
  p_fingerprint := nullif(left(p_fingerprint, 80), '');
  insert into device_links (device_id, user_id, fingerprint) values (p_device, me, p_fingerprint)
    on conflict (device_id, user_id) do update set last_seen = now(), fingerprint = coalesce(excluded.fingerprint, device_links.fingerprint);
  select * into s from moderation_settings where id = 1;
  if coalesce(s.ban_evasion, true) and not public.is_banned(me) and not public.is_app_admin(me) then
    select d.user_id into other from device_links d join bans b on b.user_id = d.user_id and b.lifted_at is null
      where d.device_id = p_device and d.user_id <> me order by b.created_at limit 1;
    if other is not null then
      perform public.moderation_ban(me, 'ban_evasion', 'New account on a device used by a banned account', null, other);
    elsif p_fingerprint is not null then
      select d.user_id into fp_other from device_links d join bans b on b.user_id = d.user_id and b.lifted_at is null
        where d.fingerprint = p_fingerprint and d.user_id <> me order by b.created_at limit 1;
      if fp_other is not null and not exists (select 1 from notifications where type = 'ban_flag' and actor = me and created_at > now() - interval '1 day') then
        perform public.moderation_notify_admins('ban_flag', me, 'Possible second account of a banned user (same device type)');
      end if;
    end if;
  end if;
  return public.my_ban_status();
end $$;
grant execute on function public.register_device(text, text) to authenticated;

-- the banned user's appeal form ("fill up")
create or replace function public.submit_ban_appeal(p_message text, p_contact text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); b bans; v uuid;
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  select * into b from bans where user_id = me and lifted_at is null;
  if b.id is null then raise exception 'Your account is not banned' using errcode = '22023'; end if;
  if exists (select 1 from ban_appeals where user_id = me and status = 'pending') then raise exception 'Your appeal is already waiting for a decision' using errcode = '23505'; end if;
  if (select count(*) from ban_appeals where user_id = me and created_at > now() - interval '1 day') >= 3 then raise exception 'Too many appeals today — try again tomorrow' using errcode = '54000'; end if;
  insert into ban_appeals (user_id, ban_id, message, contact) values (me, b.id, btrim(p_message), nullif(btrim(p_contact), '')) returning id into v;
  perform public.moderation_notify_admins('ban_appeal', me, btrim(p_message), v);
  return v;
end $$;
grant execute on function public.submit_ban_appeal(text, text) to authenticated;

-- =====================================================================================================
-- 5. admin tools
-- =====================================================================================================
create or replace function public.ban_user(p_user uuid, p_reason text default 'Banned by an administrator') returns uuid
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if not public.is_app_admin(me) then raise exception 'Only LumaLab administrators can ban accounts' using errcode = '42501'; end if;
  if p_user = me then raise exception 'You can''t ban yourself' using errcode = '22023'; end if;
  if public.is_app_owner(p_user) then raise exception 'The owner can''t be banned' using errcode = '42501'; end if;
  return public.moderation_ban(p_user, 'manual', coalesce(nullif(btrim(p_reason), ''), 'Banned by an administrator'), me);
end $$;
grant execute on function public.ban_user(uuid, text) to authenticated;

create or replace function public.unban_user(p_user uuid, p_note text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); n int;
begin
  if not public.is_app_admin(me) then raise exception 'Only LumaLab administrators can unban accounts' using errcode = '42501'; end if;
  update bans set lifted_at = now(), lifted_by = me, lift_note = left(p_note, 300) where user_id = p_user and lifted_at is null;
  get diagnostics n = row_count;
  if n > 0 then
    update ban_appeals set status = 'accepted', decided_at = now(), decided_by = me, decision_note = coalesce(left(p_note, 300), decision_note) where user_id = p_user and status = 'pending';
    delete from notifications where type = 'ban_appeal' and appeal_id in (select id from ban_appeals where user_id = p_user);
    delete from abuse_events where user_id = p_user;   -- a fresh start: old bursts don't re-trigger a spam ban
    insert into notifications (user_id, actor, type, body) values (p_user, me, 'ban_lifted', left(coalesce(p_note, 'Your account is active again'), 300));
  end if;
  return n > 0;
end $$;
grant execute on function public.unban_user(uuid, text) to authenticated;

-- Accept (= unban) or Decline an appeal, from the admin's notifications
create or replace function public.review_ban_appeal(p_id uuid, p_accept boolean, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); a ban_appeals;
begin
  if not public.is_app_admin(me) then raise exception 'Only LumaLab administrators can review appeals' using errcode = '42501'; end if;
  select * into a from ban_appeals where id = p_id for update;
  if a.id is null then raise exception 'Appeal not found' using errcode = 'P0002'; end if;
  if a.status <> 'pending' then delete from notifications where type = 'ban_appeal' and appeal_id = a.id; return 'already_' || a.status; end if;
  if p_accept then
    perform public.unban_user(a.user_id, coalesce(nullif(btrim(p_note), ''), 'Your appeal was accepted — welcome back'));
    update ban_appeals set status = 'accepted', decided_at = now(), decided_by = me, decision_note = left(p_note, 300) where id = a.id;
  else
    update ban_appeals set status = 'declined', decided_at = now(), decided_by = me, decision_note = left(p_note, 300) where id = a.id;
    insert into notifications (user_id, actor, type, body, appeal_id) values (a.user_id, me, 'ban_appeal_declined', left(coalesce(nullif(btrim(p_note), ''), 'Your appeal was declined'), 300), a.id);
  end if;
  delete from notifications where type = 'ban_appeal' and appeal_id = a.id;   -- every admin's card goes away
  return case when p_accept then 'accepted' else 'declined' end;
end $$;
grant execute on function public.review_ban_appeal(uuid, boolean, text) to authenticated;

-- admin lists
create or replace function public.ban_list(p_active boolean default true) returns table (
  ban_id uuid, user_id uuid, username text, kind text, reason text, created_at timestamptz, lifted_at timestamptz,
  related_username text, appeal_id uuid, appeal_status text, appeal_message text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_app_admin(auth.uid()) then raise exception 'Administrators only' using errcode = '42501'; end if;
  return query
    select b.id, b.user_id, p.username, b.kind, b.reason, b.created_at, b.lifted_at, rp.username, a.id, a.status, a.message
    from bans b left join profiles p on p.id = b.user_id left join profiles rp on rp.id = b.related_user
    left join lateral (select * from ban_appeals x where x.ban_id = b.id order by x.created_at desc limit 1) a on true
    where (p_active and b.lifted_at is null) or (not p_active)
    order by b.created_at desc limit 200;
end $$;
grant execute on function public.ban_list(boolean) to authenticated;

create or replace function public.ban_appeal_queue(p_status text default 'pending') returns table (
  appeal_id uuid, user_id uuid, username text, message text, contact text, status text, created_at timestamptz, ban_kind text, ban_reason text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_app_admin(auth.uid()) then raise exception 'Administrators only' using errcode = '42501'; end if;
  return query
    select a.id, a.user_id, p.username, a.message, a.contact, a.status, a.created_at, b.kind, b.reason
    from ban_appeals a left join profiles p on p.id = a.user_id left join bans b on b.id = a.ban_id
    where a.status = coalesce(p_status, a.status) order by a.created_at desc limit 200;
end $$;
grant execute on function public.ban_appeal_queue(text) to authenticated;

-- =====================================================================================================
-- 6. enforcement + automatic bans
-- =====================================================================================================
-- BEFORE INSERT on social tables: a banned account is refused; every write is counted and a burst over the table's
-- limit bans the account (the write that crossed the line still goes through, so the ban is not rolled back with it).
-- TG_ARGV: [0] user column, [1] max writes, [2] window in seconds
create or replace function public.moderation_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare u uuid := nullif(to_jsonb(new) ->> tg_argv[0], '')::uuid; lim int := tg_argv[1]::int; win int := tg_argv[2]::int; n int;
begin
  if u is null then return new; end if;
  if public.is_banned(u) then raise exception 'Your LumaLab account is banned' using errcode = '42501', hint = 'banned'; end if;
  if public.is_app_admin(u) then return new; end if;
  insert into abuse_events (user_id, kind) values (u, tg_table_name);
  select count(*) into n from abuse_events where user_id = u and kind = tg_table_name and created_at > now() - make_interval(secs => win);
  if n > lim then perform public.moderation_ban(u, 'spam', 'Automatic ban: too many ' || replace(tg_table_name, '_', ' ') || ' in a short time (spam)'); end if;
  if random() < 0.01 then delete from abuse_events where created_at < now() - interval '2 days'; end if;
  return new;
end $$;
revoke all on function public.moderation_guard() from public, anon, authenticated;

do $$
declare r record;
begin
  for r in select * from (values
      ('release_comments', 'user_id', 20, 60),
      ('project_messages', 'user_id', 40, 60),
      ('follows', 'follower', 60, 300),
      ('follow_requests', 'requester', 40, 300),
      ('release_likes', 'user_id', 120, 300),
      ('reports', 'reporter', 10, 3600),
      ('releases', 'user_id', 15, 3600)) t(tbl, col, lim, win) loop
    if to_regclass('public.' || r.tbl) is not null then
      execute format('drop trigger if exists moderation_guard on public.%I', r.tbl);
      execute format('create trigger moderation_guard before insert on public.%I for each row execute function public.moderation_guard(%L, %L, %L)', r.tbl, r.col, r.lim, r.win);
    end if;
  end loop;
end $$;

-- AFTER INSERT on reports: N different people reporting the same account within the window bans it
create or replace function public.moderation_reports_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare s moderation_settings; n int;
begin
  if new.target_user is null then return new; end if;
  select * into s from moderation_settings where id = 1;
  select count(distinct reporter) into n from reports
    where target_user = new.target_user and created_at > now() - coalesce(s.report_window, interval '7 days')
      and not public.is_banned(reporter);
  if n >= coalesce(s.report_threshold, 3) then
    perform public.moderation_ban(new.target_user, 'reports', 'Automatic ban: reported by ' || n || ' people');
  end if;
  return new;
end $$;
revoke all on function public.moderation_reports_check() from public, anon, authenticated;
drop trigger if exists moderation_reports_check on public.reports;
create trigger moderation_reports_check after insert on public.reports for each row execute function public.moderation_reports_check();

-- a user cannot report themselves into a ban loop, and duplicate reports from one person count once (count distinct)

-- =====================================================================================================
-- 1.8.2: second owner account. jomarjohngandres@gmail.com is also a LumaLab owner / founder (same rights as
-- jomarjohn00@gmail.com: admin, Founder badge, appoints staff). Checked against the CONFIRMED auth e-mail only.
-- =====================================================================================================
create or replace function public.is_app_owner(u uuid default auth.uid()) returns boolean
language sql stable security definer set search_path = public as $$
  select u is not null and exists (select 1 from auth.users where id = u
    and lower(email) in ('jomarjohn00@gmail.com', 'jomarjohngandres@gmail.com') and email_confirmed_at is not null);
$$;
revoke all on function public.is_app_owner(uuid) from public, anon, authenticated;

drop trigger if exists owner_email_confirmed on auth.users;
create trigger owner_email_confirmed after update of email_confirmed_at, email on auth.users for each row
  when (lower(new.email) in ('jomarjohn00@gmail.com', 'jomarjohngandres@gmail.com') and new.email_confirmed_at is not null)
  execute function public.owner_email_confirmed();

select public.apply_owner_privileges(id) from auth.users
 where lower(email) in ('jomarjohn00@gmail.com', 'jomarjohngandres@gmail.com') and email_confirmed_at is not null;

-- =====================================================================================================
-- 1.8.3 — supabase/migrations/20261231200000_v183_device_ban.sql (device bans that survive clearing app data)
-- =====================================================================================================
-- LumaLab 1.8.3 — device bans that survive "Clear data" / reinstalling. Additive and safe to re-run (add column if not
-- exists, create or replace, drop … if exists). Run in the Supabase SQL editor AFTER the 1.8.2 moderation migration
-- (supabase/schema.sql already includes this file).
--
-- The Android app now also sends a stable hardware id with register_device(): SHA-256("lumalab.device.v1:" + the
-- phone's Settings.Secure.ANDROID_ID), 64 hex characters, made on the phone (the raw id never leaves it). Unlike the
-- 1.8.2 install id it does not change when the app's data is cleared or the app is reinstalled (only after a factory
-- reset). The web app has no such id and keeps the 1.8.2 install id (localStorage + cookie).
--
--  * device_links.hw_hash        the hashed hardware id an account signed in with (private, like the rest of the table).
--  * register_device(p_device, p_fingerprint, p_hw)
--                                as in 1.8.2, plus: an account signing in on a phone whose hw_hash a banned account used is
--                                banned too ('ban_evasion'), whatever its install id. The 1.8.2 two-argument form still
--                                works (older apps) and simply has no hardware id.
--  * device_ban_status(p_device, p_hw)
--                                callable signed OUT too: is this install / phone banned? The app shows the ban screen
--                                and refuses sign-in and use while it is. A device counts as banned while any account
--                                linked to it (same hw_hash, or same install id) has an active ban; unbanning that account
--                                frees the device.
--  * An administrator's decision sticks: an account whose ban_evasion ban an admin lifted (appeal accepted / Unban) is
--    not auto-banned for evasion again. Admins and the owners are never auto-banned.
--  * moderation_settings.device_ban (default true): set false in the SQL editor to switch hardware-id matching off.

-- =====================================================================================================
-- 1. columns
-- =====================================================================================================
alter table public.device_links add column if not exists hw_hash text;
alter table public.device_links drop constraint if exists device_links_hw_hash_check;
alter table public.device_links add constraint device_links_hw_hash_check check (hw_hash is null or hw_hash ~ '^[0-9a-f]{64}$');
create index if not exists device_links_hw on public.device_links (hw_hash) where hw_hash is not null;
alter table public.moderation_settings add column if not exists device_ban boolean not null default true;

-- =====================================================================================================
-- 2. helpers
-- =====================================================================================================
-- a usable hashed hardware id (64 lowercase hex) or null
create or replace function public.clean_hw_hash(p text) returns text
language sql immutable as $$
  select case when lower(btrim(p)) ~ '^[0-9a-f]{64}$' then lower(btrim(p)) end;
$$;

-- the oldest active ban of another account linked to this install id or hashed hardware id (null = device is clean)
create or replace function public.device_banned_by(p_device text, p_hw text, p_except uuid default null) returns uuid
language sql stable security definer set search_path = public as $$
  select d.user_id from device_links d join bans b on b.user_id = d.user_id and b.lifted_at is null
   where (d.user_id is distinct from p_except)
     and ((p_device is not null and d.device_id = p_device)
       or (public.clean_hw_hash(p_hw) is not null and d.hw_hash = public.clean_hw_hash(p_hw)
           and coalesce((select device_ban from moderation_settings where id = 1), true)))
   order by b.created_at limit 1;
$$;
revoke all on function public.device_banned_by(text, text, uuid) from public, anon, authenticated;

-- =====================================================================================================
-- 3. what the app calls
-- =====================================================================================================
-- 1.8.3: register this install (+ hashed hardware id) for the signed-in account; bans ban evasion; returns my_ban_status()
create or replace function public.register_device(p_device text, p_fingerprint text, p_hw text) returns json
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); s moderation_settings; other uuid; fp_other uuid; hw text := public.clean_hw_hash(p_hw);
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  if p_device is null or char_length(p_device) not between 8 and 80 then raise exception 'Bad device id' using errcode = '22023'; end if;
  p_fingerprint := nullif(left(p_fingerprint, 80), '');
  insert into device_links (device_id, user_id, fingerprint, hw_hash) values (p_device, me, p_fingerprint, hw)
    on conflict (device_id, user_id) do update set last_seen = now(),
      fingerprint = coalesce(excluded.fingerprint, device_links.fingerprint), hw_hash = coalesce(excluded.hw_hash, device_links.hw_hash);
  select * into s from moderation_settings where id = 1;
  if coalesce(s.ban_evasion, true) and not public.is_banned(me) and not public.is_app_admin(me)
     and not exists (select 1 from bans where user_id = me and kind = 'ban_evasion' and lifted_at is not null) then
    other := public.device_banned_by(p_device, hw, me);
    if other is not null then
      perform public.moderation_ban(me, 'ban_evasion',
        case when hw is not null and not exists (select 1 from device_links where device_id = p_device and user_id = other)
             then 'New account on a phone used by a banned account' else 'New account on a device used by a banned account' end, null, other);
    elsif p_fingerprint is not null then
      select d.user_id into fp_other from device_links d join bans b on b.user_id = d.user_id and b.lifted_at is null
        where d.fingerprint = p_fingerprint and d.user_id <> me order by b.created_at limit 1;
      if fp_other is not null and not exists (select 1 from notifications where type = 'ban_flag' and actor = me and created_at > now() - interval '1 day') then
        perform public.moderation_notify_admins('ban_flag', me, 'Possible second account of a banned user (same device type)');
      end if;
    end if;
  end if;
  return public.my_ban_status();
end $$;
grant execute on function public.register_device(text, text, text) to authenticated;

-- the 1.8.2 form (older apps, the web app without a hardware id): same rules, no hardware id
create or replace function public.register_device(p_device text, p_fingerprint text default null) returns json
language sql security definer set search_path = public as $$
  select public.register_device(p_device, p_fingerprint, null::text);
$$;
grant execute on function public.register_device(text, text) to authenticated;

-- signed out too: is this install / phone banned? {banned, kind: 'device', reason, since}
create or replace function public.device_ban_status(p_device text default null, p_hw text default null) returns json
language plpgsql stable security definer set search_path = public as $$
declare other uuid; since timestamptz;
begin
  if p_device is not null and char_length(p_device) not between 8 and 80 then p_device := null; end if;
  if p_device is null and public.clean_hw_hash(p_hw) is null then return json_build_object('banned', false); end if;
  -- a signed-in admin / owner is never locked out by a device
  if auth.uid() is not null and public.is_app_admin(auth.uid()) then return json_build_object('banned', false); end if;
  other := public.device_banned_by(p_device, p_hw, auth.uid());
  if other is null then return json_build_object('banned', false); end if;
  select created_at into since from bans where user_id = other and lifted_at is null;
  return json_build_object('banned', true, 'kind', 'device', 'reason', 'This device was used by a banned LumaLab account', 'since', since);
end $$;
grant execute on function public.device_ban_status(text, text) to anon, authenticated;

-- =====================================================================================================
-- 1.8.5 — supabase/migrations/20270101120000_v185_shared_fx.sql (Share FX presets: link / code / send to @username)
-- =====================================================================================================
-- LumaLab 1.8.5 — Share FX presets. Additive and safe to re-run (create … if not exists, create or replace,
-- drop … if exists). Run in the Supabase SQL editor AFTER the 1.8.2 moderation and 1.8.3 device-ban migrations.
--
-- ONLY an FX / Vocal Style preset can be shared: the payload is its name, effect chain ([type, params, enabled,
-- custom?]), Blend, optional colour, the creator's display name, plus an optional small cover image. Never audio,
-- tracks, projects or any other user data: the payload is checked here (whitelisted keys, sizes) and again, strictly
-- (known effect types + clamped params), by the app before anything is applied.
-- Writes go only through the security-definer functions below; banned accounts cannot share or send, blocked people
-- cannot send to / open each other's presets, and sharing + sending are rate limited (moderation_guard auto-ban).

create table if not exists public.shared_fx_presets (
  id text primary key default rtrim(translate(encode(uuid_send(gen_random_uuid()), 'base64'), '+/', '-_'), '='),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 40000),
  art text check (art is null or (char_length(art) <= 160000 and art ~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$')),
  creator text check (creator is null or char_length(creator) <= 40),
  is_public boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists shared_fx_owner on public.shared_fx_presets (owner, created_at desc);
create index if not exists shared_fx_public on public.shared_fx_presets (created_at desc) where is_public;
alter table public.shared_fx_presets enable row level security;
drop policy if exists "shared fx: read own" on public.shared_fx_presets;
create policy "shared fx: read own" on public.shared_fx_presets for select using (owner = auth.uid());
-- no insert / update / delete policies: functions only
revoke insert, update, delete on public.shared_fx_presets from anon, authenticated;

-- rate limit + ban check on every share (30 shares an hour, then the 1.8.2 automatic spam ban)
drop trigger if exists moderation_guard on public.shared_fx_presets;
create trigger moderation_guard before insert on public.shared_fx_presets for each row execute function public.moderation_guard('owner', '30', '3600');

-- notifications: the 'fx_share' kind + the shared preset it points at (full list restated; last set in 1.8.2)
alter table public.notifications add column if not exists shared_fx_id text references public.shared_fx_presets(id) on delete cascade;
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in ('invite', 'invite_accepted', 'invite_declined', 'follow',
  'project_update', 'role_changed', 'removed', 'left', 'joined', 'follow_request', 'follow_accepted', 'badge', 'verification',
  'release_like', 'release_comment', 'comment_reply', 'badge_offer', 'badge_reply', 'badge_application',
  'ban_appeal', 'auto_ban', 'ban_flag', 'ban_lifted', 'ban_appeal_declined', 'fx_share'));

-- the shape check: only preset keys, a 1–24 item chain of [type, params, enabled, custom?] arrays
create or replace function public.shared_fx_payload_ok(p jsonb) returns boolean
language sql immutable set search_path = public as $$
  select jsonb_typeof(p) = 'object'
    and not exists (select 1 from jsonb_object_keys(p) k where k not in ('v', 'name', 'chain', 'blend', 'color', 'creator'))
    and jsonb_typeof(p -> 'chain') = 'array' and jsonb_array_length(p -> 'chain') between 1 and 24
    and not exists (select 1 from jsonb_array_elements(p -> 'chain') e
      where jsonb_typeof(e) <> 'array' or jsonb_array_length(e) not between 1 and 4 or jsonb_typeof(e -> 0) <> 'string'
        or (e -> 0) #>> '{}' !~ '^[A-Za-z0-9]{1,24}$' or (e -> 0) #>> '{}' = 'sidechain'
        or (jsonb_array_length(e) > 1 and jsonb_typeof(e -> 1) not in ('object', 'null')))
    and char_length(coalesce(p ->> 'name', '')) between 1 and 40
    and (p -> 'blend' is null or jsonb_typeof(p -> 'blend') = 'number')
    and octet_length(p::text) <= 40000;
$$;

-- share one preset → its id (used in lumalab://fx/<id> and #/fx/<id>)
create or replace function public.share_fx_preset(p_payload jsonb, p_art text default null, p_public boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); nid text; nm text := btrim(coalesce(p_payload ->> 'name', ''));
begin
  if me is null then raise exception 'Sign in to share presets' using errcode = '42501'; end if;
  if public.is_banned(me) then raise exception 'Your LumaLab account is banned' using errcode = '42501', hint = 'banned'; end if;
  if not public.shared_fx_payload_ok(p_payload) then raise exception 'Only FX presets can be shared' using errcode = '22023'; end if;
  insert into shared_fx_presets (owner, name, payload, art, creator, is_public)
    values (me, left(nm, 40), p_payload, nullif(p_art, ''), left(nullif(btrim(p_payload ->> 'creator'), ''), 40), coalesce(p_public, false))
    returning id into nid;
  return nid;
end $$;
revoke all on function public.share_fx_preset(jsonb, text, boolean) from public, anon;
grant execute on function public.share_fx_preset(jsonb, text, boolean) to authenticated;

-- open a shared preset by id (anyone with the link, signed in or not; hidden when owner is banned or blocked)
create or replace function public.get_shared_fx(p_id text) returns json
language sql stable security definer set search_path = public as $$
  select json_build_object('id', s.id, 'name', s.name, 'payload', s.payload, 'art', s.art, 'creator', s.creator,
    'is_public', s.is_public, 'created_at', s.created_at, 'username', pr.username, 'mine', s.owner = auth.uid())
  from shared_fx_presets s left join profiles pr on pr.id = s.owner
  where s.id = p_id and not public.is_banned(s.owner)
    and (auth.uid() is null or not public.is_blocked_between(auth.uid(), s.owner));
$$;
grant execute on function public.get_shared_fx(text) to anon, authenticated;

-- send a preset (one of mine, or a public one) to @username → a notification with Import (60 sends an hour)
create or replace function public.send_fx_to_username(p_id text, p_username text) returns text
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); target uuid; s shared_fx_presets; n int;
begin
  if me is null then raise exception 'Sign in to send presets' using errcode = '42501'; end if;
  if public.is_banned(me) then raise exception 'Your LumaLab account is banned' using errcode = '42501', hint = 'banned'; end if;
  select * into s from shared_fx_presets where id = p_id;
  if s.id is null or (s.owner <> me and not s.is_public) or public.is_banned(s.owner) then raise exception 'Preset not found' using errcode = 'P0002'; end if;
  select id into target from profiles where lower(username) = lower(ltrim(btrim(coalesce(p_username, '')), '@'));
  if target is null then raise exception 'No LumaLab user called @%', ltrim(btrim(coalesce(p_username, '')), '@') using errcode = 'P0002'; end if;
  if target = me then raise exception 'That’s you — pick someone else' using errcode = '22023'; end if;
  if public.is_blocked_between(me, target) or public.is_banned(target) then raise exception 'You can’t send presets to this person' using errcode = '42501'; end if;
  if not public.is_app_admin(me) then
    select count(*) into n from notifications where actor = me and type = 'fx_share' and created_at > now() - interval '1 hour';
    if n >= 60 then raise exception 'You’re sending presets too fast — try again later' using errcode = '54000', hint = 'rate_limited'; end if;
    if exists (select 1 from notifications where actor = me and user_id = target and type = 'fx_share' and shared_fx_id = s.id and created_at > now() - interval '10 minutes')
      then return 'already_sent'; end if;
  end if;
  insert into notifications (user_id, actor, type, body, shared_fx_id) values (target, me, 'fx_share', left(s.name, 300), s.id);
  return 'sent';
end $$;
revoke all on function public.send_fx_to_username(text, text) from public, anon;
grant execute on function public.send_fx_to_username(text, text) to authenticated;

-- my shared presets
create or replace function public.list_my_shared_fx() returns setof json
language sql stable security definer set search_path = public as $$
  select json_build_object('id', id, 'name', name, 'payload', payload, 'creator', creator, 'is_public', is_public, 'created_at', created_at, 'has_art', art is not null)
  from shared_fx_presets where owner = auth.uid() order by created_at desc limit 200;
$$;
revoke all on function public.list_my_shared_fx() from public, anon;
grant execute on function public.list_my_shared_fx() to authenticated;

-- browse presets people chose to make public (newest first, paged by created_at)
create or replace function public.list_public_shared_fx(p_limit int default 30, p_before timestamptz default null) returns setof json
language sql stable security definer set search_path = public as $$
  select json_build_object('id', s.id, 'name', s.name, 'payload', s.payload, 'creator', s.creator, 'created_at', s.created_at, 'username', pr.username, 'has_art', s.art is not null)
  from shared_fx_presets s left join profiles pr on pr.id = s.owner
  where s.is_public and not public.is_banned(s.owner) and (auth.uid() is null or not public.is_blocked_between(auth.uid(), s.owner))
    and (p_before is null or s.created_at < p_before)
  order by s.created_at desc limit least(greatest(coalesce(p_limit, 30), 1), 60);
$$;
grant execute on function public.list_public_shared_fx(int, timestamptz) to anon, authenticated;

-- stop sharing (the owner, or an admin for moderation); notifications pointing at it go too (on delete cascade)
create or replace function public.delete_shared_fx(p_id text) returns boolean
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first' using errcode = '42501'; end if;
  delete from shared_fx_presets where id = p_id and (owner = me or public.is_app_admin(me));
  return found;
end $$;
revoke all on function public.delete_shared_fx(text) from public, anon;
grant execute on function public.delete_shared_fx(text) to authenticated;
