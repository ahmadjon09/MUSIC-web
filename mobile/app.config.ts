import type { ExpoConfig } from 'expo/config';
import { version } from './package.json';

const preview = process.env.ANDROID_VARIANT !== 'release';
const versionCode = Number(process.env.ANDROID_VERSION_CODE ?? 1);
if (!Number.isSafeInteger(versionCode) || versionCode < 1 || versionCode > 2100000000) {
  throw new Error('ANDROID_VERSION_CODE must be a valid Play version code.');
}
if (process.env.EXPO_PUBLIC_API_BASE && !/^https:\/\/[a-z\d.-]+(:\d+)?\/?$/i.test(process.env.EXPO_PUBLIC_API_BASE)) {
  throw new Error('EXPO_PUBLIC_API_BASE must be an HTTPS origin without a path.');
}

const config: ExpoConfig = {
  name: preview ? 'KYUM Preview' : 'KYUM',
  slug: 'kyum',
  version,
  platforms: ['android', 'web'],
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  updates: { enabled: false },
  android: {
    package: preview ? 'uz.kyum.player.preview' : 'uz.kyum.player',
    versionCode,
    allowBackup: false,
    softwareKeyboardLayoutMode: 'resize',
    adaptiveIcon: {
      backgroundColor: '#12110f',
      foregroundImage: './assets/foreground.png',
      monochromeImage: './assets/foreground.png',
    },
    permissions: ['INTERNET', 'ACCESS_NETWORK_STATE'],
    blockedPermissions: [
      'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'MANAGE_EXTERNAL_STORAGE',
      'READ_MEDIA_AUDIO', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO', 'SYSTEM_ALERT_WINDOW',
      'VIBRATE', 'FOREGROUND_SERVICE_MICROPHONE', 'com.google.android.gms.permission.AD_ID',
    ],
  },
  plugins: [
    ['expo-splash-screen', { backgroundColor: '#12110f', image: './assets/foreground.png', imageWidth: 144 }],
    ['expo-audio', { enableBackgroundPlayback: true, enableBackgroundRecording: false, recordAudioAndroid: true }],
    ['expo-secure-store', { configureAndroidBackup: false }],
    ['expo-build-properties', {
      android: {
        minSdkVersion: 24, targetSdkVersion: 36, compileSdkVersion: 37, buildToolsVersion: '37.0.0',
        enableMinifyInReleaseBuilds: true, enableShrinkResourcesInReleaseBuilds: true,
        usesCleartextTraffic: false, useLegacyPackaging: false,
        buildArchs: ['armeabi-v7a', 'arm64-v8a', 'x86', 'x86_64'],
      },
    }],
    './scripts/withAndroidPolicy.js',
    './scripts/withListenEntry.js',
  ],
};
export default config;
