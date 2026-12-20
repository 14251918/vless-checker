import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildConfig, isForbiddenHost, parseVless } from '../src/vless.ts';
import { score, makeRowComparator, type SortableRow } from '../src/score.ts';
import { DEFAULT_THEME, THEMES, THEME_OPTIONS } from '../src/theme.ts';

const VALID_PBK_URL = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'; // 43 chars
const VALID_PBK_STD = 'abcdefghij+lmnopqrstuvwxyz/BCDEFGHIJKLMNOPQ='; // standard base64 with + / =

test('parseVless accepts standard Reality link and normalizes base64 pbk with + and /', () => {
  const raw = `vless://11111111-2222-3333-4444-555555555555@example.com:443?encryption=none&amp;security=REALITY&amp;sni=www.microsoft.com&amp;fp=chrome&amp;pbk=${VALID_PBK_STD}&amp;sid=01ab23cd&amp;type=TCP&amp;flow=xtls-rprx-vision#Germany+Fast`;
  const parsed = parseVless(raw);
  assert.ok(parsed, 'should parse valid Reality URI');
  assert.equal(parsed.host, 'example.com');
  assert.equal(parsed.port, 443);
  assert.equal(parsed.name, 'Germany Fast');
  assert.equal(parsed.params.security, 'reality');
  assert.equal(parsed.params.type, 'tcp');
  assert.equal(parsed.params.pbk, 'abcdefghij-lmnopqrstuvwxyz_BCDEFGHIJKLMNOPQ');
  assert.equal(parsed.params.flow, 'xtls-rprx-vision');
});

test('parseVless accepts xhttp with JSON extra and strips invalid flow on ws/xhttp in buildConfig', () => {
  const extra = encodeURIComponent(JSON.stringify({ xPaddingBytes: '100-1000' }));
  const raw = `vless://11111111-2222-3333-4444-555555555555@cdn.example.org:443?type=xhttp&security=tls&sni=cdn.example.org&path=%2Fapi&mode=auto&flow=xtls-rprx-vision&allowInsecure=true&extra=${extra}#XHTTP`;
  const parsed = parseVless(raw);
  assert.ok(parsed);
  const cfg = buildConfig([parsed], 21000);
  const vlessOut = cfg.outbounds.find((o: any) => o.tag === 'out-0');
  assert.ok(vlessOut);
  assert.equal(vlessOut.settings.vnext[0].users[0].flow, undefined, 'flow must be stripped on non-tcp');
  assert.equal(vlessOut.streamSettings.network, 'xhttp');
  assert.deepEqual(vlessOut.streamSettings.xhttpSettings.extra, { xPaddingBytes: '100-1000' });
  assert.equal(vlessOut.streamSettings.tlsSettings.allowInsecure, true);
});

test('parseVless supports TCP headerType=http and flow=none', () => {
  const raw =
    'vless://11111111-2222-3333-4444-555555555555@1.1.1.1:80?type=tcp&headerType=http&host=a.example.com&path=/v&flow=none#HTTP-Obfs';
  const parsed = parseVless(raw);
  assert.ok(parsed);
  assert.equal(parsed.params.flow, undefined);
  const cfg = buildConfig([parsed], 22000);
  const vlessOut = cfg.outbounds.find((o: any) => o.tag === 'out-0');
  assert.equal(vlessOut.streamSettings.tcpSettings.header.type, 'http');
});

test('parseVless rejects SSRF/private hosts and malformed reality keys', () => {
  assert.equal(isForbiddenHost('127.0.0.1'), true);
  assert.equal(isForbiddenHost('192.168.1.1'), true);
  assert.equal(isForbiddenHost('100.64.0.1'), true);
  assert.equal(isForbiddenHost('::1'), true);
  assert.equal(isForbiddenHost('example.com'), false);
  assert.equal(parseVless('vless://id@127.0.0.1:443?security=none'), null);
  assert.equal(
    parseVless(`vless://id@example.com:443?security=reality&pbk=too-short&sid=01`),
    null,
  );
  assert.equal(
    parseVless(`vless://id@example.com:443?security=reality&pbk=${VALID_PBK_URL}&sid=123`),
    null,
  );
});

