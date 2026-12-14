/** Общий рейтинг 0..100: скорость 50%, задержка 35%, стабильность 15%. */
export function score(latMs: number | null, mbps: number | null, okRatio: number): number {
  if (latMs == null) return 0;
  const lat = Math.max(0, Math.min(1, (1500 - latMs) / 1400)); // 100 мс → 1, 1500 мс → 0
  const spd = mbps == null ? 0 : Math.min(1, Math.log1p(mbps) / Math.log1p(50)); // 50 Мбит/с → 1
  return Math.round(100 * (0.35 * lat + 0.5 * spd + 0.15 * okRatio));
}

export type SortKey = 'score' | 'lat' | 'speed' | 'stab' | 'dom' | 'name';

export type SortableRow = {
  ok: boolean;
  score: number;
  lat: number | null;
  avg: number | null;
  mbps: number | null;
  tested: boolean;
  sum: number;
  runs: number;
  dom?: Record<string, boolean>;
  link: { name: string };
};

const okrOf = (r: SortableRow) => (r.runs ? r.sum / r.runs : 0);
const domOk = (r: SortableRow) =>
  r.ok && r.dom ? Object.values(r.dom).filter(Boolean).length : 0;

/**
 * Сортировка результатов: живые всегда выше недоступных.
 * При одинаковом рейтинге (score) выше идет сервер с большей скоростью (mbps),
 * а если скорость не замерена или равна - с меньшей задержкой (мс).
 */
export function makeRowComparator(key: SortKey): (a: SortableRow, b: SortableRow) => number {
  const alive = (a: SortableRow, b: SortableRow) => Number(b.ok) - Number(a.ok);
  const lat = (r: SortableRow) => r.avg ?? r.lat ?? 1e9;
  const spd = (r: SortableRow) => (r.tested && r.mbps != null ? r.mbps : -1);

  switch (key) {
    case 'lat':
      return (a, b) => alive(a, b) || lat(a) - lat(b) || spd(b) - spd(a) || b.score - a.score;
    case 'speed':
      return (a, b) => alive(a, b) || spd(b) - spd(a) || b.score - a.score || lat(a) - lat(b);
    case 'stab':
      return (a, b) => alive(a, b) || okrOf(b) - okrOf(a) || spd(b) - spd(a) || lat(a) - lat(b);
    case 'dom':
      return (a, b) =>
        alive(a, b) || domOk(b) - domOk(a) || b.score - a.score || spd(b) - spd(a) || lat(a) - lat(b);
    case 'name':
      return (a, b) => alive(a, b) || a.link.name.localeCompare(b.link.name, 'ru');
    default:
      return (a, b) => alive(a, b) || b.score - a.score || spd(b) - spd(a) || lat(a) - lat(b);
  }
}
