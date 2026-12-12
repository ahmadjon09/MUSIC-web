# KYUM Android

Native Android client for KYUM. Expo SDK 58, React Native 0.88, TypeScript, React Query,
zustand and expo-audio. It uses the existing FastAPI Space; nothing here starts a second
backend.

```bash
npm ci
npm run typecheck     # strict TS, no unused locals
npm test              # pure logic: layout, queue, offline checks, API guards, navigation
npm run start         # Metro, for a connected device or emulator
```

`npm run prebuild:android` regenerates the ignored `android/` folder. `npm run
bundle:android` proves the JS bundles without an SDK. `npm run build:preview` exports the
web QA build; pair it with `node scripts/preview-server.mjs dist/web` and the demo server
from `server/`.

Builds, signing, Play notes and the offline model: [../docs/MOBILE.md](../docs/MOBILE.md).

Folders:

- `src/core/` — API client and contract guards, library documents and sync, store,
  downloads, device storage, playback and queue, pure layout and navigation.
- `src/ui/` — theme provider and shared styles, controls, artwork, track lists, player,
  sheets.
- `src/screens/` — Home, Search/Discover, Listen (recognition), Library, Profile.
- `assets/` — mint waveform icons and nine original sleeve images used when the API has no
  cover for a track.
- `scripts/withAndroidPolicy.js` — release signing left to CI, optional microphone,
  non-resizable-free manifest.
- `tests/` — `node:test` suites over the pure modules.
