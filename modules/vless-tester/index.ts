import { requireOptionalNativeModule } from 'expo';

// Модуль есть только в Android-сборке. Без него приложение открывается нормально,
// а понятная ошибка появляется в статусе при попытке проверки.
const M = requireOptionalNativeModule('VlessTester');
const need = () => {
  if (!M) throw new Error('Модуль проверки доступен только в Android-сборке приложения');
  return M;
};

export const findFreeBasePort = async (count: number): Promise<number> =>
  need().findFreeBasePort(count);

export const getNetworkInfo = async (): Promise<{
  isCellular: boolean;
  hasIPv4: boolean;
  hasIPv6: boolean;
  label: string;
}> => {
  if (!M) return { isCellular: false, hasIPv4: true, hasIPv6: false, label: 'Сеть' };
  try {
    return JSON.parse(await M.getNetworkInfo());
  } catch {
    return { isCellular: false, hasIPv4: true, hasIPv6: false, label: 'Сеть' };
  }
};

export type TcpPrefilterResult = {
  alive: string[];
  tcpMs: Record<string, number>;
  total: number;
};

export const tcpPrefilter = async (
  targets: { host: string; port: number }[],
  timeoutMs = 0,
): Promise<TcpPrefilterResult> => {
  const raw = await need().tcpPrefilter(JSON.stringify(targets), timeoutMs);
  const parsed = JSON.parse(raw);
  return {
    alive: Array.isArray(parsed?.alive) ? parsed.alive : [],
    tcpMs: parsed?.tcpMs && typeof parsed.tcpMs === 'object' ? parsed.tcpMs : {},
    total: Number(parsed?.total) || targets.length,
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