test('buildConfig uses HTTP proxy inbounds, DNS routing via direct, blackhole default, and handles 200 batch', () => {
  const links = Array.from({ length: 200 }, (_, i) => {
    const p = parseVless(
      `vless://11111111-2222-3333-4444-${String(i).padStart(12, '0')}@s${i}.example.com:443?security=reality&pbk=${VALID_PBK_URL}&sni=example.com#N${i}`,
    );
    assert.ok(p);
    return p;
  });
  const cfg = buildConfig(links, 21000);
  assert.equal(cfg.inbounds.length, 200);
  assert.equal(cfg.inbounds[0].protocol, 'http');
  assert.equal(cfg.inbounds[199].port, 21199);
  assert.equal(cfg.outbounds[0].protocol, 'blackhole');
  assert.equal(cfg.outbounds[1].tag, 'direct');
  assert.equal(cfg.outbounds[2].streamSettings.sockopt.domainStrategy, 'UseIPv4');
  assert.equal(cfg.outbounds[2].streamSettings.sockopt.tcpNoDelay, true);
  assert.equal(cfg.dns.tag, 'dns-out');
  assert.equal(cfg.dns.queryStrategy, 'UseIPv4');
  assert.equal(cfg.routing.rules[0].outboundTag, 'direct');

  const v6 = parseVless(`vless://11111111-2222-3333-4444-555555555555@[2606:4700::1]:443?security=none#V6`);
  assert.ok(v6);
  const v6Cfg = buildConfig([v6], 23000);
  assert.equal(v6Cfg.outbounds[2].streamSettings.sockopt.domainStrategy, 'AsIs');
});

test('parseVless supports trojan://, vmess://, and ss:// (SIP002, legacy, SS-2022)', () => {
  const trj = parseVless('trojan://mySecretPass@trj.example.com:443?type=ws&path=%2Fws&sni=trj.example.com#Trojan-DE');
  assert.ok(trj);
  assert.equal(trj.proto, 'trojan');
  assert.equal(trj.params.security, 'tls');
  assert.equal(trj.id, 'mySecretPass');

  const vmessObj = {
    v: '2',
    ps: 'VMess-NL',
    add: 'vm.example.com',
    port: '443',
    id: '11111111-2222-3333-4444-555555555555',
    aid: '0',
    scy: 'auto',
    net: 'ws',
    type: 'none',
    host: 'vm.example.com',
    path: '/v',
    tls: 'tls',
    sni: 'vm.example.com',
  };
  const vm = parseVless('vmess://' + Buffer.from(JSON.stringify(vmessObj), 'utf8').toString('base64'));
  assert.ok(vm);
  assert.equal(vm.proto, 'vmess');
  assert.equal(vm.name, 'VMess-NL');
  assert.equal(vm.params.security, 'tls');

  const ssSip = parseVless(
    'ss://' + Buffer.from('aes-256-gcm:secret123', 'utf8').toString('base64') + '@ss1.example.com:8388#SS-SIP',
  );
  assert.ok(ssSip);
  assert.equal(ssSip.proto, 'ss');
  assert.equal(ssSip.params.method, 'aes-256-gcm');

  const ssLegacy = parseVless(
    'ss://' + Buffer.from('chacha20-ietf-poly1305:pw99@ss2.example.com:9000', 'utf8').toString('base64') + '#SS-Leg',
  );
  assert.ok(ssLegacy);
  assert.equal(ssLegacy.proto, 'ss');
  assert.equal(ssLegacy.host, 'ss2.example.com');
  assert.equal(ssLegacy.port, 9000);

  const ss2022Key = Buffer.alloc(16, 7).toString('base64');
  const ss2022 = parseVless(
    'ss://' + Buffer.from(`2022-blake3-aes-128-gcm:${ss2022Key}`, 'utf8').toString('base64') + '@ss3.example.com:443#SS22',
  );
  assert.ok(ss2022);
  assert.equal(ss2022.params.method, '2022-blake3-aes-128-gcm');

  // Reject SS with unsupported external plugin or bad SS-2022 key length
  assert.equal(parseVless('ss://YWVzLTI1Ni1nY206cHc=@ss1.example.com:443?plugin=obfs-local#BadPlugin'), null);
  assert.equal(
    parseVless('ss://' + Buffer.from('2022-blake3-aes-128-gcm:tooShort', 'utf8').toString('base64') + '@ss3.example.com:443'),
    null,
  );

  const cfg = buildConfig([trj, vm, ssSip, ss2022], 24000);
  assert.equal(cfg.outbounds[2].protocol, 'trojan');
  assert.equal(cfg.outbounds[2].settings.servers[0].password, 'mySecretPass');
  assert.equal(cfg.outbounds[3].protocol, 'vmess');
  assert.equal(cfg.outbounds[4].protocol, 'shadowsocks');
  assert.equal(cfg.outbounds[5].protocol, 'shadowsocks');
});

