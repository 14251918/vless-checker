import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  Pressable,
  FlatList,
  ScrollView,
  Modal,
  Alert,
  StyleSheet,
  StatusBar as RNStatusBar,
  Platform,
  Animated,
  Easing,
  KeyboardAvoidingView,
  AppState,
  Image,
  PermissionsAndroid,
  Dimensions,
} from 'react-native';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { LinearGradient } from 'expo-linear-gradient';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { parseVless, buildConfig, isForbiddenHost, Vless } from './src/vless';
import { score, makeRowComparator, SortKey } from './src/score';
import {
  DEFAULT_THEME,
  GROUP_COLORS,
  isThemeId,
  RADIUS,
  THEME_OPTIONS,
  THEMES,
  ThemeId,
} from './src/theme';
import { AppErrorBoundary } from './src/components/ErrorBoundary';
import { JourneyBackdrop } from './src/components/JourneyBackdrop';
import { ActionBtn, FilterChip, ThemeSwatches } from './src/components/UiControls';
import { ResultItem, Row } from './src/components/ResultItem';
import { SelectedCard } from './src/components/SelectedCard';
import * as Tester from './modules/vless-tester';

SplashScreen.preventAutoHideAsync().catch(() => {});

const BRAND_ICON = require('./assets/favicon.png');

// ---- настройки турбо-проверки ----
const BATCH = 200; // проверяем до 200 серверов сразу
const FALLBACK_BASE_PORT = 21000;
const MAX_LINKS = 6000;
// Легкий HTTP trace (~180 байт, 0 вложенных TLS): дает 200 OK + реальную страну выхода loc=XX за тот же 1 RTT
const PROBE_URL = 'http://cp.cloudflare.com/cdn-cgi/trace';
const PROBE_FALLBACK_URL = 'http://www.gstatic.com/generate_204';
const BG_CYCLE_PAUSE_MS = 8000; // в фоне цикл идет экономно (раз в 8 с, без траты трафика и CPU)
const PROBE_TIMEOUT = 4500; // на мобильной сети нативный модуль поднимает до 6000 мс
const PROBE_CONCURRENCY = 44; // на мобильной сети нативный модуль снижает до 20 (после TCP-префильтра)
const DOMAIN_TIMEOUT = 5000;
const MAX_DOMAINS = 12;
const MAX_SUB_CHARS = 5_000_000;
const SPEED_URL = 'https://speed.cloudflare.com/__down?bytes=50000000';
const SPEED_MS = 1500;
const SPEED_PARALLEL = 4;
const TOP_N = 5;
const SUB_TIMEOUT = 15000;
const MAX_CACHE_LINKS = 2500;
const MAX_SAVED_ROWS = 1500;
const MAX_SAVED_ALIVE = 1000;
const MAX_SAVED_CHARS = 1500000;
const MAX_SAVED_INPUT = 200000;

const FAV_KEY = 'vless-checker:favorites';
const GROUPS_KEY = 'vless-checker:groups';
const INPUT_KEY = 'vless-checker:input';
const RESULTS_KEY = 'vless-checker:results';
const SUBS_KEY = 'vless-checker:subs';
const SETTINGS_KEY = 'vless-checker:settings';
const DOMAINS_KEY = 'vless-checker:domains';
const SELECTED_KEY = 'vless-checker:selected';
const SELECTED_STALE_MS = 2 * 60 * 1000;
const subKey = (id: string) => `vless-checker:sub:${id}`;

const DEFAULT_NET_INFO: Tester.NetworkInfo = {
  isCellular: false,
  hasIPv4: true,
  hasIPv6: false,
  label: 'Сеть',
  vpnOnDevice: false,
  activeIsVpn: false,
  canBypassVpn: false,
  vpnMode: 'none',
};

const tap = () => {
  Haptics.selectionAsync().catch(() => {});
};
const thump = () => {
  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
};
const ding = (ok = true) => {
  Haptics.notificationAsync(
    ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning,
  ).catch(() => {});
};

// ---- домены (легкие endpoint'ы без 403) ----
type Domain = { key: string; label: string; url: string; on: boolean; custom?: boolean };
const DEFAULT_DOMAINS: Domain[] = [
  { key: 'yt', label: 'YouTube', url: 'https://www.youtube.com/generate_204', on: true },
  { key: 'tg', label: 'Telegram', url: 'https://api.telegram.org/', on: true },
  { key: 'ig', label: 'Instagram', url: 'https://www.instagram.com/favicon.ico', on: true },
  { key: 'gpt', label: 'ChatGPT', url: 'https://chatgpt.com/cdn-cgi/trace', on: true },
  { key: 'x', label: 'X', url: 'https://abs.twimg.com/favicons/twitter.3.ico', on: false },
  { key: 'dc', label: 'Discord', url: 'https://discord.com/api/v10/gateway', on: false },
];
const DEFAULT_DOMAIN_BY_KEY = new Map(DEFAULT_DOMAINS.map(d => [d.key, d] as const));

const SORTS: { key: SortKey; label: string }[] = [
  { key: 'score', label: 'Баллы' },
  { key: 'lat', label: 'Отклик' },
  { key: 'speed', label: 'Скорость' },
  { key: 'stab', label: 'Стабильность' },
  { key: 'dom', label: 'Домены' },
  { key: 'name', label: 'Имя' },
];

type Group = { id: string; name: string; color: string; members: string[] };
type Sub = { id: string; name: string; url: string; enabled: boolean; count: number; updatedAt: number };
type Saved = {
  raw: string;
  ok: boolean;
  lat: number | null;
  avg?: number | null;
  mbps: number | null;
  sum?: number;
  runs?: number;
  okr?: number;
  score: number;
  tested?: boolean;
  full?: boolean;
  at?: number;
  spAt?: number;
  src?: string;
  loc?: string;
  dom?: Record<string, boolean>;
};
type Editor = { id: string | null; name: string; color: string; addAlive: boolean; withRaw: string | null };
type SubEdit = { id: string | null; name: string; url: string };
type DomEdit = { label: string; url: string };

const errText = (e: any) => String(e?.message ?? e).slice(0, 300);
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const num0 = (v: any): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const yieldFrame = () => new Promise<void>(r => setTimeout(r, 60));

const waitInterruptible = (ms: number, stop: () => boolean) =>
  new Promise<void>(resolve => {
    const end = Date.now() + ms;
    const id = setInterval(() => {
      if (stop() || Date.now() >= end) {
        clearInterval(id);
        resolve();
      }
    }, 250);
  });

let notifAsked = false;
async function ensureNotifPermission() {
  if (notifAsked || Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  notifAsked = true;
  try {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch {}
}

function safeUrl(u: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(u) || u.length > 2048) return false;
  const m = u.match(/^https?:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)/i);
  if (!m) return false;
  return !isForbiddenHost(m[1].replace(/^\[|\]$/g, ''));
}

const MON = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const p2 = (n: number) => String(n).padStart(2, '0');
function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `сегодня ${hm}`;
  if (diff === 1) return `вчера ${hm}`;
  return `${d.getDate()} ${MON[d.getMonth()]} ${hm}`;
}

function utf8(bin: string): string {
  if (!/[\x80-\xff]/.test(bin)) return bin;
  try {
    return decodeURIComponent(
      bin.replace(/[\s\S]/g, c => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')),
    );
  } catch {
    return bin;
  }
}

function decodeB64(t: string): string {
  try {
    const b = t.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
    return utf8(atob(b + '='.repeat((4 - (b.length % 4)) % 4)));
  } catch {
    return t;
  }
}

async function loadSub(url: string): Promise<string> {
  if (!safeUrl(url)) throw new Error('адрес подписки ведет в локальную сеть или некорректен');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), SUB_TIMEOUT);
  try {
    const res = await fetch(url, { signal: ctl.signal, credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_SUB_CHARS) throw new Error('подписка слишком большая');
    const t = (await res.text()).replace(/^\uFEFF/, '').trim();
    if (t.length > MAX_SUB_CHARS) throw new Error('подписка слишком большая');
    return t.includes('://') ? t : decodeB64(t);
  } finally {
    clearTimeout(timer);
  }
}

const readSubCache = (id: string): Promise<string[] | null> =>
  AsyncStorage.getItem(subKey(id))
    .then(v => (v ? v.split('\n').filter(Boolean) : null))
    .catch(() => null);

const okrOf = (r: Row) => (r.runs ? r.sum / r.runs : 0);
const calc = (r: Row) => (r.ok ? score(r.avg ?? r.lat, r.tested ? r.mbps : null, okrOf(r)) : 0);
const latScore = (r: Row) => (r.ok ? score(r.avg ?? r.lat, null, okrOf(r)) : 0);
const resetStats = (r?: Row): Row | undefined => (r ? { ...r, sum: 0, runs: 0, avg: null } : undefined);

function nextRow(base: Row | undefined, link: Vless, r: any, stamp: number, src: string | undefined): Row {
  const lat: number | null = r?.ok ? num0(Number(r.latency)) : null;
  const ok = lat != null && lat > 0;
  const frac = ok ? 1 : 0;
  const avg = ok
    ? base?.avg != null
      ? Math.round(base.avg * 0.6 + (lat as number) * 0.4)
      : (lat as number)
    : base?.avg ?? null;
  const rawLoc = typeof r?.loc === 'string' && /^[A-Z]{2}$/.test(r.loc) ? r.loc : undefined;
  const loc = ok ? rawLoc ?? base?.loc : base?.loc;
  const row: Row = {
    link,
    ok,
    lat,
    avg,
    mbps: base?.mbps ?? null,
    sum: (base?.sum ?? 0) + frac,
    runs: (base?.runs ?? 0) + 1,
    score: 0,
    tested: base?.tested ?? false,
    at: stamp,
    spAt: base?.spAt ?? 0,
    src,
    loc,
    dom: ok ? base?.dom : undefined,
  };
  row.score = calc(row);
  return row;
}

function pickTargets(list: Iterable<Row>, favs: Set<string>): Row[] {
  const alive = [...list]
    .filter(r => r.ok)
    .sort((a, b) => latScore(b) - latScore(a) || (a.avg ?? 1e9) - (b.avg ?? 1e9));
  const m = new Map<string, Row>();
  alive.slice(0, TOP_N).forEach(r => m.set(r.link.raw, r));
  alive.forEach(r => {
    if (favs.has(r.link.raw)) m.set(r.link.raw, r);
  });
  return [...m.values()].slice(0, BATCH);
}

function cleanDom(v: any): Record<string, boolean> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, boolean> = {};
  for (const k of Object.keys(v).slice(0, 32)) {
    if (typeof v[k] === 'boolean' && k.length <= 24) out[k] = v[k];
  }
  return out;
}

const parseJsonArr = (s: string): any[] => {
  const v = JSON.parse(s);
  if (!Array.isArray(v)) throw new Error('ядро вернуло некорректный ответ');
  return v;
};

async function saveResults(list: Row[], keepRaw: Set<string>): Promise<boolean> {
  try {
    let out = [...list].sort((a, b) => Number(b.ok) - Number(a.ok) || b.score - a.score);
    if (out.length > MAX_SAVED_ROWS) {
      out = [
        ...out.filter(r => r.ok).slice(0, MAX_SAVED_ALIVE),
        ...out.filter(r => !r.ok && keepRaw.has(r.link.raw)),
      ];
    }
    const enc = (rs: Row[]) =>
      JSON.stringify({
        v: 4,
        savedAt: Date.now(),
        rows: rs.map(
          (r): Saved => ({
            raw: r.link.raw,
            ok: r.ok,
            lat: r.lat,
            avg: r.avg,
            mbps: r.mbps,
            sum: r.sum,
            runs: r.runs,
            score: r.score,
            tested: r.tested,
            at: r.at,
            spAt: r.spAt,
            src: r.src,
            loc: r.loc,
            dom: r.dom,
          }),
        ),
      });
    let json = enc(out);
    while (json.length > MAX_SAVED_CHARS && out.length > 50) {
      out = out.slice(0, Math.floor(out.length * 0.7));
      json = enc(out);
    }
    await AsyncStorage.setItem(RESULTS_KEY, json);
    return true;
  } catch {
    return false;
  }
}

async function pickBasePort(count: number): Promise<number> {
  try {
    return await Tester.findFreeBasePort(count);
  } catch {
    return FALLBACK_BASE_PORT;
  }
}

