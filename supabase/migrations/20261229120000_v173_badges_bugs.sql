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
