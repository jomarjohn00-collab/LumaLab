-- LumaLab Studio 1.6.5 — complete Supabase schema: the 1.3.0 base (accounts, profiles, cloud projects, sharing) followed by
-- the 1.5.0 social/collaboration migration (identical to supabase/migrations/20261223120000_v150_social.sql) and the 1.6.5
-- verified-profiles migration (identical to supabase/migrations/20261224120000_v165_verified.sql).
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
