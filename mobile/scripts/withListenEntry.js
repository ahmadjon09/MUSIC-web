const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('node:fs');
const path = require('node:path');

const TILE = pkg => `package ${pkg}

import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/** Opens the recognizer straight from the Quick Settings shade, like a music-ID shortcut. */
class ListenTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.let { tile ->
      tile.label = getString(R.string.listen_tile)
      tile.icon = Icon.createWithResource(this, R.drawable.ic_listen_tile)
      tile.state = Tile.STATE_INACTIVE
      tile.updateTile()
    }
  }

  override fun onClick() {
    super.onClick()
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("kyum://listen")).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
      val pending = PendingIntent.getActivity(
        this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
      )
      startActivityAndCollapse(pending)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}
`;

const ICON = `<vector xmlns:android="http://schemas.android.com/apk/res/android"
  android:width="24dp" android:height="24dp"
  android:viewportWidth="24" android:viewportHeight="24">
  <path android:fillColor="#FFFFFFFF"
    android:pathData="M3,10h2v4H3zM7,6h2v12H7zM11,3h2v18h-2zM15,7h2v10h-2zM19,10h2v4h-2z" />
</vector>
`;

const SHORTCUTS = `<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
  <shortcut
    android:shortcutId="listen"
    android:enabled="true"
    android:icon="@drawable/ic_listen_tile"
    android:shortcutShortLabel="@string/listen_shortcut"
    android:shortcutLongLabel="@string/listen_shortcut">
    <intent
      android:action="android.intent.action.VIEW"
      android:data="kyum://listen" />
  </shortcut>
</shortcuts>
`;

function strings(entries) {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
${Object.entries(entries).map(([name, value]) => `  <string name="${name}">${value}</string>`).join('\n')}
</resources>
`;
}

function write(root, file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

module.exports = config => {
  const pkg = config.android.package;
  if (!pkg) throw new Error('withListenEntry needs android.package');

  config = withAndroidManifest(config, cfg => {
    const manifest = cfg.modResults.manifest;
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(cfg.modResults);
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(cfg.modResults);

    app.service = app.service ?? [];
    if (!app.service.some(service => service.$['android:name'] === '.ListenTileService')) {
      app.service.push({
        $: {
          'android:name': '.ListenTileService',
          'android:exported': 'true',
          'android:icon': '@drawable/ic_listen_tile',
          'android:label': '@string/listen_tile',
          'android:permission': 'android.permission.BIND_QUICK_SETTINGS_TILE',
        },
        'intent-filter': [{
          action: [{ $: { 'android:name': 'android.service.quicksettings.action.QS_TILE' } }],
        }],
        'meta-data': [{
          $: { 'android:name': 'android.service.quicksettings.ACTIVE_TILE', 'android:value': 'false' },
        }],
      });
    }

    activity['meta-data'] = activity['meta-data'] ?? [];
    if (!activity['meta-data'].some(meta => meta.$['android:name'] === 'android.app.shortcuts')) {
      activity['meta-data'].push({
        $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' },
      });
    }

    activity['intent-filter'] = activity['intent-filter'] ?? [];
    const linked = activity['intent-filter'].some(filter =>
      (filter.data ?? []).some(data => data.$['android:scheme'] === 'kyum' && data.$['android:host'] === 'listen'));
    if (!linked) {
      activity['intent-filter'].push({
        action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
        category: [
          { $: { 'android:name': 'android.intent.category.DEFAULT' } },
          { $: { 'android:name': 'android.intent.category.BROWSABLE' } },
        ],
        data: [{ $: { 'android:scheme': 'kyum', 'android:host': 'listen' } }],
      });
    }
    return cfg;
  });

  return withDangerousMod(config, ['android', async cfg => {
    const main = path.join(cfg.modRequest.platformProjectRoot, 'app', 'src', 'main');
    const java = path.join(main, 'java', ...pkg.split('.'), 'ListenTileService.kt');
    write(main, java, TILE(pkg));
    const res = path.join(main, 'res');
    write(res, path.join(res, 'xml', 'shortcuts.xml'), SHORTCUTS);
    write(res, path.join(res, 'drawable', 'ic_listen_tile.xml'), ICON);
    write(res, path.join(res, 'values', 'listen.xml'),
      strings({ listen_tile: 'Aniqlash', listen_shortcut: 'Qo‘shiqni aniqlash' }));
    write(res, path.join(res, 'values-ru', 'listen.xml'),
      strings({ listen_tile: 'Распознать', listen_shortcut: 'Распознать песню' }));
    return cfg;
  }]);
};
