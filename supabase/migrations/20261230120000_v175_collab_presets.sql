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
