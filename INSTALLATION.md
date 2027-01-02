# Installing LumaLab Studio

## Android (APK)

1. Open the repository's **Releases** page (`https://github.com/jomarjohn00-collab/LumaLab/releases`) and download `LumaLab-1.8.5.apk`
   (the installable APK of each release, e.g. 1.8.5). Every run of the **Android** workflow also has the files under *Artifacts*.
2. On the phone, open the APK. Android will ask you to allow installs from your browser/file manager: **Settings → Apps → Special access → Install unknown apps → allow** for that app.
3. Tap **Install**, then **Open**.
4. The first time you press record, LumaLab explains why it needs the microphone and Android asks for permission. Audio stays on the phone.

Notes
- Requires Android 8.0 (API 26) or newer and an up-to-date **Android System WebView** / Chrome (version 91+). Update it from the Play Store if the app shows a WebView warning.
- `-unsigned` release files cannot be installed directly; they are for signing yourself or for Play Console upload after signing. Use the debug APK, or add signing secrets (see BUILD_ANDROID.md).
- Installing a build signed with a different key over an existing install fails — uninstall first (this deletes local projects; export `.lumalab` backups first).

## Android via adb

```bash
adb install -r LumaLab-1.8.5.apk
```

## Web

Open https://jomarjohn00-collab.github.io/LumaLab/ in a recent Chrome, Edge, Firefox or Safari. Use **Install app / Add to Home screen** from the browser menu to install it as a PWA (works offline after the first load).

## Running locally

```bash
npm ci
npm run serve      # http://localhost:8080
```
Microphone access needs `https://` or `http://localhost`.

## Backups

Projects live on the device. Use **Projects → ⋮ → Export .lumalab file** to back up a project (audio included) and **Projects → Import** to restore it on any device.

## Install as an app (PWA) on iPhone, iPad, Windows, macOS, Linux

Open the web app, then: **iPhone/iPad** Safari → Share → *Add to Home Screen*; **Chrome/Edge (Windows, macOS, Linux, ChromeOS, Android)** → address-bar install icon or menu → *Install LumaLab Studio*. It works offline after the first load.

## Environment variables

None are needed to use LumaLab. Cloud accounts are optional — see README → *Cloud accounts (optional) — environment variables*.

## Database — pending SQL for 1.8.5

Run these **in this order** (skip any your Supabase project already has): first the 1.8.2 update (`supabase/migrations/20261231180000_v182_moderation.sql`), then the 1.8.3 update (`supabase/migrations/20261231200000_v183_device_ban.sql`), then the 1.8.5 Share FX update (`supabase/migrations/20270101120000_v185_shared_fx.sql` — only needed for preset links, Send to @username and Browse; `LL1.` share codes work without it). All are described below.

## Database update for 1.8.2 (moderation) — owner, once

1. Open your Supabase project → **SQL editor** → New query.
2. Paste the whole of `supabase/migrations/20261231180000_v182_moderation.sql` and press **Run**. It is additive and safe to run again; nothing is deleted. (A fresh project can run `supabase/schema.sql`, which already includes it.)
3. You are the admin automatically when you sign in with the confirmed owner account **jomarjohn00@gmail.com** (the same owner check the badges and verification already use). To make someone else an administrator, run in the SQL editor:
   `insert into public.app_admins (user_id, role) values ('<their auth user id>', 'admin') on conflict (user_id) do update set role = 'admin';`
   (find the id under Authentication → Users).
4. Optional: change the auto-ban thresholds with `update public.moderation_settings set report_threshold = 5, report_window = interval '3 days' where id = 1;` or turn ban-evasion bans off with `update public.moderation_settings set ban_evasion = false where id = 1;`.

Until the migration is run, 1.8.2 works as before and nobody is treated as banned.

## Database update for 1.8.3 (device bans) — owner, once

1. Run the 1.8.2 update above first if you have not (same SQL editor).
2. New query → paste the whole of `supabase/migrations/20261231200000_v183_device_ban.sql` → **Run**. Additive and safe to run again. (`supabase/schema.sql` already includes it for a fresh project.)
3. Nothing else to set up. Optional: switch hardware-id matching off with `update public.moderation_settings set device_ban = false where id = 1;`.

What it does: the Android app (1.8.3+) sends a SHA-256 hash of the phone's device id, so a ban survives clearing the app's data or reinstalling; any account that signs in on that phone is banned too (administrators / owners excepted), and a signed-out banned phone sees the ban screen. Unbanning the account frees the phone. Until the migration is run, 1.8.3 falls back to the 1.8.2 install-id check.

## Database update for 1.8.5 (Share FX presets) — owner, once

1. Run the 1.8.2 and 1.8.3 updates above first if you have not (same SQL editor).
2. New query → paste the whole of `supabase/migrations/20270101120000_v185_shared_fx.sql` → **Run**. Additive and safe to run again. (`supabase/schema.sql` already includes it for a fresh project.)

What it does: adds `shared_fx_presets` (only FX preset settings; read through functions, owner-only table access), the `fx_share` notification kind, and the share / open / send-to-@username / browse / stop-sharing functions with ban, block and rate-limit checks. Until it is run, 1.8.5 still shares presets as `LL1.` codes; links, Send and Browse show a short “needs the 1.8.5 server update” note.
