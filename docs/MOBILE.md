# KYUM for Android

A native Android app in `mobile/`, built with Expo SDK 58, React Native 0.88 and
TypeScript. It talks to the same FastAPI Space as the website: one API, one catalogue,
one account system. There is no WebView, no second backend and no copied catalogue.

The app is a full player, not a wrapper. Home, search, genre and collection pages, the
account sheet, playlists, likes, history, downloads, lyrics and recognition are native
screens. The mini player, the full-screen player, the queue and the share sheet are native
modals with real gestures, hardware-Back handling and screen-reader labels.

## What is in the app

| Area | Behaviour |
| --- | --- |
| Playback | One `expo-audio` player, background playback, lock-screen metadata and seek, 500 ms status, one automatic retry, 40 s load timeout, unmetered prefetch of the next track |
| Offline | Signed MP3 download into the app's private storage, verified, indexed, playable with no connection; local files always win over streams |
| Accounts | The website's email + password accounts, per-device id, guest library merged on first sign-in, revision sync, account deletion |
| Recognition | 8-second microphone clip, permission asked at the moment of use, clip uploaded once and deleted |
| Library | Likes, playlists, listening history, recent searches; guest data stays on the device until an account exists |
| Interface | Uzbek, Russian, English; dark, light and system themes; touch targets of at least 44 dp; no dead ends offline |
| Downloads | Serial transfers, cancel, resume-by-retry, byte and free-space caps, orphan cleanup, per-account isolation |

The API contract is in [API.md](API.md). The app never invents an endpoint; a request
that fails validation is dropped instead of rendered.

## Responsive layout

Sizes come from `mobile/src/core/layout.ts`, one pure function of width, height and font
scale. Nothing in the app reads a device model.

- Phones: bottom tab bar, two to three artwork columns, full-width hero, mini player above
  the tabs.
- Tall, narrow phones (320×900 and similar): tighter padding, smaller hero, two columns,
  labels that stay legible at large system font sizes.
- Tablets and landscape phones: an icon rail from 700 dp (a labelled rail from 1120 dp),
  four to six columns, and a split player that puts artwork beside the controls.
- Safe-area insets are applied once, at the root; sheets and the player calculate their own.
- The player artwork is bounded by the available width *and* height, so a short landscape
  screen never crops the controls.

Verify with the web build at these sizes: 320×900, 360×740, 390×844, 412×915, 768×1024,
1024×768, 1280×800.

## Start recognition from the phone

The recognizer is reachable without opening the app first, the way a music-recognition
app's system shortcut does on Android:

- **Quick Settings tile** — add "Aniqlash" to the shade; tapping it opens KYUM and starts
  listening. Android 14 uses the `PendingIntent` form of `startActivityAndCollapse`, older
  versions the intent form.
- **Launcher shortcut** — long-press the KYUM icon → "Qo‘shiqni aniqlash". The same shortcut
  appears in the app's long-press menu on the home screen and in search results.
- **Deep link** — any automation app (Tasker, Button Mapper, a NFC tag, a smart-home button)
  can open `kyum://listen`; the app treats it as "open the recognizer and start".
- **Automatic start** only happens when microphone permission was already granted. A
  first-time listener gets the screen with the explanation and the explicit "Aniqlashni
  boshlash" button, so the system prompt never appears from a background shortcut.

Android does not let an ordinary app listen to hardware keys while another app is in front;
that is a platform rule, not a missing feature. The tile, the launcher shortcut and the deep
link are the supported ways to put recognition one gesture away, and they are what a button
remapper binds to.

The tile and shortcut live in `mobile/scripts/withListenEntry.js`, a prebuild plugin that
writes the tile service, the shortcut resources, the white waveform drawable and the
`kyum://listen` intent filter for whichever package id the build uses.

## Offline model

Downloads are intentionally local. No audio bytes and no download index are written to the
account's cloud document.

1. The app asks the API for a signed `download_url` for the track.
2. The file streams to a `.part` file in private app storage. Progress is written to a
   small zustand store; a second request streams a new file.
3. Before the file is promoted it must start with an MP3 frame or an ID3 tag, match the
   promised byte count, stay under 250 MB and fit in free space.
4. The index (track id, random file key, bytes, timestamp) lives in SQLite via
   `expo-sqlite/kv-store`; the account token lives in SecureStore.
5. On every boot the index is reconciled with the filesystem. Partial, truncated or
   foreign entries are dropped, along with files that no account claims.
6. Playback checks the local copy first. If it is missing or corrupt it is removed and the
   stream is used when the device is online; offline it fails with a clear message.

Downloads are keyed per account. Signing out hides one listener's files from another;
deleting the account removes that listener's files without touching the next account's.

## Accounts and sync

