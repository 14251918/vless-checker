import { requireOptionalNativeModule } from 'expo';

// Модуль есть только в Android-сборке. Без него приложение открывается нормально,
// а понятная ошибка появляется в статусе при попытке проверки.
const M = requireOptionalNativeModule('VlessTester');
const need = () => {
  if (!M) throw new Error('Модуль проверки доступен только в Android-сборке приложения');
  return M;
};

export type VpnMode = 'none' | 'excluded' | 'bypass' | 'routed';

export type NetworkInfo = {
  isCellular: boolean;
  hasIPv4: boolean;
  hasIPv6: boolean;
  label: string;
  vpnOnDevice: boolean;
  activeIsVpn: boolean;
  canBypassVpn: boolean;
  vpnMode: VpnMode;
};

const DEFAULT_NET: NetworkInfo = {
  isCellular: false,
  hasIPv4: true,
  hasIPv6: false,
  label: 'Сеть',
  vpnOnDevice: false,
  activeIsVpn: false,
  canBypassVpn: false,
  vpnMode: 'none',
};

export const findFreeBasePort = async (count: number): Promise<number> =>
  need().findFreeBasePort(count);

export const getNetworkInfo = async (): Promise<NetworkInfo> => {
  if (!M) return DEFAULT_NET;
  try {
    const parsed = JSON.parse(await M.getNetworkInfo());
    return {
      ...DEFAULT_NET,
      ...parsed,
    };
  } catch {
    return DEFAULT_NET;
  }
};

export const isV2RayTunInstalled = async (): Promise<boolean> => {
  if (!M || typeof M.isV2RayTunInstalled !== 'function') return false;
  try {
    return Boolean(await M.isV2RayTunInstalled());
  } catch {
    return false;
  }
};

export type SystemInsets = {
  top: number;
  bottom: number;
};

export const getSystemInsets = async (): Promise<SystemInsets> => {
  if (!M || typeof M.getSystemInsets !== 'function') return { top: 0, bottom: 0 };
  try {
    const parsed = JSON.parse(await M.getSystemInsets());
    return {
      top: Math.max(0, Number(parsed?.top) || 0),
      bottom: Math.max(0, Number(parsed?.bottom) || 0),
    };
  } catch {
    return { top: 0, bottom: 0 };
  }
};

export const isSwitchHelperEnabled = async (): Promise<boolean> => {
  if (!M || typeof M.isSwitchHelperEnabled !== 'function') return false;
  try {
    return Boolean(await M.isSwitchHelperEnabled());
  } catch {
    return false;
  }
};

export type SwitchHelperState = {
  enabled: boolean;
  running: boolean;
};

export const getSwitchHelperState = async (): Promise<SwitchHelperState> => {
  if (!M || typeof M.getSwitchHelperState !== 'function') {
    const on = await isSwitchHelperEnabled();
    return { enabled: on, running: on };
  }
  try {
    const parsed = JSON.parse(await M.getSwitchHelperState());
    return {
      enabled: Boolean(parsed?.enabled),
      running: Boolean(parsed?.running),
    };
  } catch {
    return { enabled: false, running: false };
  }
};

export type SwitchStatus = {
  status: 'idle' | 'searching' | 'switched' | 'imported' | 'not_found' | 'timeout' | string;
  message: string;
  at: number;
};

export const getLastSwitchStatus = async (): Promise<SwitchStatus> => {
  if (!M || typeof M.getLastSwitchStatus !== 'function') {
    return { status: 'idle', message: '', at: 0 };
  }
  try {
    const parsed = JSON.parse(await M.getLastSwitchStatus());
    return {
      status: String(parsed?.status || 'idle'),
      message: String(parsed?.message || ''),
      at: Number(parsed?.at) || 0,
    };
  } catch {
    return { status: 'idle', message: '', at: 0 };
  }
};

export const openAccessibilitySettings = async (): Promise<boolean> => {
  if (!M || typeof M.openAccessibilitySettings !== 'function') return false;
  try {
    return Boolean(await M.openAccessibilitySettings());
  } catch {
    return false;
  }
};

export const openAppDetailsSettings = async (): Promise<boolean> => {
  if (!M || typeof M.openAppDetailsSettings !== 'function') return false;
  try {
    return Boolean(await M.openAppDetailsSettings());
  } catch {
    return false;
  }
};

export const openV2RayTun = async (): Promise<boolean> => {
  if (!M || typeof M.openV2RayTun !== 'function') return false;
  try {
    return Boolean(await M.openV2RayTun());
  } catch {
    return false;
  }
};

export type SwitchResult = {
  ok: boolean;
  mode: 'accessibility' | 'deeplink' | 'app' | 'killed' | 'not_installed' | 'error' | string;
  message: string;
};

