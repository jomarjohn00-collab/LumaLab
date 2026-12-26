-- LumaLab Studio 1.7.1 — My FX cloud sync + appearance on the profile. Re-runnable (idempotent).
--  * custom_fx: one row per custom effect (owner only, RLS). def = the effect chain + identity (name, description, category,
--    creator, dates) without the artwork bytes; artwork_url = public URL of the cover in the "fx-artwork" bucket.
--    deleted = tombstone so a delete on one device reaches the others.
--  * storage bucket "fx-artwork" (public read, 1 MB, JPEG/PNG/WebP); each user writes only inside <uid>/.
--  * profiles.appearance: { accent: '#rrggbb', theme: 'amoled'|'midnight'|'dark'|'light' }.
create table if not exists public.custom_fx (
  id text primary key check (id ~ '^[A-Za-z0-9_-]{3,64}$'),
  user_id uuid not null references auth.users (id) on delete cascade default auth.uid(),
  name text not null check (char_length(name) between 1 and 40),
  category text not null default 'Other' check (char_length(category) <= 40),
  def jsonb not null default '{}'::jsonb check (pg_column_size(def) < 200000),
  artwork_url text check (artwork_url is null or artwork_url ~ '^https://'),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists custom_fx_user on public.custom_fx (user_id, updated_at desc);
alter table public.custom_fx enable row level security;
drop policy if exists "custom_fx: read own" on public.custom_fx;
create policy "custom_fx: read own" on public.custom_fx for select using (user_id = auth.uid());
drop policy if exists "custom_fx: insert own" on public.custom_fx;
create policy "custom_fx: insert own" on public.custom_fx for insert with check (user_id = auth.uid());
drop policy if exists "custom_fx: update own" on public.custom_fx;
create policy "custom_fx: update own" on public.custom_fx for update using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "custom_fx: delete own" on public.custom_fx;
create policy "custom_fx: delete own" on public.custom_fx for delete using (user_id = auth.uid());
grant select, insert, update, delete on public.custom_fx to authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('fx-artwork', 'fx-artwork', true, 1048576, array['image/jpeg','image/png','image/webp']) on conflict (id) do nothing;
drop policy if exists "fx-artwork: read" on storage.objects;
create policy "fx-artwork: read" on storage.objects for select using (bucket_id = 'fx-artwork');
drop policy if exists "fx-artwork: write own" on storage.objects;
create policy "fx-artwork: write own" on storage.objects for insert with check (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fx-artwork: update own" on storage.objects;
create policy "fx-artwork: update own" on storage.objects for update using (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "fx-artwork: delete own" on storage.objects;
create policy "fx-artwork: delete own" on storage.objects for delete using (bucket_id = 'fx-artwork' and (storage.foldername(name))[1] = auth.uid()::text);

alter table public.profiles add column if not exists appearance jsonb;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'profiles_appearance_shape') then
    alter table public.profiles add constraint profiles_appearance_shape check (appearance is null or (jsonb_typeof(appearance) = 'object' and pg_column_size(appearance) < 400));
  end if;
end $$;
