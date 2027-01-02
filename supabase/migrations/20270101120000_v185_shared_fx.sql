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