test('parseVless supports Xray 26 vcn, pcs, fm (finalmask), hellochrome_auto, and hysteria2/hy2', () => {
  const fmJson = JSON.stringify({
    tcp: [{ type: 'fragment', settings: { packets: 'tlshello', length: '10-20', delay: '0' } }],
  });
  const wsLink = parseVless(
    `vless://11111111-1111-1111-1111-111111111111@198.51.100.10:443?type=ws&security=tls&sni=example.org&host=example.org&fp=hellochrome_auto&vcn=cdn.example.net&pcs=deadbeef&fm=${encodeURIComponent(fmJson)}#WS-FM`,
  );
  assert.ok(wsLink);
  const hy2Full = parseVless(
    `hysteria2://synth-auth-token@hy2.example.org:1443?alpn=h3&sni=hy2.example.org&vcn=cert.example.org&fm=${encodeURIComponent('{"quicParams":{"congestion":"bbr"}}')}#HY2-Full`,
  );
  assert.ok(hy2Full);
  assert.equal(hy2Full.proto, 'hy2');
  assert.equal(hy2Full.port, 1443);

  const hy2Short = parseVless('hy2://synth-pass@203.0.113.5?sni=hy2.example.net#HY2-Short');
  assert.ok(hy2Short);
  assert.equal(hy2Short.proto, 'hy2');
  assert.equal(hy2Short.port, 443);

  const cfg = buildConfig([wsLink, hy2Full, hy2Short], 25000);
  const wsOut = cfg.outbounds[2] as any;
  assert.equal(wsOut.streamSettings.tlsSettings.verifyPeerCertByName, 'cdn.example.net');
  assert.equal(wsOut.streamSettings.tlsSettings.pinnedPeerCertSha256, 'deadbeef');
  assert.equal(wsOut.streamSettings.tlsSettings.fingerprint, 'hellochrome_auto');
  assert.equal(wsOut.streamSettings.finalmask.tcp[0].type, 'fragment');

  const hyOut = cfg.outbounds[3] as any;
  assert.equal(hyOut.protocol, 'hysteria');
  assert.equal(hyOut.settings.version, 2);
  assert.equal(hyOut.settings.address, 'hy2.example.org');
  assert.equal(hyOut.settings.port, 1443);
  assert.equal(hyOut.streamSettings.network, 'hysteria');
  assert.equal(hyOut.streamSettings.hysteriaSettings.version, 2);
  assert.equal(hyOut.streamSettings.hysteriaSettings.auth, 'synth-auth-token');
  assert.equal(hyOut.streamSettings.tlsSettings.verifyPeerCertByName, 'cert.example.org');
  assert.equal(hyOut.streamSettings.finalmask.quicParams.congestion, 'bbr');
});

test('score ranks faster and lower-latency servers higher', () => {
  assert.equal(score(null, 50, 1), 0);
  const fast = score(120, 45, 1);
  const slow = score(1100, 2, 0.5);
  assert.ok(fast > slow && fast <= 100 && slow >= 0);
});

