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

test('Neuro-Slider theme audit: all 3 themes complete and zero hardcoded theme hexes in UI files', () => {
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
