import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT_FILE = path.join(
  ROOT,
  'modules',
  'vless-tester',
  'android',
  'src',
  'main',
  'jniLibs',
  'arm64-v8a',
  'libxray.so',
);
const FORCE = process.argv.includes('--force');

if (!FORCE && fs.existsSync(OUT_FILE) && fs.statSync(OUT_FILE).size > 1_000_000) {
  console.log(`libxray.so already present at ${OUT_FILE} (pass --force to re-download)`);
  process.exit(0);
}

console.log('Fetching latest XTLS/Xray-core release metadata...');
const relRes = await fetch('https://api.github.com/repos/XTLS/Xray-core/releases/latest', {
  headers: { 'User-Agent': 'vless-checker-fetch-xray' },
});
if (!relRes.ok) throw new Error(`GitHub API HTTP ${relRes.status}`);
const rel = await relRes.json();
const asset = (rel.assets || []).find(a => a.name === 'Xray-android-arm64-v8a.zip');
if (!asset) throw new Error('Xray-android-arm64-v8a.zip not found in latest release');

console.log(`Downloading Xray-core ${rel.tag_name}...`);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xray-dl-'));
const zipPath = path.join(tmpDir, 'xray.zip');
const extractDir = path.join(tmpDir, 'out');
fs.mkdirSync(extractDir, { recursive: true });

try {
  const binRes = await fetch(asset.browser_download_url, {
    headers: { 'User-Agent': 'vless-checker-fetch-xray' },
  });
  if (!binRes.ok) throw new Error(`Download HTTP ${binRes.status}`);
  const buf = Buffer.from(await binRes.arrayBuffer());
  fs.writeFileSync(zipPath, buf);

  if (process.platform === 'win32') {
    execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${extractDir}' -Force`],
      { stdio: 'inherit' },
    );
  } else {
    execFileSync('unzip', ['-o', zipPath, 'xray', '-d', extractDir], { stdio: 'inherit' });
  }

  const extracted = path.join(extractDir, 'xray');
  if (!fs.existsSync(extracted)) throw new Error('xray binary not found in archive');

  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.copyFileSync(extracted, OUT_FILE);
  console.log(`Installed libxray.so (${rel.tag_name}) -> ${OUT_FILE}`);
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
