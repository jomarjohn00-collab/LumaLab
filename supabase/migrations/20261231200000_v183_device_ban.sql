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