test('makeRowComparator breaks equal score ties by speed DESC then latency ASC, dead always last', () => {
  const row = (name: string, patch: Partial<SortableRow>): SortableRow => ({
    ok: true,
    score: 50,
    lat: 300,
    avg: 300,
    mbps: null,
    tested: false,
    sum: 1,
    runs: 1,
    link: { name },
    ...patch,
  });

  const rows = [
    row('dead', { ok: false, score: 0, lat: null, avg: null }),
    row('slow-speed', { score: 75, mbps: 12.5, tested: true, avg: 200 }),
    row('fast-speed', { score: 75, mbps: 42.0, tested: true, avg: 250 }),
    row('untested-slow-lat', { score: 75, mbps: null, tested: false, avg: 400 }),
    row('untested-fast-lat', { score: 75, mbps: null, tested: false, avg: 180 }),
    row('higher-score', { score: 85, mbps: 10, tested: true, avg: 300 }),
  ];

  const sorted = [...rows].sort(makeRowComparator('score')).map(r => r.link.name);
  assert.deepEqual(sorted, [
    'higher-score',
    'fast-speed',
    'slow-speed',
    'untested-fast-lat',
    'untested-slow-lat',
    'dead',
  ]);
});

test('Android background-crash audit guards remain in place', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const appSrc = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8');
  assert.equal(appSrc.includes('removeClippedSubviews'), false, 'removeClippedSubviews causes Android FlatList resume crashes');
  const ktSrc = fs.readFileSync(
    path.join(root, 'modules', 'vless-tester', 'android', 'src', 'main', 'java', 'expo', 'modules', 'vlesstester', 'VlessTesterModule.kt'),
    'utf8',
  );
  assert.ok(ktSrc.includes('OnActivityEntersBackground'), 'Kotlin module must track background state');
  assert.ok(ktSrc.includes('inForeground.get()'), 'sendEvent must be gated on foreground state');
  assert.ok(ktSrc.includes('procLock'), 'proc lifecycle must be synchronized');
});

