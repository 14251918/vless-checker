const fs = require('fs');
const path = require('path');
const { withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');

const REMOVED_PERMISSIONS = [
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.READ_EXTERNAL_STORAGE',
  'android.permission.WRITE_EXTERNAL_STORAGE',
];

function escapeGradle(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function loadSigningConfig(projectRoot) {
  const candidates = [
    process.env.VLESS_SIGNING_JSON,
    path.join(projectRoot, 'signing.local.json'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    let data = JSON.parse(fs.readFileSync(candidate, 'utf8'));
    if (data && typeof data.configPath === 'string' && fs.existsSync(data.configPath)) {
      data = JSON.parse(fs.readFileSync(data.configPath, 'utf8'));
    }
    if (data && data.storeFile && fs.existsSync(data.storeFile)) {
      return data;
    }
  }
  return null;
}

/**
 * Expo config plugin: resolves Android release signing from VLESS_SIGNING_JSON
 * or a gitignored signing.local.json file, falling back cleanly to debug signing.
 */
module.exports = function withReleaseSigning(config) {
  config = withAndroidManifest(config, mod => {
    const manifest = mod.modResults.manifest;
    manifest.$ = manifest.$ || {};
    if (!manifest.$['xmlns:tools']) {
      manifest.$['xmlns:tools'] = 'http://schemas.android.com/tools';
    }
    const existing = Array.isArray(manifest['uses-permission'])
      ? manifest['uses-permission']
      : [];
    const filtered = existing.filter(
      item => !REMOVED_PERMISSIONS.includes(item?.$?.['android:name']),
    );
    for (const perm of REMOVED_PERMISSIONS) {
      filtered.push({
        $: {
          'android:name': perm,
          'tools:node': 'remove',
        },
      });
    }
    manifest['uses-permission'] = filtered;
    return mod;
  });

  return withAppBuildGradle(config, mod => {
    const raw = loadSigningConfig(mod.modRequest.projectRoot);
    if (!raw) return mod;

    const storeFile = escapeGradle(path.resolve(raw.storeFile));
    const storePassword = escapeGradle(raw.storePassword);
    const keyAlias = escapeGradle(raw.keyAlias);
    const keyPassword = escapeGradle(raw.keyPassword);

    let contents = mod.modResults.contents;
    if (!contents.includes('release {\n            storeFile')) {
      const releaseBlock = `        release {
            storeFile file('${storeFile}')
            storePassword '${storePassword}'
            keyAlias '${keyAlias}'
            keyPassword '${keyPassword}'
            enableV1Signing false
            enableV2Signing true
            enableV3Signing true
        }`;
      contents = contents.replace(
        /(signingConfigs\s*\{\s*debug\s*\{[\s\S]*?\}\s*)(\})/,
        `$1${releaseBlock}\n    $2`,
      );
    }

    contents = contents.replace(
      /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?signingConfig\s+)signingConfigs\.debug/,
      '$1signingConfigs.release',
    );

    mod.modResults.contents = contents;
    return mod;
  });
};