The app reuses `client/src/lib/accountSync.ts` logic through `mobile/src/core/`, so the
website and the app produce the same revisions and events. The token is stored once, in
SecureStore, never in the library document. Sign-in sends a stable random device id. A
guest's likes, playlists, history and downloads are merged into the first account that
signs in on that device, and stale sync work from the previous listener is ignored.

## Security and privacy

- TLS only: `usesCleartextTraffic` is false and the API base is validated as an HTTPS
  origin with no path.
- No backup of app data (`allowBackup=false`, `fullBackupContent=false`), so tokens and
  downloaded files are not copied off the device.
- Permissions are `INTERNET` and `ACCESS_NETWORK_STATE`, plus a foreground service for
  playback. Storage, media, overlay, ad-id and vibration permissions are explicitly
  blocked; the microphone is optional and requested at runtime.
- Media URLs are signed and expiring. The app refuses a ticket whose host, track id or
  route changed before opening it, and never logs tokens or URLs.
- The upload key never enters Gradle. Release artifacts are built unsigned and signed
  after the build, on the runner only.

## Run it locally

```bash
cd mobile
cp .env.example .env      # optional: point at another HTTPS API origin
npm ci
npm run typecheck
npm test
```

Then either a browser preview or a real device:

```bash
# A real API with generated music, beside a web copy of this app
cd server && python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt lameenc
PORT=7861 python -m tests.demo_server

cd mobile
npx expo export --platform web --output-dir dist/web
node scripts/preview-server.mjs dist/web     # http://127.0.0.1:4180
```

```bash
# Native Android, needs a JDK 21 and the Android SDK
cd mobile
ANDROID_VARIANT=release ANDROID_VERSION_CODE=42 npx expo prebuild --platform android --clean
cd android && ./gradlew assembleRelease
```

`npm run android` opens the project on a connected device once prebuild has run. The
generated `android/` folder is ignored: configuration lives in `app.config.ts` and
`scripts/withAndroidPolicy.js`, and CI regenerates it on every build.

## CI and releases

`.github/workflows/android.yml` builds and publishes:

- Push a tag `v1.2.3` (matching `mobile/package.json`) → production package
  (`uz.kyum.player`), signed APK and AAB, GitHub Release with checksums and the signer's
  certificate.
- Open a pull request that touches `mobile/` → the same Gradle build with the preview
  package, signed with a throwaway CI key, uploaded as an artifact. Nothing is published.
- Run the workflow manually → preview (`uz.kyum.player.preview`) or production build,
  published only when asked. Preview APKs install, and are never accepted by Play.

Set these repository secrets before publishing a production build:

| Secret | Value |
| --- | --- |
| `ANDROID_KEYSTORE_BASE64` | `base64 -w0 upload.jks` |
| `ANDROID_KEYSTORE_PASSWORD` | keystore password |
| `ANDROID_KEY_ALIAS` | key alias |
| `ANDROID_KEY_PASSWORD` | key password |

Create the upload key once, offline, and keep the file out of the repository:

```bash
keytool -genkeypair -keystore upload.jks -alias upload -keyalg RSA -keysize 4096 \
  -validity 10000 -dname "CN=KYUM, O=KYUM, C=UZ"
base64 -w0 upload.jks    # paste into ANDROID_KEYSTORE_BASE64
```

The workflow fails a production release without a key, and it verifies the merged manifest
for the package id, `allowBackup=false`, non-debuggable output and unwanted permissions
before signing. Version code is the workflow run number unless a manual run supplies one;
it must always increase.

`.github/workflows/verify.yml` runs the privacy scan, API contract tests, mobile
typecheck and unit tests, the Android JS bundle and the web typecheck on every push.

## Google Play checklist

Everything the repository can decide is already decided; the remaining steps belong to the
Play Console account that owns the listing.

- App: production package `uz.kyum.player`, AAB signed with the upload key, Play App
  Signing on, min SDK 24, target SDK 36.
- Data safety: no ads, no third-party analytics, no data sold. Account email and library
  documents are used for app functionality and can be deleted in the app. Downloads stay
  on the device. Microphone audio is sent only when the listener asks for recognition.
- Permissions declaration: microphone (optional, recognition), foreground media playback.
  No storage, location, contacts, ad-id or overlay access.
- Privacy policy and account deletion: `https://kyum.uz/privacy` and the Delete account
  path in Profile. Both are reachable without support.
- Content: music playback app, no user-generated public content, no purchases.
- Test the signed AAB with Play internal testing before promoting it.

## Known limits

- Native builds are exercised in GitHub Actions. The development sandbox used to write the
  app has no Android SDK or JDK, so `gradle` runs only in CI.
- The recognition endpoint is rate-limited by the API and depends on the upstream service;
  the UI treats every failure as a retry, never as a match.
- The web preview is a QA tool for layout and flows. It is not shipped, and its proxy is
  not part of the app.
