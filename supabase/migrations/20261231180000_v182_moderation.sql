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
