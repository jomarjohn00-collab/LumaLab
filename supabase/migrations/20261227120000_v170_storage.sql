-- LumaLab Studio 1.7.0 — storage fix for profile pictures, covers and release artwork (ADDITIVE, safe to re-run).
-- Run after the 1.6.9 migration (supabase/schema.sql includes it).
--
-- Why: uploads to the public "avatars" bucket used `upsert: true`. Supabase Storage then writes with
-- INSERT … ON CONFLICT DO UPDATE … RETURNING, which Row Level Security only allows when the user also has SELECT (and
-- UPDATE) rights on the object. The bucket had INSERT / UPDATE / DELETE policies for the owner's folder but no SELECT
-- policy, so every picture upload failed with "new row violates row-level security policy" ("You don't have permission
-- to do that" in the app). LumaLab 1.7.0 uploads with a plain INSERT (always a new file name), which works without this
-- file; this migration adds the missing owner SELECT policy so older app versions (and any upsert) work too.
-- Nothing else changes: files are still only writable in the owner's own folder (<user id>/…), and the bucket stays
-- public for reading through its public URLs.

drop policy if exists "avatars: read own" on storage.objects;
create policy "avatars: read own" on storage.objects for select
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);

-- the update policy also states its WITH CHECK, so a file can't be moved into someone else's folder by an update
drop policy if exists "avatars: update own" on storage.objects;
create policy "avatars: update own" on storage.objects for update
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = auth.uid()::text);