test('VPN bypass relay and v2RayTun switch guards are in place', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const modDir = path.join(root, 'modules', 'vless-tester', 'android', 'src', 'main');
  const ktDir = path.join(modDir, 'java', 'expo', 'modules', 'vlesstester');
  const testerKt = fs.readFileSync(path.join(ktDir, 'VlessTesterModule.kt'), 'utf8');
  const relayKt = fs.readFileSync(path.join(ktDir, 'LocalBypassRelay.kt'), 'utf8');
  const switchKt = fs.readFileSync(path.join(ktDir, 'V2RayTunSwitchService.kt'), 'utf8');
  const manifest = fs.readFileSync(path.join(modDir, 'AndroidManifest.xml'), 'utf8');

  assert.ok(testerKt.includes('TRANSPORT_VPN'), 'must detect active VPN transport');
  assert.ok(testerKt.includes('LocalBypassRelay'), 'must start local bypass relay when allowBypass works');
  assert.ok(testerKt.includes('dialerProxy'), 'must route Xray outbounds via bypass relay');
  assert.ok(testerKt.includes('unresolved'), 'must preserve FakeIP/unresolved domains under VPN');
  assert.ok(testerKt.includes('switchInV2RayTun'), 'must expose switchInV2RayTun');
  assert.ok(testerKt.includes('openV2RayTunBypass'), 'must expose openV2RayTunBypass');
  assert.ok(testerKt.includes('runOnQueue(Queues.MAIN)'), 'UI actions must run on MAIN queue without waiting for scans');
  assert.ok(testerKt.includes('runOnQueue(ioScope)'), 'blocking scan functions must run on IO pool');
  assert.ok(testerKt.includes('getSystemInsets'), 'must provide native WindowInsets for edge-to-edge Android');
  assert.ok(testerKt.includes('getSwitchHelperState'), 'must distinguish killed AccessibilityService from disabled');
  assert.ok(testerKt.includes('inForeground.get()'), 'events must stay gated on foreground');

  assert.ok(relayKt.includes('bindSocket'), 'LocalBypassRelay must bind sockets to physical Network');
  assert.ok(switchKt.includes('com.v2raytun.android'), 'Switch service must target com.v2raytun.android');
  assert.ok(switchKt.includes('activeInstance'), 'Switch service must track live instance');
  assert.ok(switchKt.includes('fun kick()'), 'Switch service must actively kick pending task');
  assert.ok(switchKt.includes('OPEN_BYPASS'), 'Switch service must support direct jump to Bypass Mode');
  assert.equal(switchKt.includes('GLOBAL_ACTION_BACK'), false, 'must never call GLOBAL_ACTION_BACK (can close v2RayTun or app on cold start)');
  assert.ok(switchKt.includes('BYPASS_TIMEOUT_MS'), 'bypass navigation must wait patiently for large app lists');
  assert.ok(switchKt.includes('findToolbarUpButton'), 'in-app navigation must only use toolbar up button');
  assert.ok(switchKt.includes('findAccessibilityNodeInfosByViewId'), 'must query full tv_name list without 600-node truncation');
  assert.ok(switchKt.includes('ID_INFO_CONTAINER'), 'must match server rows via info_container to avoid subscription header false positives');
  const stepSearchBody = switchKt.slice(switchKt.indexOf('private fun stepSearch'), switchKt.indexOf('private fun stepEnsureConnected'));
  assert.equal(stepSearchBody.includes('openImportFallback'), false, 'stepSearch must not auto-import duplicates when a node is not found');
  assert.ok(switchKt.includes('ACTION_SCROLL_BACKWARD'), 'must scroll both directions when searching server list');
  const signingPlugin = fs.readFileSync(path.join(root, 'plugins', 'withReleaseSigning.js'), 'utf8');
  assert.ok(signingPlugin.includes('enableV3Signing true'), 'release APK must enable v3 signing');
  assert.ok(signingPlugin.includes('SYSTEM_ALERT_WINDOW'), 'release manifest plugin must remove SYSTEM_ALERT_WINDOW');
  assert.ok(manifest.includes('<queries>'), 'AndroidManifest must declare package queries');
  assert.ok(manifest.includes('com.v2raytun.android'), 'AndroidManifest must query com.v2raytun.android');
  assert.ok(manifest.includes('V2RayTunSwitchService'), 'AndroidManifest must register switch service');

  const appSrc = fs.readFileSync(path.join(root, 'App.tsx'), 'utf8');
  assert.ok(appSrc.includes('selectAndTest'), 'App.tsx must support in-place selectAndTest flow');
  assert.ok(appSrc.includes('fixedSelectedWrap'), 'App.tsx must pin SelectedCard above FlatList');
  assert.ok(appSrc.includes('getSystemInsets'), 'App.tsx must apply native system insets');
  assert.ok(appSrc.includes('switchHelperKilled'), 'App.tsx must surface stopped AccessibilityService warning');
});

test('theme audit: all 3 themes complete and zero hardcoded theme hexes in UI files', () => {
  assert.equal(DEFAULT_THEME, 'journey');
  assert.deepEqual(
    THEME_OPTIONS.map(t => t.id),
    ['journey', 'light', 'classic'],
  );
  const keys = Object.keys(THEMES.journey).sort();
  assert.deepEqual(Object.keys(THEMES.light).sort(), keys);
  assert.deepEqual(Object.keys(THEMES.classic).sort(), keys);
  assert.equal(THEMES.light.isDark, false);
  assert.equal(THEMES.light.statusBar, 'dark');
  assert.equal(THEMES.light.surface, '#FFFFFF');
  assert.equal(THEMES.journey.bg, '#0A111F');
  assert.equal(THEMES.classic.bg, '#0C0C0F');

  const root = path.resolve(import.meta.dirname, '..');
  const uiFiles = [
    path.join(root, 'App.tsx'),
    path.join(root, 'src', 'components', 'ErrorBoundary.tsx'),
    path.join(root, 'src', 'components', 'JourneyBackdrop.tsx'),
    path.join(root, 'src', 'components', 'UiControls.tsx'),
    path.join(root, 'src', 'components', 'ResultItem.tsx'),
    path.join(root, 'src', 'components', 'SelectedCard.tsx'),
  ];
  const hexLiteral = /['"`]#[0-9a-fA-F]{3,8}['"`]/g;
  for (const file of uiFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const matches = src.match(hexLiteral);
    assert.equal(
      matches,
      null,
      `Hardcoded hex color literal found in ${path.basename(file)}: ${matches?.join(', ')}`,
    );
  }
});
