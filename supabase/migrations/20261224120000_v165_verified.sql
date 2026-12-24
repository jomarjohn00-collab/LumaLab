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
