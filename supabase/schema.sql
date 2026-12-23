-- LumaLab Studio 1.3.0 — Supabase schema (accounts, profiles, cloud projects, sharing/collaboration).
-- Run once in the Supabase SQL editor (safe to re-run). Everything is protected by Row Level Security: the app only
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
