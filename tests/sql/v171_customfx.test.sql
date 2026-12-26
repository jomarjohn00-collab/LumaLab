-- Behaviour tests for supabase/migrations/*_v171_custom_fx.sql: My FX rows are private to their owner, covers go only into
-- the owner's folder of "fx-artwork", appearance is stored on the profile.
\set ON_ERROR_STOP 1
reset role;
create or replace function pg_temp.as_user(u text) returns void language plpgsql as $$ begin
  perform set_config('request.jwt.claim.sub', u, false); perform set_config('request.jwt.claims', json_build_object('sub', u)::text, false); end $$;
create or replace function pg_temp.expect_error(q text, msg text) returns void language plpgsql as $$ begin
  begin execute q; exception when others then return; end; raise exception 'expected an error: %', msg; end $$;
grant execute on function pg_temp.expect_error(text, text) to authenticated;
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-0000000171a1', 'fx-a@example.com', now()), ('00000000-0000-0000-0000-0000000171b2', 'fx-b@example.com', now()) on conflict do nothing;
select pg_temp.as_user('00000000-0000-0000-0000-0000000171a1'); set role authenticated;
insert into public.custom_fx (id, user_id, name, category, def, artwork_url) values ('cfx_test_a1', '00000000-0000-0000-0000-0000000171a1', 'Midnight R&B', 'R&B', '{"slots":[{"type":"proReverb"}]}', 'https://example.supabase.co/storage/v1/object/public/fx-artwork/a/cfx_test_a1.jpg');
update public.custom_fx set name = 'Midnight R&B 2', updated_at = now() where id = 'cfx_test_a1';
insert into storage.objects (bucket_id, name) values ('fx-artwork', '00000000-0000-0000-0000-0000000171a1/cfx_test_a1-1.jpg');
select pg_temp.expect_error($q$insert into storage.objects (bucket_id, name) values ('fx-artwork', '00000000-0000-0000-0000-0000000171b2/x.jpg')$q$, 'cover into another user''s folder');
select pg_temp.expect_error($q$insert into public.custom_fx (id, user_id, name) values ('cfx_test_x', '00000000-0000-0000-0000-0000000171b2', 'Spoof')$q$, 'row for another user');
select pg_temp.expect_error($q$insert into public.custom_fx (id, user_id, name, artwork_url) values ('cfx_test_y', '00000000-0000-0000-0000-0000000171a1', 'Bad', 'javascript:alert(1)')$q$, 'non-https artwork url');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000171b2'); set role authenticated;
do $$ begin if (select count(*) from public.custom_fx) <> 0 then raise exception 'another user can read My FX rows'; end if; end $$;
update public.custom_fx set name = 'hacked' where id = 'cfx_test_a1';
reset role;
do $$ begin if (select name from public.custom_fx where id = 'cfx_test_a1') <> 'Midnight R&B 2' then raise exception 'another user changed a My FX row'; end if; end $$;
update public.profiles set appearance = '{"accent":"#873bff","theme":"midnight"}' where id = '00000000-0000-0000-0000-0000000171a1';
select pg_temp.expect_error($q$update public.profiles set appearance = '"x"' where id = '00000000-0000-0000-0000-0000000171a1'$q$, 'appearance must be an object');
\echo 'v171 custom_fx / fx-artwork / appearance: ok'
