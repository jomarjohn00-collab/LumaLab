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
