export type ProxyProto = 'vless' | 'trojan' | 'vmess' | 'ss' | 'hy2';

export type Vless = {
  proto: ProxyProto;
  raw: string;
  name: string;
  id: string; // UUID для vless/vmess, password для trojan/ss
  host: string;
  port: number;
  params: Record<string, string>;
};

const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

function decodeBase64Utf8(input: string): string | null {
  try {
    const clean = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    if (!clean || !/^[A-Za-z0-9+/=]+$/.test(clean)) return null;
    const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    const bin = atob(padded);
    if (!/[\x80-\xff]/.test(bin)) return bin;
    try {
      return decodeURIComponent(
        bin.replace(/[\s\S]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')),
      );
    } catch {
      return bin;
    }
  } catch {
    return null;
  }
}

const NETS = new Set(['tcp', 'raw', 'ws', 'grpc', 'httpupgrade', 'xhttp', 'splithttp', 'http', 'h2', 'kcp']);
const SECS = new Set(['none', 'tls', 'reality']);
const FLOWS = new Set(['xtls-rprx-vision', 'xtls-rprx-vision-udp443']);
const KCP_HEADERS = new Set(['none', 'srtp', 'utp', 'wechat-video', 'dtls', 'wireguard', 'dns']);
const VMESS_CIPHERS = new Set(['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none', 'zero']);
const SS_CIPHERS = new Set([
  'aes-128-gcm',
  'aes-256-gcm',
  'chacha20-poly1305',
  'chacha20-ietf-poly1305',
  'xchacha20-poly1305',
  'xchacha20-ietf-poly1305',
  '2022-blake3-aes-128-gcm',
  '2022-blake3-aes-256-gcm',
  '2022-blake3-chacha20-poly1305',
  'none',
  'plain',
]);

const MAX_RAW = 6144;
const MAX_NAME = 120;

const HOSTNAME_RE =
  /^(?=.{1,253}\.?$)[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62})(?:\.[A-Za-z0-9_](?:[A-Za-z0-9_-]{0,62}))*\.?$/;
const IPV6_RE = /^[0-9A-Fa-f:.]+$/;

/**
 * Адреса, на которые чекер ходить не должен: loopback, локальная сеть, link-local, multicast,
 * «хитрые» записи IP (десятичные/восьмеричные). Иначе вредная подписка заставит телефон
 * стучаться в его же локальные сервисы, в роутер или в порты самого xray (петля).
 */
export function isForbiddenHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h.includes(':')) {
    if (!IPV6_RE.test(h)) return true;
    return (
      h === '::' ||
      h === '::1' ||
      h.startsWith('::ffff:') ||
      /^f[cd]/.test(h) ||
      /^fe[89ab]/.test(h) ||
      /^ff/.test(h) ||
      /^0*:0*:0*:0*:0*:0*:0*:0*1?$/.test(h)
    );
  }
  if (/^0x/i.test(h) || /^[\d.]+$/.test(h)) {
    const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return true;
    const o = m.slice(1).map(Number);
    if (o.some(x => x > 255) || m.slice(1).some(x => x.length > 1 && x.startsWith('0'))) return true;
    const [a, b] = o;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  return !HOSTNAME_RE.test(h);
}

/** Приводит base64 / base64url ключа Reality (32 байта) к каноническому base64url без «=». */
function normalizePbk(raw: string | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return /^[A-Za-z0-9_-]{43}$/.test(cleaned) ? cleaned : null;
}

function parseExtraJson(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function parseQueryParams(query: string): Record<string, string> {
  // Не заменяем '+' на пробел: в base64-ключах (pbk) и путях '+' - значимый символ.
  const params: Record<string, string> = Object.create(null);
  for (const kv of query.split('&')) {
    if (!kv) continue;
    const i = kv.indexOf('=');
    const k = dec(i < 0 ? kv : kv.slice(0, i)).trim();
    if (!k) continue;
    params[k] = i < 0 ? '' : dec(kv.slice(i + 1));
  }
  return params;
}

function cleanName(raw: string, fallbackHost: string, port: number): string {
  const n = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_NAME);
  return n || `${fallbackHost}:${port}`;
}