export const openV2RayTunBypass = async (): Promise<SwitchResult> => {
  if (!M || typeof M.openV2RayTunBypass !== 'function') {
    return { ok: false, mode: 'error', message: 'Доступно только на Android' };
  }
  try {
    const parsed = JSON.parse(await M.openV2RayTunBypass());
    return {
      ok: Boolean(parsed?.ok),
      mode: String(parsed?.mode || 'error'),
      message: String(parsed?.message || ''),
    };
  } catch (e: any) {
    return { ok: false, mode: 'error', message: String(e?.message ?? e).slice(0, 120) };
  }
};

export const switchInV2RayTun = async (
  raw: string,
  name: string,
  host: string,
): Promise<SwitchResult> => {
  if (!M || typeof M.switchInV2RayTun !== 'function') {
    return { ok: false, mode: 'error', message: 'Переключение доступно только на Android' };
  }
  try {
    const parsed = JSON.parse(await M.switchInV2RayTun(raw, name, host));
    return {
      ok: Boolean(parsed?.ok),
      mode: String(parsed?.mode || 'error'),
      message: String(parsed?.message || ''),
    };
  } catch (e: any) {
    return { ok: false, mode: 'error', message: String(e?.message ?? e).slice(0, 120) };
  }
};

export const importInV2RayTun = async (raw: string): Promise<boolean> => {
  if (!M || typeof M.importInV2RayTun !== 'function') return false;
  try {
    return Boolean(await M.importInV2RayTun(raw));
  } catch {
    return false;
  }
};

export const onSwitchStatus = (cb: (st: SwitchStatus) => void): (() => void) => {
  if (!M || typeof M.addListener !== 'function') return () => {};
  const sub = M.addListener('onSwitchStatus', cb);
  return () => {
    try {
      sub?.remove?.();
    } catch {}
  };
};

export type TcpPrefilterResult = {
  alive: string[];
  unresolved: string[];
  tcpMs: Record<string, number>;
  total: number;
  vpnMode?: VpnMode;
};

export const tcpPrefilter = async (
  targets: { host: string; port: number }[],
  timeoutMs = 0,
): Promise<TcpPrefilterResult> => {
  const raw = await need().tcpPrefilter(JSON.stringify(targets), timeoutMs);
  const parsed = JSON.parse(raw);
  return {
    alive: Array.isArray(parsed?.alive) ? parsed.alive : [],
    unresolved: Array.isArray(parsed?.unresolved) ? parsed.unresolved : [],
    tcpMs: parsed?.tcpMs && typeof parsed.tcpMs === 'object' ? parsed.tcpMs : {},
    total: Number(parsed?.total) || targets.length,
    vpnMode: parsed?.vpnMode,
  };
};

export const startCore = async (config: string, checkPort: number): Promise<string> =>
  need().startCore(config, checkPort);

export const isCoreRunning = async (): Promise<boolean> =>
  M ? Boolean(await M.isCoreRunning()) : false;

export const stopCore = async (): Promise<void> => {
  if (M) await M.stopCore();
};

export const startForegroundNotice = async (text: string): Promise<void> => {
  if (M && typeof M.startForegroundNotice === 'function') {
    await M.startForegroundNotice(text).catch(() => {});
  }
};

export const stopForegroundNotice = async (): Promise<void> => {
  if (M && typeof M.stopForegroundNotice === 'function') {
    await M.stopForegroundNotice().catch(() => {});
  }
};

export const onForegroundStop = (cb: () => void): (() => void) => {
  if (!M || typeof M.addListener !== 'function') return () => {};
  const sub = M.addListener('onForegroundStop', cb);
  return () => {
    try {
      sub?.remove?.();
    } catch {}
  };
};

export const cancelActive = async (): Promise<void> => {
  if (M) await M.cancelActive();
};

export const probe = async (
  ports: number[],
  url: string,
  fallbackUrl: string,
  timeoutMs: number,
  concurrency: number,
): Promise<string> => need().probe(ports, url, fallbackUrl, timeoutMs, concurrency);

export type ProbeBatchEvent = {
  items: string;
  done: number;
  total: number;
};

export const onProbeBatch = (cb: (ev: ProbeBatchEvent) => void): (() => void) => {
  if (!M || typeof M.addListener !== 'function') return () => {};
  const sub = M.addListener('onProbeBatch', cb);
  return () => {
    try {
      sub?.remove?.();
    } catch {}
  };
};

export const probeMulti = async (
  ports: number[],
  urls: string[],
  timeoutMs: number,
  concurrency: number,
): Promise<string> => need().probeMulti(ports, urls, timeoutMs, concurrency);

export const throughput = async (
  ports: number[],
  url: string,
  durationMs: number,
  concurrency: number,
): Promise<string> => need().throughput(ports, url, durationMs, concurrency);
