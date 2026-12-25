-- Behaviour tests for supabase/migrations/*_v168_profiles.sql (run by tests/sql/run.sh after the 1.6.5 tests).
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'email', (select email from auth.users where id = u::uuid))::text, false);
end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;

-- users: an impostor who picked the owner's username + an UNCONFIRMED copy of the owner's e-mail, an artist, a fan
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
 ('00000000-0000-0000-0000-000000000a01', 'JomarJohn00@Gmail.com.fake.io', now(), '{"username":"jomarjohn01"}'),
 ('00000000-0000-0000-0000-000000000a02', 'jomarjohn00@gmail.com.', null, '{"username":"notowner"}'),
 ('00000000-0000-0000-0000-000000000a03', 'ana@x.io', now(), '{"username":"ana_sings","musician_roles":["singer","songwriter","hacker"]}'),
 ('00000000-0000-0000-0000-000000000a04', 'fan@x.io', now(), '{"username":"fan"}');

\i supabase/migrations/20261225120000_v168_profiles.sql

do $$ declare o uuid := '00000000-0000-0000-0000-0000000000f1'; begin
  -- owner (confirmed jomarjohn00@gmail.com from the 1.6.5 tests) is set up by the database
  assert public.is_app_owner(o), 'owner recognised by confirmed e-mail';
  assert not public.is_app_owner('00000000-0000-0000-0000-000000000a01'), 'look-alike e-mail is not the owner';
  assert not public.is_app_owner('00000000-0000-0000-0000-000000000a02'), 'unconfirmed / different e-mail is not the owner';
  assert (select username from profiles where id = o) = 'jomarjohn00', 'owner username';
  assert (select display_name from profiles where id = o) = 'Jomar John Andres', 'owner display name';
  assert (select musician_roles from profiles where id = o) = array['singer', 'music_producer', 'beatmaker'], 'owner roles';
  assert (select bio from profiles where id = o) like 'Independent artist, singer, and music producer%', 'owner bio';
  assert (select array_agg(badge order by badge) from user_badges where user_id = o and status = 'active')
       = array['founder', 'official_creator', 'verified_artist', 'verified_musician', 'verified_producer'], 'owner badges';
  assert (select verified from profiles where id = o), 'owner verified';
  assert (select count(*) from user_badges where badge = 'founder') = 1, 'one founder';
  -- sign-up roles are copied, unknown ones dropped
  assert (select musician_roles from profiles where id = '00000000-0000-0000-0000-000000000a03') @> array['singer', 'songwriter']
     and not (select musician_roles from profiles where id = '00000000-0000-0000-0000-000000000a03') @> array['hacker'], 'sign-up roles';
end $$;

-- re-running keeps the owner's later edits
update profiles set bio = 'my own words' where id = '00000000-0000-0000-0000-0000000000f1';
\i supabase/migrations/20261225120000_v168_profiles.sql
do $$ begin assert (select bio from profiles where id = '00000000-0000-0000-0000-0000000000f1') = 'my own words', 're-run keeps edits'; end $$;

-- ---------- ordinary users can't give themselves privileges ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000a01'); set role authenticated;
do $$ begin
  assert (my_privileges()->>'owner')::boolean = false, 'impostor is not owner';
  assert sync_owner_privileges() = false, 'sync does nothing for others';
end $$;
select pg_temp.expect_error($q$insert into user_badges (user_id, badge) values (auth.uid(), 'founder')$q$, 'no direct badge insert');
select pg_temp.expect_error($q$insert into user_badges (user_id, badge) values (auth.uid(), 'verified_artist')$q$, 'no direct verified insert');
select pg_temp.expect_error($q$select grant_badge(auth.uid(), 'verified_artist')$q$, 'non-admin grant blocked');
select pg_temp.expect_error($q$select grant_badge(auth.uid(), 'founder')$q$, 'founder grant blocked');
select pg_temp.expect_error($q$update profiles set verified = true where id = auth.uid()$q$, 'self-verify still blocked');
select pg_temp.expect_error($q$update profiles set musician_roles = array['wizard'] where id = auth.uid()$q$, 'unknown role rejected');
select pg_temp.expect_error($q$update profiles set accent_color = 'red' where id = auth.uid()$q$, 'bad colour rejected');
select pg_temp.expect_error($q$update profiles set social_links = '{"site":"javascript:alert(1)"}' where id = auth.uid()$q$, 'non-https link rejected');
select pg_temp.expect_error($q$update profiles set cover_url = 'http://x.io/a.jpg' where id = auth.uid()$q$, 'non-https cover rejected');
update profiles set artist_name = 'J1', accent_color = '#22aa88', genres = array['OPM', 'R&B', 'OPM'], instruments = array['Guitar'],
       social_links = '{"instagram":"https://instagram.com/j1"}', musician_roles = array['guitarist', 'dj'], location = 'Manila' where id = auth.uid();
do $$ begin assert (select cardinality(genres) from profiles where id = auth.uid()) = 2, 'genres de-duplicated'; end $$;
reset role;

-- ---------- publishing + featured track ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000a03'); set role authenticated;
select pg_temp.expect_error($q$insert into profile_projects (kind, title) values ('track', 'no audio')$q$, 'track needs audio');
select pg_temp.expect_error($q$insert into profile_projects (kind, title, url) values ('link', 'x', 'javascript:alert(1)')$q$, 'https only');
insert into profile_projects (kind, title, audio_url, genre) values ('track', 'Sunrise', 'https://cdn.x.io/a.mp3', 'OPM');
insert into profile_projects (kind, title, url, credit_role) values ('credit', 'Album X', 'https://x.io/album', 'Backing vocals');
insert into profile_projects (kind, title, is_public) values ('composition', 'Draft', false);
update profiles set featured_track = (select id from profile_projects where title = 'Sunrise') where id = auth.uid();
do $$ begin assert (select user_id from profile_projects where title = 'Sunrise') = auth.uid(), 'owner kept'; end $$;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000a04'); set role authenticated;
select pg_temp.expect_error($q$update profiles set featured_track = (select id from profile_projects where title = 'Sunrise') where id = auth.uid()$q$, 'cannot feature others'' tracks');
do $$ begin
  assert (select count(*) from profile_projects) = 2, 'fan sees the 2 public items, not the private draft';
  assert (select (get_profile('ana_sings')->>'published')::int) = 2, 'published count is real';
  assert (select count(*) from discover_profiles(null, 'singers')) >= 1, 'discover by role filter';
  assert (select count(*) from discover_profiles('sing', null)) >= 1, 'discover by specialty/username text';
  assert (select count(*) from discover_profiles('r&b', null) where username = 'jomarjohn01') = 1, 'discover by genre';
  assert (select count(*) from discover_profiles('j1', null) where username = 'jomarjohn01') = 1, 'discover by artist name';
  assert (select count(*) from discover_profiles(null, 'verified') where username = 'ana_sings') = 0, 'not verified yet';
  assert (select count(*) from profile_activity('00000000-0000-0000-0000-000000000a03')) >= 3, 'activity';
  assert (get_profile('ana_sings')->>'featured_track') is not null, 'featured track visible';
  assert get_profile('jomarjohn00')::text not like '%@%', 'no e-mail in profiles';
end $$;
reset role;

-- ---------- follows: everyone / approval / nobody, no duplicates ----------
insert into profile_settings (user_id, follow_policy) values ('00000000-0000-0000-0000-000000000a03', 'approval');
select pg_temp.as_user('00000000-0000-0000-0000-000000000a04'); set role authenticated;
select pg_temp.expect_error($q$insert into follows (follower, followee) values (auth.uid(), '00000000-0000-0000-0000-000000000a03')$q$, 'direct follow blocked when approval needed');
do $$ begin
  assert request_follow('00000000-0000-0000-0000-000000000a03') = 'requested', 'requested';
  assert request_follow('00000000-0000-0000-0000-000000000a03') = 'requested', 'still requested (no duplicate)';
  assert (select count(*) from follow_requests) = 1, 'one request';
  assert (get_profile('ana_sings')->>'requested')::boolean, 'profile shows requested';
  assert request_follow('00000000-0000-0000-0000-000000000a01') = 'following', 'open account followed';
  assert request_follow('00000000-0000-0000-0000-000000000a01') = 'following', 'idempotent';
  assert (select count(*) from follows where follower = auth.uid()) = 1, 'no duplicate follows';
end $$;
select pg_temp.expect_error($q$select request_follow(auth.uid())$q$, 'cannot follow yourself');
select pg_temp.expect_error($q$insert into follow_requests (requester, target) values (auth.uid(), '00000000-0000-0000-0000-0000000000f1')$q$, 'no direct request insert');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000a03'); set role authenticated;
do $$ begin
  assert (select count(*) from my_follow_requests()) = 1, 'target sees request';
  perform respond_follow_request('00000000-0000-0000-0000-000000000a04', true);
  assert (get_profile('ana_sings')->>'followers')::int = 1, 'accepted -> 1 follower';
  assert (select count(*) from follow_requests) = 0, 'request cleared';
end $$;
insert into profile_settings (user_id, follow_policy, show_followers) values (auth.uid(), 'nobody', false)
  on conflict (user_id) do update set follow_policy = 'nobody', show_followers = false;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000a01'); set role authenticated;
select pg_temp.expect_error($q$select request_follow('00000000-0000-0000-0000-000000000a03')$q$, 'nobody policy');
do $$ begin
  assert (select count(*) from list_follows('00000000-0000-0000-0000-000000000a03', 'followers')) = 0, 'hidden follower list';
  assert (get_profile('ana_sings')->>'followers')::int = 1, 'count still real';
end $$;
reset role;

-- ---------- verification: apply, admin approves, badge appears ----------
select pg_temp.as_user('00000000-0000-0000-0000-000000000a03'); set role authenticated;
select pg_temp.expect_error($q$insert into verification_requests (category, artist_name, reason, music_links) values ('artist', 'Ana', 'short', array['https://x.io/m'])$q$, 'reason too short');
select pg_temp.expect_error($q$insert into verification_requests (category, artist_name, reason) values ('artist', 'Ana', 'I release original music weekly')$q$, 'needs a music link');
insert into verification_requests (category, artist_name, reason, music_links, status) values ('vocalist', 'Ana', 'I release original music weekly', array['https://x.io/m'], 'approved');
do $$ begin assert (select status from verification_requests) = 'pending', 'status forced to pending'; end $$;
select pg_temp.expect_error($q$insert into verification_requests (category, artist_name, reason, music_links) values ('vocalist', 'Ana', 'I release original music weekly', array['https://x.io/m'])$q$, 'one open request per category');
select pg_temp.expect_error($q$update verification_requests set status = 'approved'$q$, 'cannot approve yourself');
select pg_temp.expect_error($q$select review_verification((select id from verification_requests), 'approved')$q$, 'non-admin review blocked');
do $$ begin assert (select count(*) from verification_queue()) = 0, 'queue hidden from non-admins'; end $$;
reset role;
-- admin (f3, from the 1.6.5 tests) approves
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f3'); set role authenticated;
do $$ begin
  assert (select count(*) from verification_queue('pending')) = 1, 'admin sees queue';
  perform review_verification((select id from verification_requests limit 1), 'approved', 'welcome');
  assert exists (select 1 from user_badges where user_id = '00000000-0000-0000-0000-000000000a03' and badge = 'verified_vocalist' and status = 'active'), 'badge issued';
  assert (select verified from profiles where id = '00000000-0000-0000-0000-000000000a03'), 'verified flag synced';
  perform grant_badge('00000000-0000-0000-0000-000000000a03', 'rising_star');
  assert (badge_info('00000000-0000-0000-0000-000000000a03', 'rising_star')->>'issuer') like 'LumaLab · @%', 'issuer shown';
end $$;
select pg_temp.expect_error($q$select grant_badge('00000000-0000-0000-0000-000000000a04', 'moderator')$q$, 'admins cannot appoint staff');
select pg_temp.expect_error($q$select grant_badge('00000000-0000-0000-0000-0000000000f3', 'founder')$q$, 'admins cannot take founder');
reset role;
-- owner appoints a moderator; moderators can't issue verification
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1'); set role authenticated;
do $$ begin
  assert (my_privileges()->>'owner')::boolean, 'owner privileges';
  perform grant_badge('00000000-0000-0000-0000-000000000a04', 'moderator');
  assert (badge_info('00000000-0000-0000-0000-0000000000f1', 'founder')->>'issuer') = 'LumaLab', 'founder issued by LumaLab';
end $$;
select pg_temp.expect_error($q$select revoke_badge(auth.uid(), 'founder')$q$, 'founder cannot be removed');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000a04'); set role authenticated;
do $$ begin assert (my_privileges()->>'role') = 'moderator' and not (my_privileges()->>'admin')::boolean, 'moderator is not admin'; end $$;
select pg_temp.expect_error($q$select grant_badge(auth.uid(), 'verified_artist')$q$, 'moderator cannot verify');
do $$ begin
  assert (select count(*) from discover_profiles(null, 'verified') where username = 'ana_sings') = 1, 'verified filter';
  assert (select count(*) from discover_profiles(null, 'rising_star') where username = 'ana_sings') = 1, 'rising star filter';
  assert (select count(*) from badges_of(array['00000000-0000-0000-0000-000000000a03']::uuid[])) = 2, 'public badge lookup';
end $$;
reset role;
-- founder can't be planted on another account even by the database owner role
select pg_temp.expect_error($q$insert into user_badges (user_id, badge) values ('00000000-0000-0000-0000-000000000a04', 'founder')$q$, 'founder only on owner');
-- blocking drops follow requests
insert into profile_settings (user_id, follow_policy) values ('00000000-0000-0000-0000-0000000000f2', 'approval') on conflict (user_id) do update set follow_policy = 'approval';
select pg_temp.as_user('00000000-0000-0000-0000-000000000a04'); set role authenticated;
select request_follow('00000000-0000-0000-0000-0000000000f2');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f2'); set role authenticated;
insert into blocks (blocker, blocked) values (auth.uid(), '00000000-0000-0000-0000-000000000a04');
do $$ begin assert (select count(*) from follow_requests) = 0, 'block clears requests'; end $$;
reset role;
select 'PROFILES SQL TESTS OK';