function validateStreamParams(params: Record<string, string>, defaultSec: string): boolean {
  const net = (params.type || 'tcp').trim().toLowerCase();
  if (!NETS.has(net)) return false;
  params.type = net;

  const sec = (params.security || defaultSec).trim().toLowerCase();
  if (!SECS.has(sec)) return false;
  params.security = sec;

  if (sec === 'reality') {
    const pbk = normalizePbk(params.pbk);
    if (!pbk) return false;
    params.pbk = pbk;
    const sid = (params.sid ?? '').trim();
    if (!/^([0-9a-f]{2}){0,8}$/i.test(sid)) return false;
    params.sid = sid;
  }

  const hdr = (params.headerType ?? 'none').trim().toLowerCase();
  if (net === 'kcp') {
    if (!KCP_HEADERS.has(hdr)) return false;
    params.headerType = hdr;
  } else if (net === 'tcp' || net === 'raw') {
    if (hdr !== 'none' && hdr !== 'http') return false;
    params.headerType = hdr;
  } else if (hdr && hdr !== 'none') {
    params.headerType = 'none';
  }
  return true;
}

function parseVlessOrTrojan(s: string, proto: 'vless' | 'trojan'): Vless | null {
  const prefixLen = proto === 'vless' ? 8 : 9;
  const h = s.indexOf('#');
  const rawName = h >= 0 ? dec(s.slice(h + 1).replace(/\+/g, ' ')) : '';
  const body = s.slice(prefixLen, h >= 0 ? h : undefined);
  const q = body.indexOf('?');
  const main = q >= 0 ? body.slice(0, q) : body;
  const query = q >= 0 ? body.slice(q + 1) : '';
  const at = main.lastIndexOf('@');
  if (at < 0) return null;

  const id = dec(main.slice(0, at)).trim();
  const m = main
    .slice(at + 1)
    .replace(/\/+$/, '')
    .match(/^(\[[^\]]+\]|[^:/?#\[\]@]+):(\d{1,5})$/);
  if (!m) return null;

  const params = parseQueryParams(query);
  if (!validateStreamParams(params, proto === 'trojan' ? 'tls' : 'none')) return null;

  if (proto === 'vless') {
    const flowRaw = (params.flow ?? '').trim().toLowerCase();
    if (flowRaw && flowRaw !== 'none') {
      if (!FLOWS.has(flowRaw)) return null;
      params.flow = flowRaw;
    } else {
      delete params.flow;
    }
    const enc = (params.encryption ?? 'none').trim();
    if (enc.length > 512 || /[\s"\\]/.test(enc)) return null;
    params.encryption = enc || 'none';
  }

  const port = parseInt(m[2], 10);
  if (!id || id.length > 256 || /[\r\n"\\]/.test(id) || !port || port > 65535) return null;
  if (proto === 'vless' && /\s/.test(id)) return null;
  const host = m[1].replace(/^\[|\]$/g, '');
  if (isForbiddenHost(host)) return null;

  return { proto, raw: s, name: cleanName(rawName, m[1], port), id, host, port, params };
}

function parseVmess(s: string): Vless | null {
  const payload = s.slice(8).split('#')[0]?.trim() ?? '';
  const jsonStr = decodeBase64Utf8(payload);
  if (!jsonStr) return null;
  let obj: any;
  try {
    obj = JSON.parse(jsonStr);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;

  const host = String(obj.add ?? '').trim().replace(/^\[|\]$/g, '');
  const port = parseInt(String(obj.port ?? ''), 10);
  const id = String(obj.id ?? '').trim();
  if (!host || !id || id.length > 128 || /[\s"\\]/.test(id) || !port || port > 65535) return null;
  if (isForbiddenHost(host)) return null;

  const params: Record<string, string> = Object.create(null);
  params.type = String(obj.net || 'tcp').trim().toLowerCase();
  const tlsRaw = String(obj.tls || 'none').trim().toLowerCase();
  params.security = tlsRaw === 'tls' ? 'tls' : tlsRaw === 'reality' ? 'reality' : 'none';
  if (obj.type) params.headerType = String(obj.type).trim().toLowerCase();
  if (obj.host) params.host = String(obj.host).trim();
  if (obj.path) params.path = String(obj.path);
  if (obj.sni) params.sni = String(obj.sni).trim();
  if (obj.alpn) params.alpn = String(obj.alpn).trim();
  if (obj.fp) params.fp = String(obj.fp).trim();
  if (obj.pbk) params.pbk = String(obj.pbk).trim();
  if (obj.sid) params.sid = String(obj.sid).trim();
  if (obj.spx) params.spx = String(obj.spx);
  if (obj.path && params.type === 'grpc') params.serviceName = String(obj.path);
  if (obj.type && params.type === 'grpc') params.mode = String(obj.type).trim().toLowerCase();
  if (obj.allowInsecure === true || obj.allowInsecure === 1 || obj.allowInsecure === '1') {
    params.allowInsecure = '1';
  }

  const scy = String(obj.scy || 'auto').trim().toLowerCase();
  params.scy = VMESS_CIPHERS.has(scy) ? scy : 'auto';

  if (!validateStreamParams(params, 'none')) return null;

  return {
    proto: 'vmess',
    raw: s,
    name: cleanName(String(obj.ps ?? ''), host, port),
    id,
    host,
    port,
    params,
  };
}

function isValidSs2022Password(method: string, password: string): boolean {
  const expectedBytes = method === '2022-blake3-aes-128-gcm' ? 16 : 32;
  const parts = password.split(':');
  if (!parts.length || parts.length > 2) return false;
  for (const p of parts) {
    try {
      const bin = atob(p.trim());
      if (bin.length !== expectedBytes) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function parseShadowsocks(s: string): Vless | null {
  const h = s.indexOf('#');
  const rawName = h >= 0 ? dec(s.slice(h + 1).replace(/\+/g, ' ')) : '';
  const body = s.slice(5, h >= 0 ? h : undefined);
  const q = body.indexOf('?');
  const main = q >= 0 ? body.slice(0, q) : body;
  const query = q >= 0 ? body.slice(q + 1) : '';

  const qParams = parseQueryParams(query);
  // Внешние SIP002-плагины (obfs-local, v2ray-plugin) в libxray.so не запускаются
  if (qParams.plugin && qParams.plugin.trim()) return null;

  let method = '';
  let password = '';
  let hostPort = '';

  const at = main.lastIndexOf('@');
  if (at >= 0) {
    // SIP002: ss://<base64(method:pass)>@host:port или ss://method:pass@host:port
    const userInfoRaw = main.slice(0, at);
    hostPort = main.slice(at + 1);
    const decodedUser = userInfoRaw.includes(':') ? dec(userInfoRaw) : decodeBase64Utf8(dec(userInfoRaw));
    if (!decodedUser) return null;
    const colon = decodedUser.indexOf(':');
    if (colon < 0) return null;
    method = decodedUser.slice(0, colon).trim().toLowerCase();
    password = decodedUser.slice(colon + 1);
  } else {
    // Legacy: ss://<base64(method:pass@host:port)>
    const decodedAll = decodeBase64Utf8(main);
    if (!decodedAll) return null;
    const at2 = decodedAll.lastIndexOf('@');
    if (at2 < 0) return null;
    const userPart = decodedAll.slice(0, at2);
    hostPort = decodedAll.slice(at2 + 1);
    const colon = userPart.indexOf(':');
    if (colon < 0) return null;
    method = userPart.slice(0, colon).trim().toLowerCase();
    password = userPart.slice(colon + 1);
  }

  if (!SS_CIPHERS.has(method) || !password || password.length > 256 || /[\r\n]/.test(password)) return null;
  if (method.startsWith('2022-blake3-') && !isValidSs2022Password(method, password)) return null;

  const m = hostPort
    .replace(/\/+$/, '')
    .match(/^(\[[^\]]+\]|[^:/?#\[\]@]+):(\d{1,5})$/);
  if (!m) return null;
  const port = parseInt(m[2], 10);
  if (!port || port > 65535) return null;
  const host = m[1].replace(/^\[|\]$/g, '');
  if (isForbiddenHost(host)) return null;

  const params: Record<string, string> = Object.create(null);
  params.type = 'tcp';
  params.security = 'none';
  params.method = method;

  return {
    proto: 'ss',
    raw: s,
    name: cleanName(rawName, m[1], port),
    id: password,
    host,
    port,
    params,
  };
}

function parseHysteria2(s: string): Vless | null {
  const h = s.indexOf('#');
  const rawName = h >= 0 ? dec(s.slice(h + 1).replace(/\+/g, ' ')) : '';
  const body = s.replace(/^(?:hysteria2|hy2):\/\//i, '').slice(0, h >= 0 ? h - s.indexOf('://') - 3 : undefined);
  const q = body.indexOf('?');
  const main = q >= 0 ? body.slice(0, q) : body;
  const query = q >= 0 ? body.slice(q + 1) : '';
  const at = main.lastIndexOf('@');
  if (at < 0) return null;

  const auth = dec(main.slice(0, at)).trim();
  const hostPortRaw = main.slice(at + 1).replace(/\/+$/, '');
  const m = hostPortRaw.match(/^(\[[^\]]+\]|[^:/?#\[\]@]+)(?::(\d{1,5}))?$/);
  if (!m) return null;

  const hostRaw = m[1];
  const host = hostRaw.replace(/^\[|\]$/g, '');
  const port = m[2] ? parseInt(m[2], 10) : 443;
  if (!auth || auth.length > 256 || /[\r\n"\\]/.test(auth) || !port || port > 65535) return null;
  if (isForbiddenHost(host)) return null;

  const params = parseQueryParams(query);
  params.type = 'hysteria';
  params.security = 'tls';
  params.alpn = (params.alpn || 'h3').trim() || 'h3';

  return {
    proto: 'hy2',
    raw: s,
    name: cleanName(rawName, hostRaw, port),
    id: auth,
    host,
    port,
    params,
  };
}

/** Универсальный разбор прокси-ссылки: vless://, trojan://, vmess://, ss://, hysteria2://, hy2://. */
export function parseVless(raw: string): Vless | null {
  if (typeof raw !== 'string') return null;
  const s = raw
    .trim()
    .replace(/^["'`<]+|["'`>,;]+$/g, '')
    .replace(/&amp;/gi, '&');
  if (!s || s.length > MAX_RAW) return null;

  if (/^vless:\/\//i.test(s)) return parseVlessOrTrojan(s, 'vless');
  if (/^trojan:\/\//i.test(s)) return parseVlessOrTrojan(s, 'trojan');
  if (/^vmess:\/\//i.test(s)) return parseVmess(s);
  if (/^ss:\/\//i.test(s)) return parseShadowsocks(s);
  if (/^(?:hysteria2|hy2):\/\//i.test(s)) return parseHysteria2(s);
  return null;
}

export const parseProxy = parseVless;

function firstHost(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const v = raw.split(',')[0]?.trim();
  return v || undefined;
}

function isTruthy(raw: string | undefined): boolean {
  if (!raw) return false;
  const v = raw.trim().toLowerCase();
  return v === '1' || v === 'true';
}

function stream(p: Record<string, string>, host: string) {
  let net = p.type || 'tcp';
  if (net === 'raw') net = 'tcp';
  if (net === 'splithttp') net = 'xhttp';
  if (net === 'h2') net = 'http';
  const sec = p.security || 'none';
  const s: Record<string, any> = {
    network: net,
    security: sec,
    // Явный domainStrategy заставляет Xray использовать наш dns.hosts / dns.servers
    // вместо системного /etc/resolv.conf (которого нет на Android).
    sockopt: {
      domainStrategy: host.includes(':') ? 'AsIs' : 'UseIPv4',
      tcpNoDelay: true,
    },
  };

  if (sec === 'tls') {
    const alpn = p.alpn
      ? p.alpn
          .split(',')
          .map(x => x.trim())
          .filter(Boolean)
      : undefined;
    const vcn = (p.vcn || p.verifyPeerCertByName || '').trim();
    const pcs = (p.pcs || p.pinnedPeerCertSha256 || '').trim();
    s.tlsSettings = {
      serverName: (p.sni || '').trim() || firstHost(p.host),
      fingerprint: (p.fp || '').trim() || undefined,
      alpn: alpn && alpn.length ? alpn : undefined,
      allowInsecure: isTruthy(p.allowInsecure) || isTruthy(p.insecure) ? true : undefined,
      verifyPeerCertByName: vcn || undefined,
      pinnedPeerCertSha256: pcs || undefined,
    };
  }

  if (sec === 'reality') {
    s.realitySettings = {
      serverName: (p.sni || '').trim() || firstHost(p.host) || '',
      fingerprint: (p.fp || '').trim() || 'chrome',
      publicKey: p.pbk,
      shortId: p.sid || '',
      spiderX: p.spx || '',
      mldsa65Verify: (p.pqv || '').trim() || undefined,
    };
  }

  if (net === 'tcp' && p.headerType === 'http') {
    const hosts = p.host
      ? p.host
          .split(',')
          .map(x => x.trim())
          .filter(Boolean)
      : undefined;
    const paths = p.path
      ? p.path
          .split(',')
          .map(x => x.trim())
          .filter(Boolean)
      : ['/'];
    s.tcpSettings = {
      header: {
        type: 'http',
        request: {
          version: '1.1',
          method: 'GET',
          path: paths.length ? paths : ['/'],
          headers: hosts && hosts.length ? { Host: hosts } : undefined,
        },
      },
    };
  }

  if (net === 'ws') {
    s.wsSettings = { path: p.path || '/', host: firstHost(p.host) };
  }

  if (net === 'grpc') {
    s.grpcSettings = {
      serviceName: p.serviceName || '',
      authority: (p.authority || '').trim() || undefined,
      multiMode: p.mode === 'multi',
    };
  }

  if (net === 'httpupgrade') {
    s.httpupgradeSettings = { path: p.path || '/', host: firstHost(p.host) };
  }

  if (net === 'xhttp') {
    const extra = parseExtraJson(p.extra);
    s.xhttpSettings = {
      path: p.path || '/',
      host: firstHost(p.host),
      mode: (p.mode || '').trim() || undefined,
      extra,
    };
  }

  if (net === 'http') {
    const hosts = p.host
      ? p.host
          .split(',')
          .map(x => x.trim())
          .filter(Boolean)
      : undefined;
    s.httpSettings = {
      path: p.path || '/',
      host: hosts && hosts.length ? hosts : undefined,
    };
  }

  if (net === 'kcp') {
    s.kcpSettings = {
      header: { type: p.headerType || 'none' },
      seed: p.seed || undefined,
    };
  }

  const fm = parseExtraJson(p.fm || p.finalmask);
  if (fm) {
    s.finalmask = fm;
  }

  return s;
}

function buildOutbound(l: Vless, tag: string) {
  if (l.proto === 'hy2') {
    const p = l.params;
    const alpn = p.alpn
      ? p.alpn
          .split(',')
          .map(x => x.trim())
          .filter(Boolean)
      : ['h3'];
    const vcn = (p.vcn || p.verifyPeerCertByName || '').trim();
    const pcs = (p.pcs || p.pinnedPeerCertSha256 || '').trim();
    const fm = parseExtraJson(p.fm || p.finalmask);
    const ss: Record<string, any> = {
      network: 'hysteria',
      security: 'tls',
      hysteriaSettings: { version: 2, auth: l.id },
      tlsSettings: {
        serverName: (p.sni || '').trim() || l.host,
        alpn: alpn.length ? alpn : ['h3'],
        allowInsecure: isTruthy(p.allowInsecure) || isTruthy(p.insecure) ? true : undefined,
        verifyPeerCertByName: vcn || undefined,
        pinnedPeerCertSha256: pcs || undefined,
      },
      sockopt: {
        domainStrategy: l.host.includes(':') ? 'AsIs' : 'UseIPv4',
      },
    };
    if (fm) ss.finalmask = fm;
    return {
      tag,
      protocol: 'hysteria',
      settings: { version: 2, address: l.host, port: l.port },
      streamSettings: ss,
    };
  }
  if (l.proto === 'trojan') {
    return {
      tag,
      protocol: 'trojan',
      settings: {
        servers: [{ address: l.host, port: l.port, password: l.id }],
      },
      streamSettings: stream(l.params, l.host),
    };
  }
  if (l.proto === 'vmess') {
    return {
      tag,
      protocol: 'vmess',
      settings: {
        vnext: [
          {
            address: l.host,
            port: l.port,
            users: [{ id: l.id, security: l.params.scy || 'auto', alterId: 0 }],
          },
        ],
      },
      streamSettings: stream(l.params, l.host),
    };
  }
  if (l.proto === 'ss') {
    return {
      tag,
      protocol: 'shadowsocks',
      settings: {
        servers: [
          {
            address: l.host,
            port: l.port,
            method: l.params.method || 'aes-256-gcm',
            password: l.id,
          },
        ],
      },
      streamSettings: {
        network: 'tcp',
        security: 'none',
        sockopt: {
          domainStrategy: l.host.includes(':') ? 'AsIs' : 'UseIPv4',
          tcpNoDelay: true,
        },
      },
    };
  }

  // vless
  const net = l.params.type || 'tcp';
  const sec = l.params.security || 'none';
  const allowFlow = (net === 'tcp' || net === 'raw') && (sec === 'tls' || sec === 'reality');
  return {
    tag,
    protocol: 'vless',
    settings: {
      vnext: [
        {
          address: l.host,
          port: l.port,
          users: [
            {
              id: l.id,
              encryption: l.params.encryption || 'none',
              flow: allowFlow ? l.params.flow || undefined : undefined,
            },
          ],
        },
      ],
    },
    streamSettings: stream(l.params, l.host),
  };
}

/**
 * Один процесс xray: N HTTP-прокси входов 127.0.0.1:basePort+i, каждый жестко привязан к своему outbound
 * (vless / trojan / vmess / shadowsocks).
 */
export function buildConfig(links: Vless[], basePort: number) {
  if (basePort + links.length - 1 > 65535) {
    throw new Error('слишком много серверов для одного запуска ядра');
  }
  const inbounds: any[] = [];
  const outbounds: any[] = [
    { tag: 'block', protocol: 'blackhole' },
    { tag: 'direct', protocol: 'freedom', settings: { domainStrategy: 'UseIPv4' } },
  ];
  const rules: any[] = [{ type: 'field', inboundTag: ['dns-out'], outboundTag: 'direct' }];

  links.forEach((l, i) => {
    inbounds.push({
      tag: `in-${i}`,
      listen: '127.0.0.1',
      port: basePort + i,
      protocol: 'http',
      settings: { allowTransparent: false },
    });
    outbounds.push(buildOutbound(l, `out-${i}`));
    rules.push({ type: 'field', inboundTag: [`in-${i}`], outboundTag: `out-${i}` });
  });

  return {
    log: { loglevel: 'none' },
    dns: {
      tag: 'dns-out',
      queryStrategy: 'UseIPv4',
      servers: ['1.1.1.1', '8.8.8.8', '77.88.8.8', '223.5.5.5'],
    },
    inbounds,
    outbounds,
    routing: { domainStrategy: 'AsIs', rules },
  };
}