function MainApp() {
  const [themeId, setThemeId] = useState<ThemeId>(DEFAULT_THEME);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [inputOpen, setInputOpen] = useState(false);

  const [input, setInput] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState('');
  const [running, setRunning] = useState(false);
  const [filter, setFilter] = useState<string>('all');
  const [toast, setToast] = useState('');
  const [favs, setFavs] = useState<Set<string>>(() => new Set());
  const [groups, setGroups] = useState<Group[]>([]);
  const [subs, setSubs] = useState<Sub[]>([]);
  const [domains, setDomains] = useState<Domain[]>(DEFAULT_DOMAINS);
  // Для максимальной скорости по умолчанию авто-проверка доменов выключена (запускается кнопкой в ⚙)
  const [domOn, setDomOn] = useState(false);
  const [domsOpen, setDomsOpen] = useState(false);
  const [domEdit, setDomEdit] = useState<DomEdit | null>(null);
  const [domMsg, setDomMsg] = useState('');
  const [menuRaw, setMenuRaw] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [subsOpen, setSubsOpen] = useState(false);
  const [subEdit, setSubEdit] = useState<SubEdit | null>(null);
  const [subMsg, setSubMsg] = useState('');
  const [refreshing, setRefreshing] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('score');
  const [cycle, setCycle] = useState(false);
  const [cycleSpeed, setCycleSpeed] = useState(false);
  const [tapSwitch, setTapSwitch] = useState(false);
  const [selectedRaw, setSelectedRaw] = useState<string | null>(null);
  const [selectedChecking, setSelectedChecking] = useState(false);
  const [selectedStage, setSelectedStage] = useState<'ping' | 'domains'>('ping');
  const [netInfo, setNetInfo] = useState<Tester.NetworkInfo>(DEFAULT_NET_INFO);
  const [vpnBannerDismissed, setVpnBannerDismissed] = useState(false);
  const [v2rayInstalled, setV2rayInstalled] = useState(false);
  const [switchHelperOn, setSwitchHelperOn] = useState(false);
  const [switchHelperKilled, setSwitchHelperKilled] = useState(false);
  const [sysInsets, setSysInsets] = useState<Tester.SystemInsets>(() => ({
    top: Platform.OS === 'android' ? Math.max(RNStatusBar.currentHeight || 0, 36) : 50,
    bottom: 0,
  }));

  const theme = THEMES[themeId];

  const favsRef = useRef<Set<string>>(favs);
  const groupsRef = useRef<Group[]>(groups);
  const subsRef = useRef<Sub[]>(subs);
  const domainsRef = useRef<Domain[]>(domains);
  const domOnRef = useRef(domOn);
  const rowsRef = useRef<Row[]>(rows);
  const cycleSpeedRef = useRef(cycleSpeed);
  const tapSwitchRef = useRef(tapSwitch);
  const selectedRawRef = useRef<string | null>(selectedRaw);
  const v2rayInstalledRef = useRef(v2rayInstalled);
  const selectedNeedsCheckRef = useRef<string | null>(null);
  const selectedCheckBusyRef = useRef(false);
  const selectedCheckPromiseRef = useRef<Promise<void> | null>(null);
  const queuedSelectedRawRef = useRef<string | null>(null);
  const lastSwitchTargetRef = useRef<{ raw: string; name: string } | null>(null);
  const lastSwitchShownAtRef = useRef(0);
  const checkSelectedRef = useRef<(raw: string, opts?: { silent?: boolean }) => Promise<void>>(
    async () => {},
  );
  const pendingSpeed = useRef<string[] | null>(null);
  const hydratedRef = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const phCache = useRef(new Map<string, Row | null>());
  const cancel = useRef(false);
  const busy = useRef(false);
  const appActiveRef = useRef(AppState.currentState === 'active');
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const dirtyRef = useRef(false);

  const progress = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const toastAnim = useRef(new Animated.Value(0)).current;
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    cycleSpeedRef.current = cycleSpeed;
    domOnRef.current = domOn;
    tapSwitchRef.current = tapSwitch;
    selectedRawRef.current = selectedRaw;
    v2rayInstalledRef.current = v2rayInstalled;
  }, [cycleSpeed, domOn, tapSwitch, selectedRaw, v2rayInstalled]);

  const setProgress = (v: number) => {
    if (!appActiveRef.current) return;
    Animated.timing(progress, {
      toValue: Math.max(0, Math.min(1, v)),
      duration: 220,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  };

  const showToast = useCallback(
    (msg: string) => {
      if (!appActiveRef.current) return;
      setToast(msg);
      if (toastTimer.current) clearTimeout(toastTimer.current);
      Animated.timing(toastAnim, { toValue: 1, duration: 150, useNativeDriver: true }).start();
      toastTimer.current = setTimeout(() => {
        Animated.timing(toastAnim, { toValue: 0, duration: 180, useNativeDriver: true }).start();
      }, 1600);
    },
    [toastAnim],
  );

  const setRowsBoth = useCallback((list: Row[]) => {
    rowsRef.current = list;
    if (appActiveRef.current) setRows(list);
  }, []);

  const persistNow = useCallback(
    async (silent = false) => {
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        saveTimer.current = null;
      }
      if (!hydratedRef.current || !rowsRef.current.length || !dirtyRef.current) return;
      dirtyRef.current = false;
      const keepRaw = new Set<string>([
        ...favsRef.current,
        ...groupsRef.current.flatMap(g => g.members),
      ]);
      const ok = await saveResults(rowsRef.current, keepRaw);
      if (!ok) {
        dirtyRef.current = true;
        if (!silent) showToast('Не удалось сохранить результаты');
      }
    },
    [showToast],
  );

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    // В фоне не перезаписываем флеш каждые 2 с, сохраним 1 раз по завершении прохода или при стопе.
    if (!appActiveRef.current || saveTimer.current) return;
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      persistNow(true);
    }, 3000);
  }, [persistNow]);

  const commit = useCallback(
    (list: Row[]) => {
      setRowsBoth(list);
      scheduleSave();
    },
    [setRowsBoth, scheduleSave],
  );

  const refreshInsets = useCallback(async () => {
    if (Platform.OS !== 'android') return;
    try {
      const ins = await Tester.getSystemInsets();
      const top = Math.max(ins.top, RNStatusBar.currentHeight || 0, 24);
      const bottom = Math.max(ins.bottom, 0);
      setSysInsets(prev => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
    } catch {}
  }, []);

  const refreshEnv = useCallback(async () => {
    const [ni, inst, helper] = await Promise.all([
      Tester.getNetworkInfo(),
      Tester.isV2RayTunInstalled(),
      Tester.getSwitchHelperState(),
    ]);
    setNetInfo(ni);
    if (ni.vpnMode !== 'routed') setVpnBannerDismissed(false);
    v2rayInstalledRef.current = inst;
    setV2rayInstalled(inst);
    setSwitchHelperOn(helper.running);
    setSwitchHelperKilled(helper.enabled && !helper.running);
    refreshInsets().catch(() => {});
    return { ni, inst, helper };
  }, [refreshInsets]);

  // Обработка сворачивания/возврата, кнопки «Стоп» из шторки и статусов v2RayTun
  useEffect(() => {
    const showSwitchToast = (st: Tester.SwitchStatus) => {
      if (!st || st.at <= lastSwitchShownAtRef.current) return;
      if (Date.now() - st.at > 20000) return;
      if (
        st.status === 'switched' ||
        st.status === 'imported' ||
        st.status === 'not_found' ||
        st.status === 'timeout'
      ) {
        lastSwitchShownAtRef.current = st.at;
        if (st.status === 'not_found' && lastSwitchTargetRef.current) {
          const target = lastSwitchTargetRef.current;
          Alert.alert(
            'Не найдено в списке v2RayTun',
            'Если узел из подписки, сначала обновите подписку в v2RayTun. Либо можно добавить его как отдельную конфигурацию.',
            [
              { text: 'Закрыть', style: 'cancel' },
              {
                text: 'Добавить',
                onPress: () => {
                  Tester.importInV2RayTun(target.raw).catch(() => {});
                },
              },
            ],
          );
          return;
        }
        if (st.message) showToast(st.message);
      }
    };

    const sub = AppState.addEventListener('change', st => {
      const active = st === 'active';
      appActiveRef.current = active;
      setAppActive(active);
      if (!active) {
        persistNow(true);
      } else {
        setRows([...rowsRef.current]);
        refreshEnv().catch(() => {});
        Tester.getLastSwitchStatus()
          .then(showSwitchToast)
          .catch(() => {});
        const sel = selectedRawRef.current;
        if (sel && !busy.current && hydratedRef.current) {
          const cur = rowsRef.current.find(r => r.link.raw === sel);
          const onDoms = domainsRef.current.filter(d => d.on);
          const missingDom =
            !!cur && cur.ok && onDoms.length > 0 && onDoms.some(d => cur.dom?.[d.key] === undefined);
          const stale = !cur || cur.at <= 0 || Date.now() - cur.at > SELECTED_STALE_MS;
          if (selectedNeedsCheckRef.current === sel || stale || missingDom) {
            checkSelectedRef.current(sel, { silent: true }).catch(() => {});
          }
        }
      }
    });
    const unsubFgStop = Tester.onForegroundStop(() => {
      cancel.current = true;
      setStatus('Остановлено из уведомления');
    });
    const unsubSwitch = Tester.onSwitchStatus(showSwitchToast);
    const dimSub = Dimensions.addEventListener('change', () => {
      refreshInsets().catch(() => {});
    });
    return () => {
      sub.remove();
      dimSub.remove();
      unsubFgStop();
      unsubSwitch();
    };
  }, [persistNow, refreshEnv, refreshInsets, showToast]);

  // ---- загрузка сохраненного до скрытия splash screen ----
  useEffect(() => {
    (async () => {
      try {
        const kv = await AsyncStorage.multiGet([
          FAV_KEY,
          GROUPS_KEY,
          INPUT_KEY,
          RESULTS_KEY,
          SUBS_KEY,
          SETTINGS_KEY,
          DOMAINS_KEY,
          SELECTED_KEY,
        ]);
        const m = new Map<string, string | null>(kv);

        try {
          const st = JSON.parse(m.get(SETTINGS_KEY) ?? 'null');
          if (st && typeof st === 'object') {
            if (isThemeId(st.theme)) setThemeId(st.theme);
            if (SORTS.some(x => x.key === st.sort)) setSortKey(st.sort);
            if (typeof st.cycle === 'boolean') setCycle(st.cycle);
            if (typeof st.cycleSpeed === 'boolean') setCycleSpeed(st.cycleSpeed);
            // v3 миграция: по умолчанию нажатие тестирует узел в верхней карточке без перехода в v2RayTun
            if (st.v >= 3 && typeof st.tapSwitch === 'boolean') {
              setTapSwitch(st.tapSwitch);
              tapSwitchRef.current = st.tapSwitch;
            }
            // v2 миграция: авто-домены только если пользователь явно включил их в v2
            if (st.v >= 2 && typeof st.domOn === 'boolean') {
              setDomOn(st.domOn);
              domOnRef.current = st.domOn;
            }
          }
        } catch {}

        const savedSel = m.get(SELECTED_KEY);
        if (savedSel && parseVless(savedSel)) {
          selectedRawRef.current = savedSel;
          setSelectedRaw(savedSel);
        }

        try {
          const arr = JSON.parse(m.get(FAV_KEY) ?? 'null');
          if (Array.isArray(arr)) {
            const next = new Set<string>([
              ...arr.filter((x): x is string => typeof x === 'string'),
              ...favsRef.current,
            ]);
            favsRef.current = next;
            setFavs(next);
          }
        } catch {}

        try {
          const arr = JSON.parse(m.get(GROUPS_KEY) ?? 'null');
          if (Array.isArray(arr)) {
            const gs: Group[] = arr
              .filter((g: any) => g && typeof g.id === 'string' && typeof g.name === 'string')
              .map((g: any) => ({
                id: g.id,
                name: g.name.slice(0, 40),
                color:
                  typeof g.color === 'string' && /^#[0-9A-Fa-f]{6}$/.test(g.color)
                    ? g.color
                    : GROUP_COLORS[0],
                members: Array.isArray(g.members)
                  ? g.members.filter((x: any) => typeof x === 'string')
                  : [],
              }));
            groupsRef.current = gs;
            setGroups(gs);
          }
        } catch {}

        let hasSubs = false;
        try {
          const arr = JSON.parse(m.get(SUBS_KEY) ?? 'null');
          if (Array.isArray(arr)) {
            const ss: Sub[] = arr
              .filter((x: any) => x && typeof x.id === 'string' && typeof x.url === 'string')
              .map((x: any) => ({
                id: x.id,
                name: (typeof x.name === 'string' ? x.name : x.url).slice(0, 40),
                url: x.url,
                enabled: x.enabled !== false,
                count: Number(x.count) || 0,
                updatedAt: Number(x.updatedAt) || 0,
              }));
            subsRef.current = ss;
            setSubs(ss);
            hasSubs = ss.some(x => x.enabled);
          }
        } catch {}

        try {
          const arr = JSON.parse(m.get(DOMAINS_KEY) ?? 'null');
          if (Array.isArray(arr)) {
            const ds: Domain[] = arr
              .filter(
                (d: any) =>
                  d &&
                  typeof d.key === 'string' &&
                  typeof d.label === 'string' &&
                  typeof d.url === 'string' &&
                  safeUrl(d.url),
              )
              .slice(0, MAX_DOMAINS)
              .map((d: any) => {
                const def = !d.custom ? DEFAULT_DOMAIN_BY_KEY.get(d.key) : undefined;
                return {
                  key: d.key.slice(0, 24),
                  label: d.label.slice(0, 24),
                  url: def ? def.url : d.url,
                  on: d.on !== false,
                  custom: !!d.custom,
                };
              });
            if (ds.length) {
              domainsRef.current = ds;
              setDomains(ds);
            }
          }
        } catch {}

        const savedInput = m.get(INPUT_KEY);
        if (savedInput) setInput(cur => cur || savedInput);

        let hasRows = false;
        try {
          const obj = JSON.parse(m.get(RESULTS_KEY) ?? 'null');
          if (obj && Array.isArray(obj.rows)) {
            const restored: Row[] = [];
            for (const x of obj.rows as Saved[]) {
              if (!x || typeof x.raw !== 'string') continue;
              const link = parseVless(x.raw);
              if (!link) continue;
              restored.push({
                link,
                ok: !!x.ok,
                lat: num0(x.lat),
                avg: num0(x.avg) ?? num0(x.lat),
                mbps: num0(x.mbps),
                sum: num0(x.sum) ?? num0(x.okr) ?? (x.ok ? 1 : 0),
                runs: num0(x.runs) ?? 1,
                score: num0(x.score) ?? 0,
                tested: !!(x.tested ?? x.full),
                at: num0(x.at) ?? 0,
                spAt: num0(x.spAt) ?? 0,
                src: typeof x.src === 'string' ? x.src : undefined,
                loc: typeof x.loc === 'string' && /^[A-Z]{2}$/.test(x.loc) ? x.loc : undefined,
                dom: cleanDom(x.dom),
              });
            }
            if (restored.length) {
              hasRows = true;
              if (!rowsRef.current.length) setRowsBoth(restored);
              const alive = restored.filter(r => r.ok).length;
              const when = typeof obj.savedAt === 'number' ? ` (${fmtWhen(obj.savedAt)})` : '';
              setStatus(`Живых ${alive} из ${restored.length}${when}`);
            }
          }
        } catch {}

        // Раскрываем поле ввода сразу только если вообще пусто (первый запуск)
        if (!savedInput && !hasSubs && !hasRows) setInputOpen(true);
      } catch {
      } finally {
        hydratedRef.current = true;
        await refreshInsets();
        SplashScreen.hideAsync().catch(() => {});
        setTimeout(() => {
          refreshInsets().catch(() => {});
        }, 200);
        refreshEnv().catch(() => {});
      }
    })();
  }, [setRowsBoth, refreshEnv, refreshInsets]);

  useEffect(() => {
    if (!hydratedRef.current) return;
    const t = setTimeout(() => {
      AsyncStorage.setItem(INPUT_KEY, input.length <= MAX_SAVED_INPUT ? input : '').catch(() => {});
    }, 500);
    return () => clearTimeout(t);
  }, [input]);

  useEffect(() => {
    if (!hydratedRef.current) return;
    AsyncStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({ v: 3, theme: themeId, sort: sortKey, cycle, cycleSpeed, domOn, tapSwitch }),
    ).catch(() => {});
  }, [themeId, sortKey, cycle, cycleSpeed, domOn, tapSwitch]);

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
      if (saveTimer.current) clearTimeout(saveTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!running || !appActive) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 750, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 750, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [running, appActive, pulse]);

  const copyText = useCallback(
    (text: string, msg: string) => {
      Clipboard.setStringAsync(text)
        .then(() => {
          tap();
          showToast(msg);
        })
        .catch(() => showToast('Не удалось скопировать'));
    },
    [showToast],
  );

  const copyRaw = useCallback((raw: string) => copyText(raw, 'Ссылка скопирована'), [copyText]);

  const abortSelectedCheckIfRunning = useCallback(async () => {
    if (!selectedCheckBusyRef.current) return;
    queuedSelectedRawRef.current = null;
    cancel.current = true;
    Tester.cancelActive().catch(() => {});
    const p = selectedCheckPromiseRef.current;
    if (p) {
      try {
        await p;
      } catch {}
    }
  }, []);

  const setSelected = useCallback((raw: string | null) => {
    selectedRawRef.current = raw;
    setSelectedRaw(raw);
    if (raw) {
      AsyncStorage.setItem(SELECTED_KEY, raw).catch(() => {});
    } else {
      selectedNeedsCheckRef.current = null;
      queuedSelectedRawRef.current = null;
      if (selectedCheckBusyRef.current) {
        cancel.current = true;
        Tester.cancelActive().catch(() => {});
      }
      AsyncStorage.removeItem(SELECTED_KEY).catch(() => {});
    }
  }, []);

  // Точечная проверка выбранного узла (пинг + страна + все включенные сервисы)
  const checkSelected = useCallback(
    async (raw: string, opts?: { silent?: boolean }) => {
      const link = parseVless(raw);
      if (!link) return;
      if (busy.current) {
        if (selectedCheckBusyRef.current) {
          queuedSelectedRawRef.current = raw;
          cancel.current = true;
          Tester.cancelActive().catch(() => {});
          return;
        }
        selectedNeedsCheckRef.current = raw;
        if (!opts?.silent) showToast('Узел проверится после текущего прохода');
        return;
      }
      const upsertRow = (updated: Row) => {
        const exists = rowsRef.current.some(r => r.link.raw === raw);
        const nextRows = exists
          ? rowsRef.current.map(r => (r.link.raw === raw ? updated : r))
          : [updated, ...rowsRef.current];
        commit(nextRows);
      };
      let work: Promise<void> | null = null;
      work = (async () => {
        busy.current = true;
        selectedCheckBusyRef.current = true;
        cancel.current = false;
        selectedNeedsCheckRef.current = null;
        setSelectedChecking(true);
        setSelectedStage('ping');
        let started = false;
        try {
          const basePort = await pickBasePort(1);
          await Tester.startCore(JSON.stringify(buildConfig([link], basePort)), basePort);
          started = true;
          if (cancel.current) return;

          const pr = parseJsonArr(
            await Tester.probe([basePort], PROBE_URL, PROBE_FALLBACK_URL, PROBE_TIMEOUT, 1),
          );
          if (cancel.current) return;
          const res = pr[0];
          const prev = rowsRef.current.find(r => r.link.raw === raw);
          let updated = nextRow(prev, link, res, Date.now(), prev?.src);
          upsertRow(updated);

          const domList = domainsRef.current.filter(d => d.on);
          if (updated.ok && domList.length > 0 && !cancel.current) {
            setSelectedStage('domains');
            try {
              const dpr = parseJsonArr(
                await Tester.probeMulti(
                  [basePort],
                  domList.map(d => d.url),
                  DOMAIN_TIMEOUT,
                  Math.min(domList.length, 6),
                ),
              );
              if (cancel.current) return;
              const flags = Array.isArray(dpr[0]?.ok) ? dpr[0].ok : null;
              if (flags) {
                const dom: Record<string, boolean> = { ...(updated.dom ?? {}) };
                domList.forEach((d, idx) => {
                  dom[d.key] = !!flags[idx];
                });
                updated = { ...updated, dom };
                upsertRow(updated);
              }
            } catch {}
          }

          if (!opts?.silent && !cancel.current) {
            showToast(
              updated.ok ? `Работает · ${updated.lat} мс` : 'Выбранный узел недоступен',
            );
          }
        } catch (e: any) {
          if (!opts?.silent && !cancel.current) showToast(`Ошибка: ${errText(e).slice(0, 60)}`);
        } finally {
          if (started) {
            try {
              await Tester.stopCore();
            } catch {}
          }
          await persistNow(true);
          if (selectedCheckPromiseRef.current === work) {
            selectedCheckPromiseRef.current = null;
          }
          selectedCheckBusyRef.current = false;
          busy.current = false;
          const nextRaw = queuedSelectedRawRef.current;
          queuedSelectedRawRef.current = null;
          if (nextRaw) {
            checkSelectedRef.current(nextRaw, { silent: true }).catch(() => {});
          } else {
            setSelectedChecking(false);
            setSelectedStage('ping');
          }
        }
      })();
      selectedCheckPromiseRef.current = work;
      await work;
    },
    [commit, persistNow, showToast],
  );

  useEffect(() => {
    checkSelectedRef.current = checkSelected;
  }, [checkSelected]);

  const selectAndTest = useCallback(
    (raw: string) => {
      if (!parseVless(raw)) return;
      tap();
      setSelected(raw);
      Clipboard.setStringAsync(raw).catch(() => {});
      checkSelectedRef.current(raw, { silent: true }).catch(() => {});
    },
    [setSelected],
  );

  const promptKilledHelperAlert = useCallback(() => {
    Alert.alert(
      'Служба автопоиска остановлена системой',
      'На HyperOS в «Спец. возможностях» появляется надпись «Сервис работает некорректно». Выключите и снова включите верхний тумблер VLESS Checker (нижний про ярлык не трогайте).',
      [
        { text: 'Спец. возможности', onPress: () => Tester.openAccessibilitySettings().catch(() => {}) },
        { text: 'Открыть v2RayTun', onPress: () => Tester.openV2RayTun().catch(() => {}) },
        { text: 'Закрыть', style: 'cancel' },
      ],
    );
  }, []);

  const selectAndSwitch = useCallback(
    async (raw: string) => {
      const link = parseVless(raw);
      if (!link) return;
      tap();
      if (selectedCheckBusyRef.current) {
        queuedSelectedRawRef.current = null;
        cancel.current = true;
        Tester.cancelActive().catch(() => {});
      }
      setSelected(raw);
      Clipboard.setStringAsync(raw).catch(() => {});

      const installed = await Tester.isV2RayTunInstalled();
      v2rayInstalledRef.current = installed;
      setV2rayInstalled(installed);

      if (installed) {
        lastSwitchTargetRef.current = { raw, name: link.name };
        const cur = rowsRef.current.find(r => r.link.raw === raw);
        const onDoms = domainsRef.current.filter(d => d.on);
        const hasAllDoms = onDoms.every(d => cur?.dom?.[d.key] !== undefined);
        const freshOk = !!cur && cur.ok && cur.at > 0 && Date.now() - cur.at < 30_000 && hasAllDoms;
        if (!freshOk) {
          selectedNeedsCheckRef.current = raw;
        }
        const res = await Tester.switchInV2RayTun(raw, link.name, link.host);
        if (res.mode === 'killed') {
          refreshEnv().catch(() => {});
          promptKilledHelperAlert();
          return;
        }
        if (res.message) showToast(res.message);
        if (!res.ok && !freshOk) checkSelectedRef.current(raw, { silent: true }).catch(() => {});
      } else {
        showToast('Ссылка скопирована');
        checkSelectedRef.current(raw, { silent: true }).catch(() => {});
      }
    },
    [promptKilledHelperAlert, refreshEnv, setSelected, showToast],
  );

  const promptAccessibilityGuide = useCallback(() => {
    Alert.alert(
      'Включение автоперехода',
      '1. Откройте «О приложении» и включите «Разрешить ограниченные настройки» (Android 13+).\n\n2. В «Спец. возможностях» -> «Скачанные приложения» -> «VLESS Checker» включите только верхний тумблер («Использовать»). Нижний тумблер («Ярлык / Кнопка на экране») не включайте.',
      [
        { text: '1. О приложении', onPress: () => Tester.openAppDetailsSettings().catch(() => {}) },
        { text: '2. Спец. возможности', onPress: () => Tester.openAccessibilitySettings().catch(() => {}) },
        { text: 'Закрыть', style: 'cancel' },
      ],
    );
  }, []);

  const toggleFav = useCallback((raw: string) => {
    const next = new Set(favsRef.current);
    if (next.has(raw)) next.delete(raw);
    else next.add(raw);
    tap();
    favsRef.current = next;
    setFavs(next);
    AsyncStorage.setItem(FAV_KEY, JSON.stringify([...next])).catch(() => {});
  }, []);

  const saveGroups = useCallback((next: Group[]) => {
    groupsRef.current = next;
    setGroups(next);
    AsyncStorage.setItem(GROUPS_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const toggleMember = useCallback(
    (groupId: string, raw: string) => {
      saveGroups(
        groupsRef.current.map(g => {
          if (g.id !== groupId) return g;
          return g.members.includes(raw)
            ? { ...g, members: g.members.filter(x => x !== raw) }
            : { ...g, members: [...g.members, raw] };
        }),
      );
    },
    [saveGroups],
  );

  const saveSubs = useCallback((next: Sub[]) => {
    subsRef.current = next;
    setSubs(next);
    AsyncStorage.setItem(SUBS_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const patchSub = useCallback(
    (id: string, patch: Partial<Sub>) => {
      saveSubs(subsRef.current.map(x => (x.id === id ? { ...x, ...patch } : x)));
    },
    [saveSubs],
  );

  const saveDomains = useCallback((next: Domain[]) => {
    domainsRef.current = next;
    setDomains(next);
    AsyncStorage.setItem(DOMAINS_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const openMenu = useCallback((raw: string) => setMenuRaw(raw), []);

  const clearResults = () => {
    Alert.alert('Очистить результаты?', 'Избранное, группы и подписки останутся.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Очистить',
        style: 'destructive',
        onPress: () => {
          if (saveTimer.current) {
            clearTimeout(saveTimer.current);
            saveTimer.current = null;
          }
          setRowsBoth([]);
          setStatus('');
          setSettingsOpen(false);
          AsyncStorage.removeItem(RESULTS_KEY).catch(() => {});
        },
      },
    ]);
  };

  // ---- подписки ----
  const fetchSub = async (sub: Sub): Promise<string[]> => {
    const text = await loadSub(sub.url);
    const seen = new Set<string>();
    const raws: string[] = [];
    for (const tok of text.split(/\s+/)) {
      if (raws.length >= MAX_LINKS) break;
      const l = parseVless(tok);
      if (l && !seen.has(l.raw)) {
        seen.add(l.raw);
        raws.push(l.raw);
      }
    }
    if (!raws.length) throw new Error('в подписке нет подходящих ссылок (vless/vmess/ss/hy2)');
    AsyncStorage.setItem(subKey(sub.id), raws.slice(0, MAX_CACHE_LINKS).join('\n')).catch(() => {});
    patchSub(sub.id, { count: raws.length, updatedAt: Date.now() });
    return raws;
  };

  const refreshSub = async (id: string) => {
    const sub = subsRef.current.find(x => x.id === id);
    if (!sub) return;
    setRefreshing(id);
    setSubMsg('');
    try {
      const raws = await fetchSub(sub);
      setSubMsg(`«${sub.name}»: обновлено (${raws.length})`);
      showToast(`Обновлено: ${raws.length}`);
    } catch (e: any) {
      setSubMsg(`«${sub.name}»: ошибка (${errText(e).slice(0, 80)})`);
    } finally {
      setRefreshing(null);
    }
  };

  const saveSubEdit = () => {
    if (!subEdit) return;
    const url = subEdit.url.trim();
    if (!safeUrl(url)) {
      setSubMsg('Введите http:// или https:// адрес (не локальная сеть)');
      return;
    }
    let name = subEdit.name.trim();
    if (!name)
      name = url
        .replace(/^https?:\/\//i, '')
        .replace(/^[^@/?#]*@/, '')
        .split(/[/?#]/)[0]
        .slice(0, 30);
    if (/^http:\/\//i.test(url)) showToast('Подписка по http: ее могут подменить по пути');
    if (subEdit.id) {
      patchSub(subEdit.id, { name, url });
      setSubMsg('');
    } else {
      const sb: Sub = { id: newId(), name, url, enabled: true, count: 0, updatedAt: 0 };
      saveSubs([...subsRef.current, sb]);
      refreshSub(sb.id);
    }
    setSubEdit(null);
  };

  const deleteSub = (id: string) => {
    Alert.alert('Удалить подписку?', 'Результаты проверки останутся в списке.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: () => {
          saveSubs(subsRef.current.filter(x => x.id !== id));
          AsyncStorage.removeItem(subKey(id)).catch(() => {});
          setFilter(f => (f === 's:' + id ? 'all' : f));
          setSubEdit(null);
          setSubMsg('');
        },
      },
    ]);
  };

  const saveDomEdit = () => {
    if (!domEdit) return;
    const url = domEdit.url.trim();
    if (!safeUrl(url)) {
      setDomMsg('Нужен http:// или https:// адрес (не локальная сеть)');
      return;
    }
    if (domainsRef.current.length >= MAX_DOMAINS) {
      setDomMsg(`Не больше ${MAX_DOMAINS} доменов`);
      return;
    }
    const host = url
      .replace(/^https?:\/\//i, '')
      .replace(/^[^@/?#]*@/, '')
      .split(/[/?#:]/)[0];
    const label = (domEdit.label.trim() || host).slice(0, 24);
    saveDomains([
      ...domainsRef.current,
      { key: 'c' + newId().slice(-6), label, url, on: true, custom: true },
    ]);
    setDomEdit(null);
    setDomMsg('');
  };

  const gather = async (
    inputText: string,
    scopeRaws: string[] | null,
    favSnap: Set<string>,
    srcId?: string,
  ) => {
    const seen = new Set<string>();
    const links: Vless[] = [];
    const srcOf = new Map<string, string>();
    let subFail = 0;
    let over = 0;
    const add = (raw: string, src?: string) => {
      if (links.length >= MAX_LINKS) {
        over++;
        return;
      }
      const l = parseVless(raw);
      if (l && !seen.has(l.raw)) {
        seen.add(l.raw);
        links.push(l);
        if (src) srcOf.set(l.raw, src);
      }
    };

    if (scopeRaws) {
      scopeRaws.forEach(r => add(r, srcId));
      return { links, srcOf, subFail, over };
    }

    const active = subsRef.current.filter(x => x.enabled);
    if (active.length) {
      setStatus(active.length > 1 ? `Обновление подписок (${active.length})…` : 'Обновление подписки…');
      const res = await Promise.allSettled(active.map(sb => fetchSub(sb)));
      for (let i = 0; i < active.length; i++) {
        const r = res[i];
        const raws: string[] | null =
          r.status === 'fulfilled' ? r.value : await readSubCache(active[i].id);
        if (r.status === 'rejected' && !raws?.length) subFail++;
        (raws ?? []).forEach(x => add(x, active[i].id));
      }
    }

    const isUrl = (t: string) => /^https?:\/\/\S+$/i.test(t);
    const tokens = inputText.split(/\s+/).filter(Boolean);
    tokens.filter(t => !isUrl(t)).forEach(t => add(t));
    const urls = tokens.filter(isUrl).slice(0, 20);
    if (urls.length) {
      setStatus(urls.length > 1 ? `Загрузка подписок (${urls.length})…` : 'Загрузка подписки…');
      const res = await Promise.allSettled(urls.map(loadSub));
      res.forEach(r => {
        if (r.status === 'fulfilled') r.value.split(/\s+/).forEach(t => add(t));
        else subFail++;
      });
    }
    favSnap.forEach(f => add(f));
    return { links, srcOf, subFail, over };
  };

  // ---- замер скорости ----
  const speedStep = async (
    acc: Map<string, Row>,
    targets: Row[],
    publish: () => void,
    label: string,
    warmPorts?: Map<string, number>,
  ) => {
    const fin = targets.filter(r => r.ok).slice(0, BATCH);
    if (!fin.length) return 0;

    const canReuse =
      !!warmPorts && fin.every(r => warmPorts.has(r.link.raw)) && (await Tester.isCoreRunning());
    let fPorts: number[] = [];
    let startedHere = false;
    let n = 0;

    try {
      if (canReuse) {
        fPorts = fin.map(r => warmPorts!.get(r.link.raw)!);
      } else {
        const fLinks = fin.map(r => r.link);
        const basePort = await pickBasePort(fLinks.length);
        fPorts = fLinks.map((_, i) => basePort + i);
        setStatus(`${label}: запуск ядра (${fin.length})…`);
        await Tester.startCore(JSON.stringify(buildConfig(fLinks, basePort)), fPorts[fPorts.length - 1]);
        startedHere = true;
      }
      if (cancel.current) return 0;
      setStatus(`${label}: замер (${fin.length})…`);
      const sp = parseJsonArr(await Tester.throughput(fPorts, SPEED_URL, SPEED_MS, SPEED_PARALLEL));
      const by = new Map<number, number>(
        sp.map(x => [x?.port, Math.max(0, Number(x?.mbps) || 0)] as [number, number]),
      );
      const stamp = Date.now();
      fin.forEach((r, i) => {
        const mb = by.get(fPorts[i]);
        if (mb == null) return;
        const cur = acc.get(r.link.raw) ?? r;
        const next: Row = { ...cur, mbps: mb, tested: true, spAt: stamp };
        next.score = calc(next);
        acc.set(r.link.raw, next);
        n++;
      });
    } finally {
      if (startedHere) {
        try {
          await Tester.stopCore();
        } catch {}
      }
    }
    publish();
    return n;
  };

  const runSpeed = async (raws: string[]) => {
    if (selectedCheckBusyRef.current) await abortSelectedCheckIfRunning();
    if (busy.current) {
      pendingSpeed.current = raws;
      showToast('Скорость замерится после текущего прохода');
      return;
    }
    busy.current = true;
    cancel.current = false;
    setRunning(true);
    progress.setValue(0.2);
    const acc = new Map<string, Row>(rowsRef.current.map(r => [r.link.raw, r] as [string, Row]));
    const targets = raws.map(raw => acc.get(raw)).filter((r): r is Row => !!r && r.ok);
    try {
      if (!targets.length) {
        setStatus('Нет живых серверов для замера скорости');
        return;
      }
      const n = await speedStep(acc, targets, () => commit([...acc.values()]), 'Скорость');
      setProgress(1);
      setStatus(`Скорость измерена у ${n} из ${targets.length}`);
    } catch (e: any) {
      if (!cancel.current) setStatus(`Ошибка скорости: ${errText(e)}`);
    } finally {
      persistNow();
      busy.current = false;
      setRunning(false);
    }
  };

  // ---- проверка доменов по требованию на уже найденных живых ----
  const runDomainsOnAlive = async (raws?: string[]) => {
    if (selectedCheckBusyRef.current) await abortSelectedCheckIfRunning();
    if (busy.current) {
      showToast('Дождитесь окончания текущей проверки');
      return;
    }
    const list = domainsRef.current.filter(d => d.on);
    if (!list.length) {
      showToast('Включите хотя бы один домен в настройках');
      return;
    }
    const acc = new Map<string, Row>(rowsRef.current.map(r => [r.link.raw, r] as [string, Row]));
    const targets = (raws ? raws.map(raw => acc.get(raw)) : [...acc.values()])
      .filter((r): r is Row => !!r && r.ok)
      .slice(0, BATCH);
    if (!targets.length) {
      showToast('Нет живых серверов');
      return;
    }
    busy.current = true;
    cancel.current = false;
    setRunning(true);
    setProgress(0.15);
    thump();
    try {
      const tLinks = targets.map(r => r.link);
      const basePort = await pickBasePort(tLinks.length);
      const ports = tLinks.map((_, i) => basePort + i);
      setStatus(`Домены: запуск ядра (${tLinks.length})…`);
      await Tester.startCore(JSON.stringify(buildConfig(tLinks, basePort)), ports[ports.length - 1]);
      if (cancel.current) return;
      setProgress(0.45);
      setStatus(`Домены (${list.length}) · ${tLinks.length} живых…`);
      const pr = parseJsonArr(
        await Tester.probeMulti(
          ports,
          list.map(d => d.url),
          DOMAIN_TIMEOUT,
          PROBE_CONCURRENCY,
        ),
      );
      if (cancel.current) return;
      const byP = new Map<number, boolean[]>(
        pr.map(x => [x?.port, Array.isArray(x?.ok) ? x.ok : []] as [number, boolean[]]),
      );
      targets.forEach((r, i) => {
        const flags = byP.get(ports[i]);
        if (!flags) return;
        const dom: Record<string, boolean> = { ...(r.dom ?? {}) };
        list.forEach((d, idx) => {
          dom[d.key] = !!flags[idx];
        });
        acc.set(r.link.raw, { ...r, dom });
      });
      commit([...acc.values()]);
      setProgress(1);
      setStatus(`Домены проверены у ${targets.length} живых`);
      ding(true);
    } catch (e: any) {
      if (!cancel.current) setStatus(`Ошибка доменов: ${errText(e)}`);
    } finally {
      try {
        await Tester.stopCore();
      } catch {}
      persistNow();
      busy.current = false;
      setRunning(false);
    }
  };

  const stopNow = () => {
    thump();
    cancel.current = true;
    setStatus('Останавливаю…');
    Tester.cancelActive().catch(() => {});
  };

  // ---- 2-ступенчатая турбо-проверка: NIO TCP префильтр (~2 с) → быстрый VLESS тест выживших ----
  const run = async (scope?: string[], srcId?: string) => {
    if (selectedCheckBusyRef.current) await abortSelectedCheckIfRunning();
    if (busy.current) return;
    busy.current = true;
    cancel.current = false;
    pendingSpeed.current = null;
    setRunning(true);
    setInputOpen(false);
    progress.setValue(0);
    thump();

    const startedAt = Date.now();
    const scopeRaws = scope && scope.length ? scope : null;
    const scopeSet = scopeRaws ? new Set(scopeRaws) : null;
    const keep: Row[] = scopeSet ? rowsRef.current.filter(r => !scopeSet.has(r.link.raw)) : [];
    const prevMap = new Map<string, Row>(rowsRef.current.map(r => [r.link.raw, r] as [string, Row]));
    const favSnap = new Set(favsRef.current);
    const cycleOn = cycle;
    const acc = new Map<string, Row>();

    const publish = () => {
      const stale: Row[] = [];
      scopeSet?.forEach(raw => {
        const r = prevMap.get(raw);
        if (r && !acc.has(raw)) stale.push(r);
      });
      commit([...keep, ...stale, ...acc.values()]);
    };

    let lastErr = '';
    let testedN = 0;
    let skipped = 0;
    let rejected = 0;
    let passNo = 0;
    let netLabel = '';
    const errStats = new Map<string, number>();

    const probeDomains = async (targets: { raw: string; port: number }[], tag: string) => {
      const list = domainsRef.current.filter(d => d.on);
      if (!domOnRef.current || !list.length || !targets.length || cancel.current) return;
      const ports = targets.map(t => t.port);
      const urls = list.map(d => d.url);
      setStatus(`${tag}: домены (${list.length}) · ${ports.length} живых…`);
      try {
        const pr = parseJsonArr(
          await Tester.probeMulti(ports, urls, DOMAIN_TIMEOUT, PROBE_CONCURRENCY),
        );
        const byP = new Map<number, boolean[]>(
          pr.map(x => [x?.port, Array.isArray(x?.ok) ? x.ok : []] as [number, boolean[]]),
        );
        targets.forEach(t => {
          const flags = byP.get(t.port);
          if (!flags) return;
          const cur = acc.get(t.raw);
          if (!cur) return;
          const dom: Record<string, boolean> = { ...(cur.dom ?? {}) };
          list.forEach((d, idx) => {
            dom[d.key] = !!flags[idx];
          });
          acc.set(t.raw, { ...cur, dom });
        });
        publish();
      } catch (e: any) {
        if (!cancel.current) lastErr = errText(e);
      }
    };

    try {
      await ensureNotifPermission();
      const netInfoNow = await Tester.getNetworkInfo();
      setNetInfo(netInfoNow);
      if (netInfoNow.vpnMode !== 'routed') setVpnBannerDismissed(false);
      netLabel = netInfoNow.label || '';
      const { links, srcOf, subFail, over } = await gather(input, scopeRaws, favSnap, srcId);
      if (!links.length) {
        setStatus(
          subFail
            ? 'Не удалось загрузить подписки. Проверьте адреса и сеть'
            : 'Не найдено ссылок (vless / vmess / ss / hy2)',
        );
        return;
      }
      await Tester.startForegroundNotice(`Проверка ${links.length} серверов…`);
      if (!scopeRaws) setFilter('all');
      const batches = Math.ceil(links.length / BATCH);

      const record = (link: Vless, r: any, stamp: number) => {
        const raw = link.raw;
        const base = acc.get(raw) ?? resetStats(prevMap.get(raw));
        const src = scopeRaws ? srcId ?? prevMap.get(raw)?.src : srcOf.get(raw);
        acc.set(raw, nextRow(base, link, r, stamp, src));
      };

      // «Теплое» ядро для непрерывного цикла на 1 пачке (<= 200 ссылок)
      let warm: {
        key: string;
        links: Vless[];
        ports: number[];
        portByRaw: Map<string, number>;
      } | null = null;

      // Этап 1: неблокирующий NIO TCP-префильтр отсекает мертвые IP за ~2 с,
      // а выживших сортирует по TCP-отклику, чтобы самые быстрые нашлись первыми.
      const filterByTcp = async (
        chunk: Vless[],
        tag: string,
        batchIdx: number,
      ): Promise<Vless[]> => {
        const tcpCandidates: Vless[] = [];
        const udpBypass: Vless[] = [];
        for (const l of chunk) {
          if (l.params.type === 'kcp' || l.proto === 'hy2') udpBypass.push(l);
          else tcpCandidates.push(l);
        }
        if (!tcpCandidates.length) return chunk;

        const uniqMap = new Map<string, { host: string; port: number }>();
        for (const l of tcpCandidates) {
          const k = `${l.host}:${l.port}`;
          if (!uniqMap.has(k)) uniqMap.set(k, { host: l.host, port: l.port });
        }

        setStatus(`${tag}${netLabel ? ` (${netLabel})` : ''}: TCP ${chunk.length}…`);
        setProgress((batchIdx + 0.08) / batches);

        try {
          const res = await Tester.tcpPrefilter([...uniqMap.values()], 0);
          if (cancel.current) return [];
          const aliveSet = new Set(res.alive);
          const unresolvedSet = new Set(res.unresolved ?? []);
          const survivors: Vless[] = [...udpBypass];
          const deferredUnresolved: Vless[] = [];
          const deadNow: Vless[] = [];
          for (const l of tcpCandidates) {
            const key = `${l.host}:${l.port}`;
            if (aliveSet.has(key)) survivors.push(l);
            else if (unresolvedSet.has(key)) deferredUnresolved.push(l);
            else deadNow.push(l);
          }

          // Сразу отмечаем TCP-мертвые красными (уходят вниз)
          if (deadNow.length) {
            const stamp = Date.now();
            deadNow.forEach(l => {
              errStats.set('tcp', (errStats.get('tcp') ?? 0) + 1);
              record(l, { ok: false, latency: -1, err: 'tcp' }, stamp);
            });
            publish();
          }

          // Сортируем выживших по TCP-пингам, чтобы самые быстрые серверы появились первыми
          survivors.sort((a, b) => {
            const ta = res.tcpMs[`${a.host}:${a.port}`] ?? 99999;
            const tb = res.tcpMs[`${b.host}:${b.port}`] ?? 99999;
            return ta - tb;
          });
          // Домены с FakeIP/неответившим DNS при активном туннеле не отбрасываем, а проверяем через Xray
          if (deferredUnresolved.length) survivors.push(...deferredUnresolved);
          setProgress((batchIdx + 0.28) / batches);
          return survivors;
        } catch {
          // Если нативный префильтр недоступен, проверяем весь chunk через Xray как обычно
          return chunk;
        }
      };

      const startChunk = async (
        chunk: Vless[],
        tag: string,
      ): Promise<{ ports: number[]; portByRaw: Map<string, number> }> => {
        const basePort = await pickBasePort(chunk.length);
        const ports = chunk.map((_, i) => basePort + i);
        setStatus(`${tag}${netLabel ? ` (${netLabel})` : ''}: ядро (${chunk.length})…`);
        await Tester.startCore(JSON.stringify(buildConfig(chunk, basePort)), ports[ports.length - 1]);
        const portByRaw = new Map<string, number>();
        chunk.forEach((l, i) => portByRaw.set(l.raw, ports[i]));
        return { ports, portByRaw };
      };

      const probeStarted = async (
        chunk: Vless[],
        ports: number[],
        tag: string,
        batchIdx: number,
        origCount: number,
      ) => {
        const linkByPort = new Map<number, Vless>();
        chunk.forEach((l, i) => linkByPort.set(ports[i], l));
        const recorded = new Set<number>();

        const applyBatch = (items: any[], stamp: number) => {
          let changed = false;
          for (const res of items) {
            const p = Number(res?.port);
            if (!Number.isFinite(p) || recorded.has(p)) continue;
            const link = linkByPort.get(p);
            if (!link) continue;
            recorded.add(p);
            if (!res.ok && typeof res.err === 'string' && res.err && res.err !== 'cancel') {
              errStats.set(res.err, (errStats.get(res.err) ?? 0) + 1);
            }
            record(link, res, stamp);
            changed = true;
          }
          return changed;
        };

        const tcpBadge = origCount > chunk.length ? `TCP ${origCount}→${chunk.length} · ` : '';
        setStatus(`${tag}${netLabel ? ` (${netLabel})` : ''}: ${tcpBadge}0/${chunk.length}`);

        const unsub = Tester.onProbeBatch(ev => {
          if (cancel.current) return;
          try {
            const items = parseJsonArr(ev.items);
            const changed = applyBatch(items, Date.now());
            const done = Math.min(chunk.length, Math.max(recorded.size, Number(ev.done) || 0));
            const aliveNow = [...acc.values()].filter(r => r.ok).length;
            setStatus(
              `${tag}${netLabel ? ` (${netLabel})` : ''}: ${tcpBadge}${done}/${chunk.length} · живых ${aliveNow}`,
            );
            setProgress((batchIdx + 0.3 + (done / Math.max(1, chunk.length)) * 0.65) / batches);
            if (changed) publish();
          } catch {}
        });

        try {
          const pr = parseJsonArr(
            await Tester.probe(
              ports,
              PROBE_URL,
              PROBE_FALLBACK_URL,
              PROBE_TIMEOUT,
              PROBE_CONCURRENCY,
            ),
          );
          if (cancel.current) return;
          const byP = new Map<number, any>(pr.map(x => [x?.port, x] as [number, any]));
          const stamp = Date.now();
          let changed = false;
          chunk.forEach((link, i) => {
            const p = ports[i];
            if (recorded.has(p)) return;
            recorded.add(p);
            const res = byP.get(p);
            if (res && !res.ok && typeof res.err === 'string' && res.err && res.err !== 'cancel') {
              errStats.set(res.err, (errStats.get(res.err) ?? 0) + 1);
            }
            record(link, res, stamp);
            changed = true;
          });
          if (changed) publish();
        } finally {
          unsub();
        }

        const alive = chunk
          .map((l, i) => ({ raw: l.raw, port: ports[i] }))
          .filter(t => acc.get(t.raw)?.ok);
        if (!cancel.current && alive.length) await probeDomains(alive, tag);
      };

      const probeChunk = async (
        chunk: Vless[],
        tag: string,
        budget: { left: number },
        keepWarm: boolean,
        batchIdx: number,
        origCount: number,
        warmKey: string,
      ): Promise<void> => {
        if (!chunk.length) return;
        let refused = '';
        let started = false;
        try {
          const { ports, portByRaw } = await startChunk(chunk, tag);
          started = true;
          await probeStarted(chunk, ports, tag, batchIdx, origCount);
          if (keepWarm && !cancel.current) {
            warm = { key: warmKey, links: chunk, ports, portByRaw };
          }
          return;
        } catch (e: any) {
          const msg = errText(e);
          if (cancel.current || msg.includes('cancelled')) return;
          if (msg.includes('xray exited')) refused = msg;
          else {
            lastErr = msg;
            skipped += chunk.length;
            setStatus(`${tag}: ошибка - ${msg}`);
            return;
          }
        } finally {
          if (!keepWarm || !started || cancel.current) {
            if (!keepWarm || !warm) {
              try {
                await Tester.stopCore();
              } catch {}
            }
          }
        }

        budget.left--;
        if (chunk.length === 1 && budget.left >= 0) {
          record(chunk[0], null, Date.now());
          rejected++;
          publish();
          return;
        }
        if (budget.left < 0 || cancel.current) {
          lastErr = refused;
          skipped += chunk.length;
          setStatus(`${tag}: ошибка - ${refused}`);
          return;
        }
        const mid = chunk.length >> 1;
        await probeChunk(chunk.slice(0, mid), tag, budget, false, batchIdx, origCount, '');
        await probeChunk(chunk.slice(mid), tag, budget, false, batchIdx, origCount, '');
      };

      const passOnce = async (n: number) => {
        for (let off = 0, b = 1; off < links.length && !cancel.current; off += BATCH, b++) {
          const chunk = links.slice(off, off + BATCH);
          const tag = cycleOn
            ? `Проход ${n}${batches > 1 ? ` · ${b}/${batches}` : ''}`
            : batches > 1
              ? `Пачка ${b}/${batches}`
              : 'Быстро';

          const survivors = await filterByTcp(chunk, tag, b - 1);
          if (cancel.current) break;
          if (!survivors.length) {
            setProgress(b / batches);
            continue;
          }

          const keepWarm = cycleOn && batches === 1;
          const warmKey = keepWarm
            ? survivors
                .map(x => x.raw)
                .sort()
                .join('\n')
            : '';

          if (keepWarm && warm && warm.key === warmKey && (await Tester.isCoreRunning())) {
            try {
              await probeStarted(warm.links, warm.ports, tag, b - 1, chunk.length);
              setProgress(b / batches);
              continue;
            } catch {
              if (cancel.current) break;
              warm = null;
            }
          }

          if (warm) {
            warm = null;
            try {
              await Tester.stopCore();
            } catch {}
          }

          await probeChunk(survivors, tag, { left: 16 }, keepWarm, b - 1, chunk.length, warmKey);
          setProgress(b / batches);
        }
      };

      const doSpeed = async (auto: boolean) => {
        const want = pendingSpeed.current;
        pendingSpeed.current = null;
        let targets: Row[] = [];
        if (want) targets = want.map(raw => acc.get(raw)).filter((r): r is Row => !!r && r.ok);
        else if (auto) targets = pickTargets(acc.values(), favSnap);
        if (!targets.length) {
          if (want) showToast('Этих серверов нет среди живых');
          return;
        }
        try {
          testedN += await speedStep(
            acc,
            targets,
            publish,
            cycleOn ? `Проход ${passNo}: скорость` : 'Скорость',
            warm?.portByRaw,
          );
        } catch (e: any) {
          if (!cancel.current) lastErr = errText(e);
        }
      };

      while (!cancel.current) {
        passNo++;
        progress.setValue(0);
        skipped = 0;
        rejected = 0;
        lastErr = '';
        errStats.clear();
        await passOnce(passNo);
        if (cancel.current) break;

        // В фоне авто-замер скорости пропускаем, чтобы не сжигать мобильный трафик
        const autoSpeed = cycleOn && cycleSpeedRef.current && appActiveRef.current;
        if (autoSpeed || pendingSpeed.current) await doSpeed(autoSpeed);
        if (!cycleOn || cancel.current) break;

        const aliveNow = [...acc.values()].filter(r => r.ok).length;
        await Tester.startForegroundNotice(
          `Проход ${passNo} · живых ${aliveNow} из ${links.length}`,
        );
        setStatus(
          appActiveRef.current
            ? `Проход ${passNo}: живых ${aliveNow}/${links.length} → проход ${passNo + 1}…`
            : `Фон · проход ${passNo}: живых ${aliveNow}/${links.length}`,
        );
        if (appActiveRef.current) {
          await yieldFrame();
        } else {
          // В фоне сохраняем 1 раз за проход (только если есть изменения) и делаем мягкую паузу 8 с
          await persistNow(true);
          await waitInterruptible(BG_CYCLE_PAUSE_MS, () => cancel.current || appActiveRef.current);
        }
      }
      setProgress(1);

      const sec = ((Date.now() - startedAt) / 1000).toFixed(1);
      const aliveN = [...acc.values()].filter(r => r.ok).length;
      let msg = cancel.current
        ? `Остановлено${cycleOn ? ` (проходов: ${passNo})` : ''}: живых ${aliveN} из ${acc.size}`
        : `Готово${netLabel ? ` (${netLabel})` : ''}: живых ${aliveN} из ${links.length} за ${sec} с`;
      if (aliveN === 0 && errStats.size > 0 && !cancel.current) {
        const topErrs = [...errStats.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k, v]) => `${k}: ${v}`)
          .join(', ');
        msg += ` [${topErrs}]`;
      }
      if (testedN) msg += ` · скорость: ${testedN}`;
      if (rejected) msg += ` · отклонено: ${rejected}`;
      if (skipped) msg += ` · пропущено: ${skipped} (${lastErr})`;
      else if (lastErr) msg += ` · ошибка: ${lastErr}`;
      if (subFail) msg += ` · подписок не загружено: ${subFail}`;
      if (over) msg += ` · сверх лимита ${MAX_LINKS}: ${over}`;
      setStatus(msg);
      ding(aliveN > 0);
    } catch (e: any) {
      if (!cancel.current) setStatus(`Ошибка: ${errText(e)}`);
    } finally {
      try {
        await Tester.stopCore();
      } catch {}
      await Tester.stopForegroundNotice();
      await persistNow(true);
      busy.current = false;
      setRunning(false);
      const want = pendingSpeed.current;
      pendingSpeed.current = null;
      const wantSel = selectedNeedsCheckRef.current;
      if (want && !cancel.current) {
        runSpeed(want);
      } else if (wantSel && !cancel.current && appActiveRef.current) {
        checkSelectedRef.current(wantSel, { silent: true }).catch(() => {});
      }
    }
  };

  const checkSub = async (sub: Sub) => {
    let raws = await readSubCache(sub.id);
    if (!raws?.length) raws = rowsRef.current.filter(r => r.src === sub.id).map(r => r.link.raw);
    if (!raws.length) {
      showToast('Сначала обновите подписку');
      return;
    }
    run(raws, sub.id);
  };

  // ---- группы ----
  const openEditor = (g?: Group, withRaw?: string) => {
    setMenuRaw(null);
    setEditor(
      g
        ? { id: g.id, name: g.name, color: g.color, addAlive: false, withRaw: null }
        : {
            id: null,
            name: `Группа ${groups.length + 1}`,
            color: GROUP_COLORS[groups.length % GROUP_COLORS.length],
            addAlive: false,
            withRaw: withRaw ?? null,
          },
    );
  };

  const saveEditor = () => {
    if (!editor) return;
    const name = editor.name.trim();
    if (!name) {
      showToast('Введите название группы');
      return;
    }
    if (editor.id) {
      saveGroups(
        groupsRef.current.map(g => (g.id === editor.id ? { ...g, name, color: editor.color } : g)),
      );
    } else {
      const members = new Set<string>();
      if (editor.withRaw) members.add(editor.withRaw);
      if (editor.addAlive) rowsRef.current.forEach(r => r.ok && members.add(r.link.raw));
      const g: Group = { id: newId(), name, color: editor.color, members: [...members] };
      saveGroups([...groupsRef.current, g]);
      setFilter('g:' + g.id);
    }
    setEditor(null);
  };

  const deleteGroup = (id: string) => {
    Alert.alert('Удалить группу?', 'Серверы останутся в результатах, удалится только группа.', [
      { text: 'Отмена', style: 'cancel' },
      {
        text: 'Удалить',
        style: 'destructive',
        onPress: () => {
          saveGroups(groupsRef.current.filter(g => g.id !== id));
          setFilter(f => (f === 'g:' + id ? 'all' : f));
          setEditor(null);
        },
      },
    ]);
  };

  // ---- производные данные ----
  const rowByRaw = useMemo(() => new Map(rows.map(r => [r.link.raw, r] as [string, Row])), [rows]);

  const rowFor = useCallback(
    (raw: string): Row | null => {
      const r = rowByRaw.get(raw);
      if (r) return r;
      let p = phCache.current.get(raw);
      if (p === undefined) {
        const link = parseVless(raw);
        p = link
          ? {
              link,
              ok: false,
              lat: null,
              avg: null,
              mbps: null,
              sum: 0,
              runs: 0,
              score: 0,
              tested: false,
              at: 0,
              spAt: 0,
              unchecked: true,
            }
          : null;
        if (phCache.current.size > 5000) phCache.current.clear();
        phCache.current.set(raw, p);
      }
      return p;
    },
    [rowByRaw],
  );

  const activeGroup = useMemo(
    () => (filter.startsWith('g:') ? groups.find(g => g.id === filter.slice(2)) ?? null : null),
    [filter, groups],
  );
  const activeSub = useMemo(
    () => (filter.startsWith('s:') ? subs.find(x => x.id === filter.slice(2)) ?? null : null),
    [filter, subs],
  );
  const activeDom = useMemo(
    () => (filter.startsWith('d:') ? domains.find(d => d.key === filter.slice(2)) ?? null : null),
    [filter, domains],
  );

  const good = useMemo(() => rows.filter(r => r.ok), [rows]);
  const cmp = useMemo(() => makeRowComparator(sortKey), [sortKey]);
  const onDomains = useMemo(() => domains.filter(d => d.on), [domains]);

  const domCounts = useMemo(() => {
    const m = new Map<string, number>();
    good.forEach(r => {
      if (r.dom) for (const k in r.dom) if (r.dom[k]) m.set(k, (m.get(k) ?? 0) + 1);
    });
    return m;
  }, [good]);

  const domStr = useCallback(
    (r: Row) => {
      if (!r.ok || !r.dom) return '';
      return onDomains
        .filter(d => r.dom![d.key] !== undefined)
        .map(d => `${d.label.replace(/[|:]/g, ' ')}:${r.dom![d.key] ? 1 : 0}`)
        .join('|');
    },
    [onDomains],
  );

  const shown = useMemo(() => {
    let list: Row[];
    if (filter === 'alive') list = good;
    else if (filter === 'fav') list = [...favs].map(rowFor).filter((r): r is Row => !!r);
    else if (activeGroup) list = activeGroup.members.map(rowFor).filter((r): r is Row => !!r);
    else if (activeSub) list = rows.filter(r => r.src === activeSub.id);
    else if (activeDom) list = good.filter(r => r.dom?.[activeDom.key]);
    else list = rows;
    return [...list].sort(cmp);
  }, [filter, rows, good, favs, activeGroup, activeSub, activeDom, rowFor, cmp]);

  const shownAlive = useMemo(() => shown.filter(r => r.ok), [shown]);
  const inputCount = useMemo(() => {
    const t = input.trim();
    return t ? t.split(/\s+/).length : 0;
  }, [input]);
  const enabledSubs = useMemo(() => subs.filter(x => x.enabled).length, [subs]);

  const dotsMap = useMemo(() => {
    const m = new Map<string, string[]>();
    groups.forEach(g =>
      g.members.forEach(raw => {
        const a = m.get(raw) ?? [];
        a.push(g.color);
        m.set(raw, a);
      }),
    );
    const out = new Map<string, string>();
    m.forEach((a, k) => out.set(k, a.join(',')));
    return out;
  }, [groups]);

  const scopeRaws = activeGroup ? activeGroup.members : filter === 'fav' ? [...favs] : null;
  const menuRow = menuRaw ? rowFor(menuRaw) : null;
  const selectedRow = useMemo(
    () => (selectedRaw ? rowFor(selectedRaw) : null),
    [selectedRaw, rowFor],
  );
  const selectedDomItems = useMemo(
    () =>
      onDomains.map(d => ({
        key: d.key,
        label: d.label,
        ok: selectedRow?.ok ? selectedRow.dom?.[d.key] : undefined,
      })),
    [onDomains, selectedRow],
  );

  const showBar = rows.length > 0 || groups.length > 0 || favs.size > 0 || subs.length > 0;
  const canRun = inputCount > 0 || favs.size > 0 || enabledSubs > 0;
  const dotScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.7] });
  const dotOpacity = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 0.3] });

  const sourceParts: string[] = [];
  if (inputCount) sourceParts.push(`ссылок: ${inputCount}`);
  if (enabledSubs) sourceParts.push(`подписок: ${enabledSubs}`);
  if (favs.size) sourceParts.push(`★ ${favs.size}`);

  const pasteClipboard = async () => {
    try {
      const txt = (await Clipboard.getStringAsync()).slice(0, MAX_SAVED_INPUT * 5);
      if (txt.trim()) {
        setInput(txt);
        tap();
        showToast('Вставлено из буфера');
      } else {
        showToast('Буфер обмена пуст');
      }
    } catch {}
  };

  const renderItem = useCallback(
    ({ item, index }: { item: Row; index: number }) => (
      <ResultItem
        item={item}
        index={index}
        fav={favs.has(item.link.raw)}
        selected={selectedRaw === item.link.raw}
        dots={dotsMap.get(item.link.raw) ?? ''}
        doms={domStr(item)}
        fmtWhen={fmtWhen}
        theme={theme}
        onCopy={tapSwitch ? selectAndSwitch : selectAndTest}
        onFav={toggleFav}
        onMenu={openMenu}
      />
    ),
    [favs, selectedRaw, dotsMap, domStr, theme, tapSwitch, selectAndSwitch, selectAndTest, toggleFav, openMenu],
  );

  // ---- Компактный главный экран: минимум блоков, список сразу наверху ----
  const listHeader = (
    <View style={s.headerBody}>
      {/* 1. Сворачиваемая строка источников */}
      <View style={[s.sourceCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Pressable
          style={s.sourceRow}
          onPress={() => {
            tap();
            setInputOpen(v => !v);
          }}
        >
          <Text
            style={[s.sourceSummary, { color: sourceParts.length ? theme.textStrong : theme.textHint }]}
            numberOfLines={1}
          >
            {sourceParts.length ? sourceParts.join(' · ') : 'vless / vmess / ss / hy2 или подписка'}
          </Text>
          <View style={s.rowGap}>
            <ActionBtn
              label="Вставить"
              compact
              theme={theme}
              disabled={running}
              onPress={pasteClipboard}
            />
            <ActionBtn
              label={inputOpen ? '▲' : '✎'}
              compact
              theme={theme}
              accessibilityLabel={inputOpen ? 'Свернуть ввод' : 'Редактировать ссылки'}
              onPress={() => {
                tap();
                setInputOpen(v => !v);
              }}
            />
          </View>
        </Pressable>

        {inputOpen && (
          <View style={s.inputExpand}>
            <TextInput
              style={[
                s.input,
                { backgroundColor: theme.deep, color: theme.textStrong, borderColor: theme.borderSubtle },
              ]}
              multiline
              value={input}
              onChangeText={setInput}
              editable={!running}
              placeholder="vless://, vmess://, ss://, hy2:// или URL подписки"
              placeholderTextColor={theme.textHint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
            />
            <View style={s.inputFoot}>
              <Text style={[s.inputHint, { color: theme.textMuted }]}>
                Пачка до {BATCH} серверов за запуск
              </Text>
              <ActionBtn
                label="Очистить"
                compact
                theme={theme}
                disabled={running || !input}
                onPress={() => setInput('')}
              />
            </View>
          </View>
        )}
      </View>

      {/* 2. Одна строка запуска: ⚡ Быстро + ↻ Цикл */}
      <View style={s.ctaRow}>
        <Pressable
          disabled={!running && !canRun}
          accessibilityRole="button"
          accessibilityLabel={running ? 'Остановить' : cycle ? 'Запустить цикл' : 'Быстрая проверка'}
          onPress={() => {
            if (running) stopNow();
            else run();
          }}
          style={({ pressed }) => [
            s.primaryCta,
            {
              backgroundColor: running ? theme.danger : theme.accent,
              borderColor: running ? theme.danger : theme.accent,
            },
            !running && !canRun && { opacity: 0.42 },
            pressed && { opacity: 0.86 },
          ]}
        >
          <Text style={[s.primaryIcon, { color: theme.onAccent }]}>
            {running ? '■' : cycle ? '↻' : '⚡'}
          </Text>
          <Text style={[s.primaryText, { color: theme.onAccent }]} numberOfLines={1}>
            {running ? 'Остановить' : cycle ? 'Цикл' : 'Быстро'}
          </Text>
        </Pressable>

        <Pressable
          disabled={running}
          accessibilityRole="button"
          accessibilityState={{ selected: cycle }}
          accessibilityLabel="Циклическая проверка без паузы"
          onPress={() => {
            tap();
            setCycle(v => !v);
          }}
          style={({ pressed }) => [
            s.cycleToggle,
            {
              backgroundColor: cycle ? theme.accentFill : theme.raised,
              borderColor: cycle ? theme.accentBorder : theme.border,
            },
            running && { opacity: 0.45 },
            pressed && { opacity: 0.78 },
          ]}
        >
          <Text
            style={[s.cycleToggleT, { color: cycle ? theme.accentSoft : theme.textBody }]}
            numberOfLines={1}
          >
            ↻ Цикл
          </Text>
        </Pressable>
      </View>

      {/* 3. Статус проверки: компактная плашка в процессе, легкая подпись в простое */}
      {running ? (
        <View style={[s.statusStrip, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={s.statusRow}>
            <View style={s.dotWrap}>
              <Animated.View
                style={[
                  s.dotHalo,
                  {
                    backgroundColor: theme.accent,
                    opacity: dotOpacity,
                    transform: [{ scale: dotScale }],
                  },
                ]}
              />
              <View style={[s.dot, { backgroundColor: theme.accent }]} />
            </View>
            <Text style={[s.statusText, { color: theme.textBody }]} numberOfLines={2}>
              {status}
            </Text>
          </View>
          <View style={[s.track, { backgroundColor: theme.deep }]}>
            <Animated.View
              style={[
                s.fill,
                {
                  backgroundColor: theme.accent,
                  transform: [{ scaleX: progress }],
                  transformOrigin: 'left center',
                },
              ]}
            />
          </View>
        </View>
      ) : (
        status !== '' && (
          <View style={s.statusInline}>
            <View style={[s.dot, { backgroundColor: theme.good }]} />
            <Text style={[s.statusInlineText, { color: theme.textMuted }]} numberOfLines={1}>
              {status}
            </Text>
          </View>
        )
      )}

      {/* 3b. Подсказка при активном туннеле без обхода (мешает поиску на мобильных белых списках) */}
      {netInfo.vpnMode === 'routed' && !vpnBannerDismissed && (
        <View style={[s.vpnBanner, { backgroundColor: theme.warnBg, borderColor: theme.warnBorder }]}>
          <Text style={[s.vpnBannerText, { color: theme.textStrong }]}>
            Активный туннель не дает проверять узлы напрямую. Для мобильных белых списков в v2RayTun
            откройте: Настройки → Маршрутизация → Маршрутизация выбранных приложений → Режим обхода
            → отметьте VLESS Checker и переподключите туннель.
          </Text>
          <View style={s.rowGap}>
            {v2rayInstalled && (
              <ActionBtn
                label={switchHelperOn ? 'В раздел обхода' : 'Открыть v2RayTun'}
                compact
                theme={theme}
                onPress={() => {
                  tap();
                  Tester.openV2RayTunBypass()
                    .then(r => {
                      if (r.mode === 'killed') {
                        refreshEnv().catch(() => {});
                        promptKilledHelperAlert();
                        return;
                      }
                      if (r.message) showToast(r.message);
                    })
                    .catch(() => {});
                }}
              />
            )}
            {v2rayInstalled && !switchHelperOn && (
              <ActionBtn
                label="Автопереход"
                compact
                theme={theme}
                onPress={() => {
                  tap();
                  promptAccessibilityGuide();
                }}
              />
            )}
            <ActionBtn
              label="Скрыть"
              compact
              theme={theme}
              onPress={() => setVpnBannerDismissed(true)}
            />
          </View>
        </View>
      )}

      {/* 4. Фильтры (включая группы и домены) + кнопка «Копировать» в 1 ряд */}
      {showBar && (
        <>
          <View style={s.filterCopyRow}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={s.flex1}
              contentContainerStyle={s.filterIn}
              keyboardShouldPersistTaps="handled"
            >
              <FilterChip
                label={`Живые ${good.length}`}
                active={filter === 'alive'}
                dotColor={good.length ? theme.good : undefined}
                theme={theme}
                onPress={() => setFilter(f => (f === 'alive' ? 'all' : 'alive'))}
              />
              <FilterChip
                label={`Все ${rows.length}`}
                active={filter === 'all'}
                theme={theme}
                onPress={() => setFilter('all')}
              />
              <FilterChip
                label={`★ ${favs.size}`}
                active={filter === 'fav'}
                theme={theme}
                onPress={() => setFilter('fav')}
              />
              {groups.map(g => (
                <FilterChip
                  key={g.id}
                  label={`${g.name} ${g.members.length}`}
                  dotColor={g.color}
                  active={filter === 'g:' + g.id}
                  theme={theme}
                  onPress={() => setFilter('g:' + g.id)}
                  onLongPress={() => openEditor(g)}
                />
              ))}
              {domCounts.size > 0 &&
                onDomains.length > 0 &&
                onDomains.map(d => (
                  <FilterChip
                    key={d.key}
                    label={`${d.label} ✓ ${domCounts.get(d.key) ?? 0}`}
                    dotColor={theme.good}
                    active={filter === 'd:' + d.key}
                    theme={theme}
                    onPress={() => setFilter(f => (f === 'd:' + d.key ? 'all' : 'd:' + d.key))}
                  />
                ))}
              {activeSub && (
                <FilterChip
                  label={activeSub.name}
                  active
                  theme={theme}
                  onPress={() => setFilter('all')}
                />
              )}
              <FilterChip label="+" dashed theme={theme} onPress={() => openEditor()} />
            </ScrollView>

            {shownAlive.length > 0 && (
              <ActionBtn
                label={`Копир. (${shownAlive.length})`}
                compact
                variant="primary"
                theme={theme}
                onPress={() =>
                  copyText(
                    shownAlive.map(r => r.link.raw).join('\n'),
                    `Скопировано: ${shownAlive.length}`,
                  )
                }
              />
            )}
          </View>

          {scopeRaws && (
            <View style={[s.scopeBar, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[s.scopeTitle, { color: theme.textStrong }]} numberOfLines={1}>
                {activeGroup ? activeGroup.name : 'Избранное'} ({scopeRaws.length})
              </Text>
              <View style={s.rowGap}>
                <ActionBtn
                  label="Проверить"
                  compact
                  variant="primary"
                  theme={theme}
                  disabled={running || !scopeRaws.length}
                  onPress={() => run(scopeRaws)}
                />
                {activeGroup && (
                  <ActionBtn
                    label="Править"
                    compact
                    theme={theme}
                    onPress={() => openEditor(activeGroup)}
                  />
                )}
              </View>
            </View>
          )}

          {activeSub && (
            <View style={[s.scopeBar, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <Text style={[s.scopeTitle, { color: theme.textStrong }]} numberOfLines={1}>
                {activeSub.name} ({activeSub.count || 0})
              </Text>
              <View style={s.rowGap}>
                <ActionBtn
                  label="Проверить"
                  compact
                  variant="primary"
                  theme={theme}
                  disabled={running}
                  onPress={() => checkSub(activeSub)}
                />
                <ActionBtn
                  label={refreshing === activeSub.id ? '…' : 'Обновить'}
                  compact
                  theme={theme}
                  disabled={!!refreshing}
                  onPress={() => refreshSub(activeSub.id)}
                />
              </View>
            </View>
          )}
        </>
      )}
    </View>
  );

  const empty = (() => {
    if (activeGroup || filter === 'fav') {
      return (
        <View style={s.empty}>
          <Text style={[s.emptyText, { color: theme.textMuted }]}>
            {activeGroup
              ? 'В группе пока пусто. Нажмите ⋮ у сервера, чтобы добавить.'
              : 'Отмечайте нужные серверы звездочкой ★.'}
          </Text>
        </View>
      );
    }
    if (activeSub) {
      return (
        <View style={s.empty}>
          <Text style={[s.emptyText, { color: theme.textMuted }]}>
            Нажмите «Проверить» для этой подписки.
          </Text>
        </View>
      );
    }
    if (activeDom) {
      return (
        <View style={s.empty}>
          <Text style={[s.emptyText, { color: theme.textMuted }]}>
            Нет серверов с доступом к {activeDom.label}.
          </Text>
        </View>
      );
    }
    if (rows.length === 0) {
      if (running) return null;
      return (
        <View style={s.empty}>
          <Text style={[s.emptyHead, { color: theme.textStrong }]}>Быстрая проверка VLESS</Text>
          <Text style={[s.emptyText, { color: theme.textMuted }]}>
            Вставьте ссылки или добавьте подписку и нажмите «⚡ Быстро». Сначала TCP-фильтр за пару секунд отсечет мертвые, затем живые сразу появятся сверху (нажатие по строке сразу проверяет узел в верхней карточке).
          </Text>
        </View>
      );
    }
    return (
      <View style={s.empty}>
        <Text style={[s.emptyText, { color: theme.textMuted }]}>Живых серверов нет</Text>
      </View>
    );
  })();

  const topInset = sysInsets.top;
  const bottomInset = sysInsets.bottom;

  return (
    <AppErrorBoundary theme={theme}>
      <KeyboardAvoidingView
        style={[s.root, { backgroundColor: theme.bg }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <StatusBar style={theme.statusBar} />
        <JourneyBackdrop theme={theme} />

        {/* Верхняя панель */}
        <View
          style={[
            s.topBar,
            {
              paddingTop: topInset + 8,
              backgroundColor: theme.id === 'journey' ? 'transparent' : theme.surface,
              borderBottomColor: theme.borderSubtle,
            },
          ]}
        >
          <View style={s.brandBlock}>
            <View
              style={[
                s.brandIconWrap,
                { backgroundColor: theme.accentFill, borderColor: theme.accentBorder },
              ]}
            >
              <Image source={BRAND_ICON} style={s.brandIcon} />
            </View>
            <View style={s.titleCol}>
              <Text
                style={[
                  s.appTitle,
                  { color: theme.textStrong },
                  theme.id === 'journey' && s.appTitleSerif,
                ]}
                numberOfLines={1}
              >
                VLESS Checker
              </Text>
              {theme.id === 'journey' && (
                <LinearGradient
                  colors={[theme.gold, 'transparent']}
                  start={{ x: 0, y: 0.5 }}
                  end={{ x: 1, y: 0.5 }}
                  style={s.goldLine}
                />
              )}
            </View>
          </View>

          <View style={s.rowGap}>
            <ActionBtn
              label="Подписки"
              compact
              badge={subs.length}
              variant={enabledSubs > 0 ? 'toggle' : 'idle'}
              theme={theme}
              onPress={() => {
                tap();
                setSubMsg('');
                setSubEdit(null);
                setSubsOpen(true);
              }}
            />
            <ActionBtn
              label="⚙"
              compact
              theme={theme}
              accessibilityLabel="Настройки, домены, скорость и тема"
              onPress={() => {
                tap();
                setSettingsOpen(true);
              }}
            />
          </View>
        </View>

        {/* Закрепленная карточка выбранного узла над списком */}
        {selectedRow && (
          <View
            style={[
              s.fixedSelectedWrap,
              {
                backgroundColor: theme.id === 'journey' ? 'transparent' : theme.bg,
                borderBottomColor: theme.borderSubtle,
              },
            ]}
          >
            <SelectedCard
              row={selectedRow}
              checking={selectedChecking}
              checkingStage={selectedStage}
              domItems={selectedDomItems}
              v2rayInstalled={v2rayInstalled}
              fmtWhen={fmtWhen}
              theme={theme}
              onCheck={() => {
                tap();
                checkSelected(selectedRow.link.raw);
              }}
              onSwitch={() => selectAndSwitch(selectedRow.link.raw)}
              onCopy={() => copyRaw(selectedRow.link.raw)}
              onClear={() => {
                tap();
                setSelected(null);
              }}
            />
          </View>
        )}

        <FlatList
          data={shown}
          keyExtractor={keyOf}
          renderItem={renderItem}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={empty ?? undefined}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={[s.content, { paddingBottom: 80 + bottomInset }]}
          initialNumToRender={16}
          maxToRenderPerBatch={16}
          windowSize={9}
        />

        {/* Единое окно настроек и инструментов */}
        <Modal
          visible={settingsOpen}
          transparent
          animationType="fade"
          onRequestClose={() => setSettingsOpen(false)}
        >
          <Pressable
            style={[s.modalBack, { backgroundColor: theme.scrim }]}
            onPress={() => setSettingsOpen(false)}
          >
            <Pressable
              style={[
                s.modalCard,
                { backgroundColor: theme.surface, borderColor: theme.border, paddingBottom: 22 + bottomInset },
              ]}
              onPress={() => {}}
            >
              <View style={[s.grabber, { backgroundColor: theme.border }]} />
              <Text style={[s.modalTitle, { color: theme.textStrong }]}>Инструменты и настройки</Text>

              <ScrollView style={{ maxHeight: 480 }} showsVerticalScrollIndicator={false}>
                <View style={s.settingsBody}>
                  {/* Действия с найденными живыми */}
                  <Text style={[s.secLabel, { color: theme.textMuted }]}>По найденным живым ({good.length})</Text>
                  <View style={s.modalRowLeft}>
                    <ActionBtn
                      label="Проверить домены"
                      compact
                      variant="primary"
                      theme={theme}
                      disabled={running || good.length === 0}
                      onPress={() => {
                        setSettingsOpen(false);
                        runDomainsOnAlive(shownAlive.map(r => r.link.raw));
                      }}
                    />
                    <ActionBtn
                      label={`Скорость (топ-${TOP_N})`}
                      compact
                      theme={theme}
                      disabled={good.length === 0}
                      onPress={() => {
                        setSettingsOpen(false);
                        const raws = pickTargets(shown, favsRef.current).map(r => r.link.raw);
                        if (!raws.length) showToast('Нет живых серверов');
                        else runSpeed(raws);
                      }}
                    />
                    <ActionBtn
                      label="Очистить"
                      compact
                      variant="danger"
                      theme={theme}
                      disabled={running || rows.length === 0}
                      onPress={clearResults}
                    />
                  </View>

                  {/* Сортировка */}
                  <Text style={[s.secLabel, { color: theme.textMuted }]}>Сортировка</Text>
                  <View style={s.modalRowLeft}>
                    {SORTS.map(o => (
                      <ActionBtn
                        key={o.key}
                        label={o.label}
                        compact
                        variant={sortKey === o.key ? 'toggle' : 'idle'}
                        theme={theme}
                        onPress={() => {
                          tap();
                          setSortKey(o.key);
                        }}
                      />
                    ))}
                  </View>

                  {/* Опции проверки */}
                  <Text style={[s.secLabel, { color: theme.textMuted }]}>Режим проверки</Text>
                  <Pressable
                    style={s.gRow}
                    disabled={running}
                    onPress={() => {
                      tap();
                      setDomOn(v => !v);
                    }}
                  >
                    <Text
                      style={[
                        s.checkMark,
                        { width: 24, color: domOn ? theme.accent : theme.textHint },
                      ]}
                    >
                      {domOn ? '☑' : '☐'}
                    </Text>
                    <View style={s.flex1}>
                      <Text style={[s.gName, { color: theme.textStrong }]}>
                        Авто-проверка доменов
                      </Text>
                      <Text style={[s.subMeta, { color: theme.textMuted }]}>
                        Выкл = максимальная скорость; домены можно проверить вручную кнопкой выше
                      </Text>
                    </View>
                  </Pressable>

                  <Pressable
                    style={s.gRow}
                    onPress={() => {
                      tap();
                      setCycleSpeed(v => !v);
                    }}
                  >
                    <Text
                      style={[
                        s.checkMark,
                        { width: 24, color: cycleSpeed ? theme.accent : theme.textHint },
                      ]}
                    >
                      {cycleSpeed ? '☑' : '☐'}
                    </Text>
                    <Text style={[s.gName, { color: theme.textStrong }]}>
                      Замерять скорость в режиме «Цикл»
                    </Text>
                  </Pressable>

                  <View style={s.modalRowLeft}>
                    <ActionBtn
                      label={`Список доменов (${onDomains.length})`}
                      compact
                      theme={theme}
                      onPress={() => {
                        setSettingsOpen(false);
                        setDomMsg('');
                        setDomEdit(null);
                        setDomsOpen(true);
                      }}
                    />
                  </View>

                  {/* Переключение в v2RayTun */}
                  <Text style={[s.secLabel, { color: theme.textMuted }]}>Переключение v2RayTun</Text>
                  <Pressable
                    style={s.gRow}
                    onPress={() => {
                      tap();
                      setTapSwitch(v => !v);
                    }}
                  >
                    <Text
                      style={[
                        s.checkMark,
                        { width: 24, color: tapSwitch ? theme.accent : theme.textHint },
                      ]}
                    >
                      {tapSwitch ? '☑' : '☐'}
                    </Text>
                    <View style={s.flex1}>
                      <Text style={[s.gName, { color: theme.textStrong }]}>
                        При нажатии сразу открывать v2RayTun
                      </Text>
                      <Text style={[s.subMeta, { color: theme.textMuted }]}>
                        Выкл = сначала тест в верхней карточке без перехода, в v2RayTun по кнопке
                      </Text>
                    </View>
                  </Pressable>

                  <View
                    style={[
                      s.helperBox,
                      {
                        backgroundColor: theme.deep,
                        borderColor: switchHelperOn
                          ? theme.goodBorder
                          : switchHelperKilled
                            ? theme.warnBorder
                            : theme.border,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        s.helperTitle,
                        {
                          color: switchHelperOn
                            ? theme.good
                            : switchHelperKilled
                              ? theme.warn
                              : theme.textStrong,
                        },
                      ]}
                    >
                      {switchHelperOn
                        ? 'Авто-поиск в списке v2RayTun: включен ✓'
                        : switchHelperKilled
                          ? 'Авто-поиск: остановлен системой'
                          : 'Авто-поиск в списке v2RayTun: выключен'}
                    </Text>
                    <Text style={[s.subMeta, { color: theme.textMuted }]}>
                      {switchHelperOn
                        ? 'Работает только в окне v2RayTun в течение 10 с после нажатия.'
                        : switchHelperKilled
                          ? 'Откройте «Спец. возможности» -> «VLESS Checker», выключите и снова включите верхний тумблер.'
                          : 'Без спецразрешения кнопка просто открывает v2RayTun и копирует ссылку. Для авто-поиска в списке включите службу.'}
                    </Text>
                    <View style={s.modalRowLeft}>
                      <ActionBtn
                        label={
                          switchHelperOn
                            ? 'Спец. возможности'
                            : switchHelperKilled
                              ? 'Перезапустить'
                              : 'Включить'
                        }
                        compact
                        variant={switchHelperOn ? 'idle' : 'primary'}
                        theme={theme}
                        onPress={() => {
                          tap();
                          if (switchHelperOn || switchHelperKilled) {
                            Tester.openAccessibilitySettings().catch(() => {});
                          } else {
                            promptAccessibilityGuide();
                          }
                        }}
                      />
                      <ActionBtn
                        label="Доступ (Android 13+)"
                        compact
                        theme={theme}
                        onPress={() => {
                          tap();
                          Tester.openAppDetailsSettings().catch(() => {});
                        }}
                      />
                    </View>
                  </View>

                  {/* 3 темы оформления */}
                  <Text style={[s.secLabel, { color: theme.textMuted }]}>Оформление</Text>
                  <View style={s.themeList}>
                    {THEME_OPTIONS.map(opt => {
                      const selected = opt.id === themeId;
                      return (
                        <Pressable
                          key={opt.id}
                          onPress={() => {
                            tap();
                            setThemeId(opt.id);
                          }}
                          style={[
                            s.themeOption,
                            {
                              backgroundColor: selected ? theme.accentFill : theme.deep,
                              borderColor: selected ? theme.accentBorder : theme.border,
                            },
                          ]}
                        >
                          <ThemeSwatches swatches={opt.swatches} borderColor={theme.border} />
                          <View style={s.flex1}>
                            <Text
                              style={[
                                s.themeOptTitle,
                                { color: selected ? theme.accentSoft : theme.textStrong },
                              ]}
                            >
                              {opt.title}
                            </Text>
                            <Text style={[s.themeOptHint, { color: theme.textMuted }]}>
                              {opt.hint}
                            </Text>
                          </View>
                          <Text
                            style={[
                              s.checkMark,
                              { color: selected ? theme.accent : theme.textHint },
                            ]}
                          >
                            {selected ? '✓' : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              </ScrollView>

              <View style={s.modalRow}>
                <ActionBtn
                  label="Готово"
                  variant="primary"
                  theme={theme}
                  onPress={() => setSettingsOpen(false)}
                />
              </View>
            </Pressable>
          </Pressable>
        </Modal>

        {/* Меню сервера */}
        <Modal
          visible={!!menuRow}
          transparent
          animationType="fade"
          onRequestClose={() => setMenuRaw(null)}
        >
          <Pressable
            style={[s.modalBack, { backgroundColor: theme.scrim }]}
            onPress={() => setMenuRaw(null)}
          >
            <Pressable
              style={[
                s.modalCard,
                { backgroundColor: theme.surface, borderColor: theme.border, paddingBottom: 22 + bottomInset },
              ]}
              onPress={() => {}}
            >
              <View style={[s.grabber, { backgroundColor: theme.border }]} />
              {menuRow && (
                <>
                  <Text style={[s.modalTitle, { color: theme.textStrong }]} numberOfLines={2}>
                    {menuRow.link.name}
                  </Text>
                  <Text style={[s.modalSub, { color: theme.textMuted }]} numberOfLines={1}>
                    {menuRow.link.proto.toUpperCase()} · {menuRow.link.host}:{menuRow.link.port} ·{' '}
                    {menuRow.link.params.type || 'tcp'} · {menuRow.link.params.security || 'none'}
                    {menuRow.loc ? ` · ${menuRow.loc}` : ''}
                  </Text>
                  <View style={s.modalRowLeft}>
                    <ActionBtn
                      label={v2rayInstalled ? 'В v2RayTun' : 'Выбрать'}
                      compact
                      variant="primary"
                      theme={theme}
                      onPress={() => {
                        const raw = menuRow.link.raw;
                        setMenuRaw(null);
                        selectAndSwitch(raw);
                      }}
                    />
                    {v2rayInstalled && (
                      <ActionBtn
                        label="Импорт в v2RayTun"
                        compact
                        theme={theme}
                        onPress={() => {
                          const raw = menuRow.link.raw;
                          setMenuRaw(null);
                          Tester.importInV2RayTun(raw).catch(() => {});
                        }}
                      />
                    )}
                    <ActionBtn
                      label="Копировать"
                      compact
                      theme={theme}
                      onPress={() => {
                        copyRaw(menuRow.link.raw);
                        setMenuRaw(null);
                      }}
                    />
                    <ActionBtn
                      label={favs.has(menuRow.link.raw) ? '★ В избранном' : '☆ В избранное'}
                      compact
                      variant={favs.has(menuRow.link.raw) ? 'toggle' : 'idle'}
                      theme={theme}
                      onPress={() => toggleFav(menuRow.link.raw)}
                    />
                    {menuRow.ok && (
                      <>
                        <ActionBtn
                          label="Скорость"
                          compact
                          theme={theme}
                          onPress={() => {
                            const raw = menuRow.link.raw;
                            setMenuRaw(null);
                            runSpeed([raw]);
                          }}
                        />
                        <ActionBtn
                          label="Домены"
                          compact
                          theme={theme}
                          disabled={running}
                          onPress={() => {
                            const raw = menuRow.link.raw;
                            setMenuRaw(null);
                            runDomainsOnAlive([raw]);
                          }}
                        />
                      </>
                    )}
                  </View>

                  <Text style={[s.secLabel, { color: theme.textMuted }]}>Группы</Text>
                  <ScrollView style={{ maxHeight: 200 }} keyboardShouldPersistTaps="handled">
                    {groups.length === 0 && (
                      <Text style={[s.emptyText, { color: theme.textMuted }]}>Групп пока нет</Text>
                    )}
                    {groups.map(g => {
                      const inG = g.members.includes(menuRow.link.raw);
                      return (
                        <Pressable
                          key={g.id}
                          style={s.gRow}
                          onPress={() => toggleMember(g.id, menuRow.link.raw)}
                        >
                          <View style={[s.gDot, { backgroundColor: g.color }]} />
                          <Text style={[s.gName, { color: theme.textStrong }]} numberOfLines={1}>
                            {g.name}
                          </Text>
                          <Text style={[s.checkMark, { color: inG ? theme.good : theme.textHint }]}>
                            {inG ? '✓' : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                  <View style={s.modalRow}>
                    <ActionBtn
                      label="+ Новая группа"
                      theme={theme}
                      onPress={() => openEditor(undefined, menuRow.link.raw)}
                    />
                    <ActionBtn label="Закрыть" theme={theme} onPress={() => setMenuRaw(null)} />
                  </View>
                </>
              )}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Создание / правка группы */}
        <Modal
          visible={!!editor}
          transparent
          animationType="fade"
          onRequestClose={() => setEditor(null)}
        >
          <Pressable
            style={[s.modalBack, { backgroundColor: theme.scrim }]}
            onPress={() => setEditor(null)}
          >
            <Pressable
              style={[
                s.modalCard,
                { backgroundColor: theme.surface, borderColor: theme.border, paddingBottom: 22 + bottomInset },
              ]}
              onPress={() => {}}
            >
              <View style={[s.grabber, { backgroundColor: theme.border }]} />
              {editor && (
                <>
                  <Text style={[s.modalTitle, { color: theme.textStrong }]}>
                    {editor.id ? 'Правка группы' : 'Новая группа'}
                  </Text>
                  <TextInput
                    style={[
                      s.modalInput,
                      { backgroundColor: theme.deep, color: theme.textStrong, borderColor: theme.border },
                    ]}
                    value={editor.name}
                    autoFocus
                    maxLength={40}
                    onChangeText={t => setEditor(e => (e ? { ...e, name: t } : e))}
                    placeholder="Название группы"
                    placeholderTextColor={theme.textHint}
                    onSubmitEditing={saveEditor}
                  />
                  <View style={s.colors}>
                    {GROUP_COLORS.map(c => (
                      <Pressable
                        key={c}
                        onPress={() => setEditor(e => (e ? { ...e, color: c } : e))}
                        style={[
                          s.colorDot,
                          { backgroundColor: c },
                          editor.color === c && { borderColor: theme.textStrong, borderWidth: 2.5 },
                        ]}
                      />
                    ))}
                  </View>
                  {!editor.id && good.length > 0 && (
                    <Pressable
                      style={s.gRow}
                      onPress={() => setEditor(e => (e ? { ...e, addAlive: !e.addAlive } : e))}
                    >
                      <Text
                        style={[
                          s.checkMark,
                          { width: 24, color: editor.addAlive ? theme.accent : theme.textHint },
                        ]}
                      >
                        {editor.addAlive ? '☑' : '☐'}
                      </Text>
                      <Text style={[s.gName, { color: theme.textStrong }]}>
                        Добавить все живые ({good.length})
                      </Text>
                    </Pressable>
                  )}
                  <View style={s.modalRow}>
                    <ActionBtn label="Отмена" theme={theme} onPress={() => setEditor(null)} />
                    {editor.id && (
                      <ActionBtn
                        label="Удалить"
                        variant="danger"
                        theme={theme}
                        onPress={() => deleteGroup(editor.id as string)}
                      />
                    )}
                    <ActionBtn
                      label="Сохранить"
                      variant="primary"
                      theme={theme}
                      onPress={saveEditor}
                    />
                  </View>
                </>
              )}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Подписки */}
        <Modal
          visible={subsOpen}
          transparent
          animationType="fade"
          onRequestClose={() => {
            if (subEdit) setSubEdit(null);
            else setSubsOpen(false);
          }}
        >
          <Pressable
            style={[s.modalBack, { backgroundColor: theme.scrim }]}
            onPress={() => {
              if (!subEdit) setSubsOpen(false);
            }}
          >
            <Pressable
              style={[
                s.modalCard,
                { backgroundColor: theme.surface, borderColor: theme.border, paddingBottom: 22 + bottomInset },
              ]}
              onPress={() => {}}
            >
              <View style={[s.grabber, { backgroundColor: theme.border }]} />
              {subEdit ? (
                <>
                  <Text style={[s.modalTitle, { color: theme.textStrong }]}>
                    {subEdit.id ? 'Правка подписки' : 'Новая подписка'}
                  </Text>
                  <TextInput
                    style={[
                      s.modalInput,
                      { backgroundColor: theme.deep, color: theme.textStrong, borderColor: theme.border },
                    ]}
                    value={subEdit.name}
                    maxLength={40}
                    onChangeText={t => setSubEdit(e => (e ? { ...e, name: t } : e))}
                    placeholder="Название (необязательно)"
                    placeholderTextColor={theme.textHint}
                  />
                  <TextInput
                    style={[
                      s.modalInput,
                      { backgroundColor: theme.deep, color: theme.textStrong, borderColor: theme.border },
                    ]}
                    value={subEdit.url}
                    autoFocus={!subEdit.id}
                    maxLength={2048}
                    onChangeText={t => setSubEdit(e => (e ? { ...e, url: t } : e))}
                    placeholder="https://адрес-подписки"
                    placeholderTextColor={theme.textHint}
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    keyboardType="url"
                  />
                  {subMsg !== '' && (
                    <Text style={[s.modalSub, { color: theme.bad }]}>{subMsg}</Text>
                  )}
                  <View style={s.modalRow}>
                    <ActionBtn
                      label="Отмена"
                      theme={theme}
                      onPress={() => {
                        setSubEdit(null);
                        setSubMsg('');
                      }}
                    />
                    {subEdit.id && (
                      <ActionBtn
                        label="Удалить"
                        variant="danger"
                        theme={theme}
                        onPress={() => deleteSub(subEdit.id as string)}
                      />
                    )}
                    <ActionBtn
                      label="Сохранить"
                      variant="primary"
                      theme={theme}
                      onPress={saveSubEdit}
                    />
                  </View>
                </>
              ) : (
                <>
                  <Text style={[s.modalTitle, { color: theme.textStrong }]}>Подписки</Text>
                  {subMsg !== '' && (
                    <Text style={[s.modalSub, { color: theme.accentSoft2 }]}>{subMsg}</Text>
                  )}
                  <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
                    {subs.length === 0 && (
                      <Text style={[s.emptyText, { color: theme.textMuted }]}>
                        Подписок пока нет. Добавьте URL, и серверы загрузятся автоматически.
                      </Text>
                    )}
                    {subs.map(sb => (
                      <View
                        key={sb.id}
                        style={[s.subCard, { backgroundColor: theme.deep, borderColor: theme.border }]}
                      >
                        <Pressable
                          style={s.subTop}
                          onPress={() => patchSub(sb.id, { enabled: !sb.enabled })}
                        >
                          <Text
                            style={[
                              s.checkMark,
                              { width: 26, color: sb.enabled ? theme.accent : theme.textHint },
                            ]}
                          >
                            {sb.enabled ? '☑' : '☐'}
                          </Text>
                          <View style={s.flex1}>
                            <Text style={[s.subName, { color: theme.textStrong }]} numberOfLines={1}>
                              {sb.name}
                            </Text>
                            <Text style={[s.subMeta, { color: theme.textMuted }]} numberOfLines={2}>
                              {sb.count ? `${sb.count} серверов` : 'не загружена'}
                              {sb.updatedAt ? `, ${fmtWhen(sb.updatedAt)}` : ''}
                              {sb.enabled ? '' : ' (выкл)'}
                            </Text>
                          </View>
                        </Pressable>
                        <View style={s.modalRowLeft}>
                          <ActionBtn
                            label={refreshing === sb.id ? 'Обновляю…' : 'Обновить'}
                            compact
                            theme={theme}
                            disabled={!!refreshing}
                            onPress={() => refreshSub(sb.id)}
                          />
                          <ActionBtn
                            label="Показать"
                            compact
                            theme={theme}
                            onPress={() => {
                              setFilter('s:' + sb.id);
                              setSubsOpen(false);
                            }}
                          />
                          <ActionBtn
                            label="Править"
                            compact
                            theme={theme}
                            onPress={() => {
                              setSubMsg('');
                              setSubEdit({ id: sb.id, name: sb.name, url: sb.url });
                            }}
                          />
                        </View>
                      </View>
                    ))}
                  </ScrollView>
                  <View style={s.modalRow}>
                    <ActionBtn
                      label="+ Добавить"
                      variant="primary"
                      theme={theme}
                      onPress={() => {
                        setSubMsg('');
                        setSubEdit({ id: null, name: '', url: '' });
                      }}
                    />
                    <ActionBtn label="Закрыть" theme={theme} onPress={() => setSubsOpen(false)} />
                  </View>
                </>
              )}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Редактор доменов */}
        <Modal
          visible={domsOpen}
          transparent
          animationType="fade"
          onRequestClose={() => {
            if (domEdit) setDomEdit(null);
            else setDomsOpen(false);
          }}
        >
          <Pressable
            style={[s.modalBack, { backgroundColor: theme.scrim }]}
            onPress={() => {
              if (!domEdit) setDomsOpen(false);
            }}
          >
            <Pressable
              style={[
                s.modalCard,
                { backgroundColor: theme.surface, borderColor: theme.border, paddingBottom: 22 + bottomInset },
              ]}
              onPress={() => {}}
            >
              <View style={[s.grabber, { backgroundColor: theme.border }]} />
              {domEdit ? (
                <>
                  <Text style={[s.modalTitle, { color: theme.textStrong }]}>Новый домен</Text>
                  <TextInput
                    style={[
                      s.modalInput,
                      { backgroundColor: theme.deep, color: theme.textStrong, borderColor: theme.border },
                    ]}
                    value={domEdit.label}
                    maxLength={24}
                    onChangeText={t => setDomEdit(e => (e ? { ...e, label: t } : e))}
                    placeholder="Название (необязательно)"
                    placeholderTextColor={theme.textHint}
                  />
                  <TextInput
                    style={[
                      s.modalInput,
                      { backgroundColor: theme.deep, color: theme.textStrong, borderColor: theme.border },
                    ]}
                    value={domEdit.url}
                    autoFocus
                    maxLength={2048}
                    onChangeText={t => setDomEdit(e => (e ? { ...e, url: t } : e))}
                    placeholder="https://example.com/favicon.ico"
                    placeholderTextColor={theme.textHint}
                    autoCapitalize="none"
                    autoCorrect={false}
                    spellCheck={false}
                    keyboardType="url"
                  />
                  {domMsg !== '' && (
                    <Text style={[s.modalSub, { color: theme.bad }]}>{domMsg}</Text>
                  )}
                  <View style={s.modalRow}>
                    <ActionBtn
                      label="Отмена"
                      theme={theme}
                      onPress={() => {
                        setDomEdit(null);
                        setDomMsg('');
                      }}
                    />
                    <ActionBtn
                      label="Добавить"
                      variant="primary"
                      theme={theme}
                      onPress={saveDomEdit}
                    />
                  </View>
                </>
              ) : (
                <>
                  <Text style={[s.modalTitle, { color: theme.textStrong }]}>Список доменов</Text>
                  <ScrollView style={{ maxHeight: 320 }} keyboardShouldPersistTaps="handled">
                    {domains.map(d => (
                      <View key={d.key} style={s.gRow}>
                        <Pressable
                          style={s.domToggle}
                          disabled={running}
                          onPress={() =>
                            saveDomains(
                              domainsRef.current.map(x =>
                                x.key === d.key ? { ...x, on: !x.on } : x,
                              ),
                            )
                          }
                        >
                          <Text
                            style={[
                              s.checkMark,
                              { width: 26, color: d.on ? theme.accent : theme.textHint },
                            ]}
                          >
                            {d.on ? '☑' : '☐'}
                          </Text>
                          <View style={s.flex1}>
                            <Text style={[s.gName, { color: theme.textStrong }]} numberOfLines={1}>
                              {d.label}
                            </Text>
                            <Text style={[s.subMeta, { color: theme.textMuted }]} numberOfLines={1}>
                              {d.url}
                            </Text>
                          </View>
                        </Pressable>
                        {d.custom && (
                          <ActionBtn
                            label="✕"
                            compact
                            variant="danger"
                            theme={theme}
                            disabled={running}
                            onPress={() => {
                              saveDomains(domainsRef.current.filter(x => x.key !== d.key));
                              setFilter(f => (f === 'd:' + d.key ? 'all' : f));
                            }}
                          />
                        )}
                      </View>
                    ))}
                  </ScrollView>
                  <View style={s.modalRow}>
                    <ActionBtn
                      label="+ Свой"
                      variant="primary"
                      theme={theme}
                      disabled={running || domains.length >= MAX_DOMAINS}
                      onPress={() => {
                        setDomMsg('');
                        setDomEdit({ label: '', url: 'https://' });
                      }}
                    />
                    <ActionBtn
                      label="Сбросить"
                      theme={theme}
                      disabled={running}
                      onPress={() => saveDomains(DEFAULT_DOMAINS)}
                    />
                    <ActionBtn label="Закрыть" theme={theme} onPress={() => setDomsOpen(false)} />
                  </View>
                </>
              )}
            </Pressable>
          </Pressable>
        </Modal>

        {/* Тост */}
        <Animated.View
          pointerEvents="none"
          style={[
            s.toast,
            {
              backgroundColor: theme.toastBg,
              bottom: 24 + bottomInset,
              opacity: toastAnim,
              transform: [
                {
                  translateY: toastAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [14, 0],
                  }),
                },
              ],
            },
          ]}
        >
          <Text style={[s.toastText, { color: theme.toastText }]}>{toast}</Text>
        </Animated.View>
      </KeyboardAvoidingView>
    </AppErrorBoundary>
  );
}

export default MainApp;

const keyOf = (r: Row) => r.link.raw;

const s = StyleSheet.create({
  root: { flex: 1 },
  flex1: { flex: 1, minWidth: 0 },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 6 },

  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 9,
    minHeight: 54,
    borderBottomWidth: 1,
    gap: 8,
  },
  brandBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
    minWidth: 0,
  },
  brandIconWrap: {
    width: 34,
    height: 34,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  brandIcon: {
    width: 26,
    height: 26,
    borderRadius: 6,
  },
  titleCol: {
    flex: 1,
    minWidth: 0,
  },
  appTitle: {
    fontSize: 18.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  appTitleSerif: {
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif', default: 'serif' }),
    fontWeight: '600',
    letterSpacing: 0.3,
  },
  goldLine: {
    height: 1.5,
    width: '80%',
    marginTop: 2,
  },

  fixedSelectedWrap: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  content: {
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 80,
  },
  headerBody: {
    gap: 8,
    marginBottom: 8,
  },

  sourceCard: {
    borderRadius: RADIUS.card,
    borderWidth: 1,
    padding: 8,
    gap: 8,
  },
  sourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingLeft: 4,
  },
  sourceSummary: {
    flex: 1,
    fontSize: 13.5,
    fontWeight: '600',
  },
  inputExpand: {
    gap: 8,
  },
  input: {
    fontSize: 13.5,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingTop: 9,
    paddingBottom: 9,
    height: 92,
    textAlignVertical: 'top',
  },
  inputFoot: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 2,
  },
  inputHint: {
    fontSize: 12,
  },

  ctaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryCta: {
    flex: 1,
    height: 46,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  primaryIcon: {
    fontSize: 15,
  },
  primaryText: {
    fontSize: 15.5,
    fontWeight: '700',
  },
  cycleToggle: {
    height: 46,
    paddingHorizontal: 14,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cycleToggleT: {
    fontSize: 13.5,
    fontWeight: '700',
  },

  statusStrip: {
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  dotWrap: {
    width: 12,
    height: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  dotHalo: {
    position: 'absolute',
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  statusText: {
    fontSize: 12.5,
    flex: 1,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  track: {
    height: 3,
    borderRadius: 2,
    marginTop: 7,
    overflow: 'hidden',
  },
  fill: {
    height: 3,
    width: '100%',
    borderRadius: 2,
  },

  statusInline: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingHorizontal: 4,
  },
  statusInlineText: {
    fontSize: 12,
    flex: 1,
    fontVariant: ['tabular-nums'],
  },
  vpnBanner: {
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 8,
  },
  vpnBannerText: {
    fontSize: 12.5,
    lineHeight: 17,
  },
  helperBox: {
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 6,
  },
  helperTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  filterCopyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filterIn: {
    gap: 6,
    paddingRight: 4,
  },
  scopeBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  scopeTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    flex: 1,
  },

  empty: {
    alignItems: 'center',
    paddingVertical: 32,
    paddingHorizontal: 18,
  },
  emptyHead: {
    fontSize: 15.5,
    fontWeight: '700',
    marginBottom: 6,
  },
  emptyText: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },

  modalBack: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  modalCard: {
    borderTopLeftRadius: RADIUS.modal,
    borderTopRightRadius: RADIUS.modal,
    borderWidth: 1,
    borderBottomWidth: 0,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: 26,
    gap: 11,
    maxHeight: '88%',
  },
  grabber: {
    alignSelf: 'center',
    width: 40,
    height: 4,
    borderRadius: 2,
    marginBottom: 2,
  },
  modalTitle: {
    fontSize: 17.5,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  modalSub: {
    fontSize: 13,
    lineHeight: 18,
  },
  secLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    marginTop: 6,
  },
  settingsBody: {
    gap: 8,
    paddingBottom: 6,
  },
  modalRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    justifyContent: 'flex-end',
  },
  modalRowLeft: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  modalInput: {
    fontSize: 14.5,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },

  themeList: {
    gap: 7,
  },
  themeOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 11,
    borderRadius: RADIUS.card,
    borderWidth: 1,
  },
  themeOptTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  themeOptHint: {
    fontSize: 12,
    marginTop: 1,
  },

  colors: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  colorDot: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    borderColor: 'transparent',
  },
  gRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 8,
  },
  gDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  gName: {
    fontSize: 14,
    flex: 1,
  },
  checkMark: {
    fontSize: 17,
    fontWeight: '800',
    width: 22,
    textAlign: 'center',
  },
  domToggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },

  subCard: {
    borderRadius: RADIUS.card,
    borderWidth: 1,
    padding: 10,
    marginBottom: 9,
    gap: 8,
  },
  subTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  subName: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  subMeta: {
    fontSize: 12,
    marginTop: 2,
  },

  toast: {
    position: 'absolute',
    bottom: 34,
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: RADIUS.card,
  },
  toastText: {
    fontSize: 13.5,
    fontWeight: '700',
  },
});
