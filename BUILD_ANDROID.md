# Building the Android app

LumaLab's Android app is a [Capacitor 8](https://capacitorjs.com) project in `android/` that loads the web studio from `dist/` and adds a native Kotlin plugin (`LumaAudio`) for audio-device listing, USB detection and microphone permission.

| Setting | Value |
|---|---|
| applicationId / namespace | `com.lumalab.studio` |
| App name | LumaLab |
| minSdk / targetSdk / compileSdk | 26 / 36 / 36 (`android/variables.gradle`) |
| versionName / versionCode | 1.6.5 / 10605 (`android/app/build.gradle`) |
| JDK | 21 (Capacitor 8 / AGP 8.13) |
| ABIs | Pure JVM/WebView app — the APK has no native libraries, so it runs on arm64-v8a, armeabi-v7a and x86_64 |

## Prerequisites

- Node.js 22+ and npm
- JDK 21 (`java -version`)
- Android SDK with platform 36 (Android Studio Ladybug or newer installs it; or `sdkmanager "platforms;android-36"`)

## Build from the command line

```bash
npm ci
npm test
npm run build              # web app -> dist/
npx cap sync android       # copies dist/ into the Android project + plugin config
cd android
./gradlew testDebugUnitTest        # Kotlin unit tests
./gradlew assembleDebug            # app/build/outputs/apk/debug/app-debug.apk
./gradlew assembleRelease          # app/build/outputs/apk/release/app-release(-unsigned).apk
./gradlew bundleRelease            # app/build/outputs/bundle/release/app-release.aab
```

Shortcuts: `npm run android:debug`, `npm run android:release`.

## Open in Android Studio

```bash
npm ci && npm run build && npx cap sync android
npx cap open android        # or File → Open… → LumaLab/android
```
Run the `app` configuration on a device or emulator. After changing anything in `src/`, run `npm run build && npx cap sync android` again.

## Signing a release

The Gradle config signs the release build only when these environment variables are present (never commit a keystore):

| Variable | Meaning |
|---|---|
| `LUMALAB_KEYSTORE_PATH` | path to your `.jks` keystore |
| `KEYSTORE_PASSWORD` | keystore password |
| `KEY_ALIAS` | key alias |
| `KEY_PASSWORD` | key password |

Create a keystore once (keep it safe — you need the same key for every update):

```bash
keytool -genkeypair -v -keystore lumalab-release.jks -alias lumalab -keyalg RSA -keysize 4096 -validity 10000
```

### Signing in GitHub Actions

Add four repository secrets (**Settings → Secrets and variables → Actions → New repository secret**):

- `KEYSTORE_BASE64` — `base64 -w0 lumalab-release.jks` (macOS: `base64 -i lumalab-release.jks`)
- `KEYSTORE_PASSWORD`
- `KEY_ALIAS`
- `KEY_PASSWORD`

When all four exist, `android.yml` decodes the keystore to the runner's temp dir, builds signed `LumaLab-<version>-release.apk` / `.aab`, and deletes the keystore afterwards. Without them, the release outputs are uploaded with a `-unsigned` suffix and the debug APK is the one to install.

## CI workflows

- **android.yml** (push to `main`, PRs, manual, and called by release.yml): Node 22 + JDK 21 + Android SDK → `npm ci` → `npm test` → `npm run build` → `npx cap sync android` → `testDebugUnitTest assembleDebug assembleRelease bundleRelease` → uploads `lumalab-debug-apk`, `lumalab-release-apk`, `lumalab-release-aab` artifacts.
- **release.yml** (tags `v*`): runs android.yml, then creates the GitHub Release and attaches the APKs, AAB and `SHA256SUMS.txt`.

## Native plugin API (`LumaAudio`)

| Method / event | Returns |
|---|---|
| `listInputs()` | `{devices: [{id, name, type, typeName, isUsb, isBuiltIn, sampleRates[], channelCounts[], address}]}` |
| `getAudioInfo()` | `{outputSampleRate, framesPerBuffer, lowLatency, proAudio, usbHost, sdk}` |
| `checkMicrophone()` / `requestMicrophone()` | `{microphone: 'granted' \| 'denied' \| 'prompt'}` (shows a native rationale dialog when Android asks for one) |
| `openAppSettings()` | opens LumaLab's system settings page |
| event `inputsChanged` | `{event: 'added' \| 'removed', devices: [...]}` |

Recording itself happens in the WebView (getUserMedia → AudioWorklet), so Android and the web share one audio engine and identical effects/mastering.

## Troubleshooting

- *"Unsupported class file major version"* → use JDK 21.
- *SDK location not found* → create `android/local.properties` with `sdk.dir=/path/to/Android/sdk` or set `ANDROID_HOME`.
- *Blank screen on an old phone* → update Android System WebView (91+ needed for AudioWorklet modules).

## 1.3.0 notes

- Launcher icons (legacy, round, adaptive foreground on black) and splash screens are generated from the LumaLab logo.
- Google sign-in returns to the app through `com.lumalab.studio://auth-callback` (intent filter in `AndroidManifest.xml`); add that URL to Supabase → Authentication → Redirect URLs.
- Cloud config for the APK comes from the same repository variables as the web build (`SUPABASE_URL`, `SUPABASE_ANON_KEY`, `AI_FUNCTION`, `PUBLIC_URL`), baked into `dist/config.js` at build time. Without them the APK runs in Local mode.
- Audio interfaces: Android exposes USB interfaces as a normal input (usually its first stereo pair). Per-channel routing of multi-input interfaces and an Oboe/AAudio low-latency path are not available in the WebView.

## 1.5.0 notes

- Video audio import: `MainActivity.kt` installs `MediaPickerChromeClient` (a thin subclass of Capacitor's `BridgeWebChromeClient`). When the page's file input accepts audio **and** video, the system picker is opened for any file with the audio + video MIME types as `EXTRA_MIME_TYPES`, so it offers both *Audio* and *Videos*. No storage permission is needed (the Storage Access Framework grants access to the picked file). The WebView reads the picked file in byte ranges, so large videos are not copied into memory.
- Invite links (`…/#/join/<token>`) open the web app; the APK handles them when they arrive through the existing auth deep link.
