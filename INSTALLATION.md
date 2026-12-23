# Installing LumaLab

## Android (APK)

1. Open the repository's **Releases** page (`https://github.com/jomarjohn00-collab/LumaLab/releases`) and download `LumaLab-1.0.0-debug.apk`
   (or a signed `LumaLab-1.0.0-release.apk` if the release has one). Every run of the **Android** workflow also has the files under *Artifacts*.
2. On the phone, open the APK. Android will ask you to allow installs from your browser/file manager: **Settings → Apps → Special access → Install unknown apps → allow** for that app.
3. Tap **Install**, then **Open**.
4. The first time you press record, LumaLab explains why it needs the microphone and Android asks for permission. Audio stays on the phone.

Notes
- Requires Android 8.0 (API 26) or newer and an up-to-date **Android System WebView** / Chrome (version 91+). Update it from the Play Store if the app shows a WebView warning.
- `-unsigned` release files cannot be installed directly; they are for signing yourself or for Play Console upload after signing. Use the debug APK, or add signing secrets (see BUILD_ANDROID.md).
- Installing a build signed with a different key over an existing install fails — uninstall first (this deletes local projects; export `.lumalab` backups first).

## Android via adb

```bash
adb install -r LumaLab-1.0.0-debug.apk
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
