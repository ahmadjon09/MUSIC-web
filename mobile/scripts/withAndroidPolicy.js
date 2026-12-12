const { AndroidConfig, withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');

module.exports = config => {
  withAndroidManifest(config, mod => {
    const manifest = mod.modResults.manifest;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$['android:resizeableActivity'] = 'true';
    app.$['android:allowBackup'] = 'false';
    app.$['android:fullBackupContent'] = 'false';
    // Microphone access is optional, including on tablets that have no microphone.
    manifest['uses-feature'] ??= [];
    manifest['uses-feature'].push({ $: {
      'android:name': 'android.hardware.microphone', 'android:required': 'false',
    } });
    return mod;
  });
  return withAppBuildGradle(config, mod => {
    // Produce unsigned release artifacts. No upload key is ever available to Gradle.
    const gradle = mod.modResults.contents;
    const release = /(\brelease\s*\{[^{}]*?)signingConfig signingConfigs\.debug/;
    if (!release.test(gradle)) throw new Error('Check release signing in the new Expo Android template.');
    mod.modResults.contents = gradle.replace(release, '$1signingConfig null');
    return mod;
  });
};
