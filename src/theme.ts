export type ThemeId = 'journey' | 'light' | 'classic';

export type ThemeTokens = {
  id: ThemeId;
  isDark: boolean;
  statusBar: 'light' | 'dark';
  bg: string;
  deep: string;
  surface: string;
  panel: string;
  raised: string;
  border: string;
  borderSubtle: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentSoft2: string;
  accentFill: string;
  accentBorder: string;
  text: string;
  textStrong: string;
  textBody: string;
  textMuted: string;
  textHint: string;
  onAccent: string;
  gold: string;
  heroGrad: readonly [string, string, string];
  glowA: string;
  glowB: string;
  good: string;
  goodBg: string;
  goodBorder: string;
  warn: string;
  warnBg: string;
  warnBorder: string;
  bad: string;
  badBg: string;
  badBorder: string;
  danger: string;
  info: string;
  scrim: string;
  segActive: string;
  toastBg: string;
  toastText: string;
};

export const THEMES: Record<ThemeId, ThemeTokens> = {
  journey: {
    id: 'journey',
    isDark: true,
    statusBar: 'light',
    bg: '#0A111F',
    deep: '#080E1A',
    surface: '#111B2E',
    panel: '#162238',
    raised: '#1B2942',
    border: '#2C3E5E',
    borderSubtle: 'rgba(148, 163, 184, 0.16)',
    accent: '#21897C',
    accentHover: '#1B7267',
    accentSoft: '#A8E6D9',
    accentSoft2: '#8CDCCB',
    accentFill: 'rgba(33, 137, 124, 0.16)',
    accentBorder: 'rgba(33, 137, 124, 0.55)',
    text: '#EEF3F8',
    textStrong: '#F1F5F9',
    textBody: '#CBD5E1',
    textMuted: '#94A3B8',
    textHint: '#697992',
    onAccent: '#FFFFFF',
    gold: '#E2BE70',
    heroGrad: ['#0D1629', '#0A111F', '#09101D'] as const,
    glowA: 'rgba(33, 137, 124, 0.20)',
    glowB: 'rgba(74, 110, 190, 0.22)',
    good: '#34D399',
    goodBg: 'rgba(52, 211, 153, 0.14)',
    goodBorder: 'rgba(52, 211, 153, 0.42)',
    warn: '#FBBF24',
    warnBg: 'rgba(251, 191, 36, 0.14)',
    warnBorder: 'rgba(251, 191, 36, 0.42)',
    bad: '#F87171',
    badBg: 'rgba(248, 113, 113, 0.14)',
    badBorder: 'rgba(248, 113, 113, 0.40)',
    danger: '#EF4444',
    info: '#A8E6D9',
    scrim: 'rgba(5, 9, 18, 0.76)',
    segActive: '#2C3E5E',
    toastBg: '#EEF3F8',
    toastText: '#0A111F',
  },
  light: {
    id: 'light',
    isDark: false,
    statusBar: 'dark',
    bg: '#F4F4F6',
    deep: '#ECECEF',
    surface: '#FFFFFF',
    panel: '#FFFFFF',
    raised: '#EEEEF1',
    border: '#D4D4DA',
    borderSubtle: 'rgba(24, 24, 27, 0.10)',
    accent: '#D84A26',
    accentHover: '#BF3E1E',
    accentSoft: '#A03014',
    accentSoft2: '#B03818',
    accentFill: 'rgba(216, 74, 38, 0.13)',
    accentBorder: 'rgba(216, 74, 38, 0.48)',
    text: '#18181B',
    textStrong: '#18181B',
    textBody: '#3F3F46',
    textMuted: '#52525B',
    textHint: '#71717A',
    onAccent: '#FFFFFF',
    gold: '#92540C',
    heroGrad: ['#F4F4F6', '#F4F4F6', '#F4F4F6'] as const,
    glowA: 'transparent',
    glowB: 'transparent',
    // Darkened semantic status text for WCAG contrast on white surfaces (Neuro-Slider Pitfall #2)
    good: '#047857',
    goodBg: 'rgba(4, 120, 87, 0.10)',
    goodBorder: 'rgba(4, 120, 87, 0.36)',
    warn: '#92540C',
    warnBg: 'rgba(146, 84, 12, 0.10)',
    warnBorder: 'rgba(146, 84, 12, 0.36)',
    bad: '#B91C1C',
    badBg: 'rgba(185, 28, 28, 0.10)',
    badBorder: 'rgba(185, 28, 28, 0.34)',
    danger: '#DC2626',
    info: '#1D4ED8',
    scrim: 'rgba(12, 12, 18, 0.62)',
    segActive: '#FFFFFF',
    toastBg: '#18181B',
    toastText: '#FFFFFF',
  },
  classic: {
    id: 'classic',
    isDark: true,
    statusBar: 'light',
    bg: '#0C0C0F',
    deep: '#111116',
    surface: '#16161B',
    panel: '#1C1C23',
    raised: '#22222B',
    border: '#2E2E3D',
    borderSubtle: 'rgba(244, 244, 245, 0.12)',
    accent: '#D84A26',
    accentHover: '#BF3E1E',
    accentSoft: '#FFB39F',
    accentSoft2: '#FF9B80',
    accentFill: 'rgba(216, 74, 38, 0.16)',
    accentBorder: 'rgba(216, 74, 38, 0.55)',
    text: '#F5F5F6',
    textStrong: '#F4F4F5',
    textBody: '#D4D4D8',
    textMuted: '#A1A1AA',
    textHint: '#71717A',
    onAccent: '#FFFFFF',
    gold: '#E2BE70',
    heroGrad: ['#0C0C0F', '#0C0C0F', '#0C0C0F'] as const,
    glowA: 'transparent',
    glowB: 'transparent',
    good: '#34D399',
    goodBg: 'rgba(52, 211, 153, 0.14)',
    goodBorder: 'rgba(52, 211, 153, 0.42)',
    warn: '#FBBF24',
    warnBg: 'rgba(251, 191, 36, 0.14)',
    warnBorder: 'rgba(251, 191, 36, 0.42)',
    bad: '#F87171',
    badBg: 'rgba(248, 113, 113, 0.14)',
    badBorder: 'rgba(248, 113, 113, 0.40)',
    danger: '#EF4444',
    info: '#FF9B80',
    scrim: 'rgba(0, 0, 0, 0.76)',
    segActive: '#2E2E3D',
    toastBg: '#F5F5F6',
    toastText: '#0C0C0F',
  },
};

export const DEFAULT_THEME: ThemeId = 'journey';

export const THEME_OPTIONS: {
  id: ThemeId;
  title: string;
  hint: string;
  swatches: readonly [string, string, string, string];
}[] = [
  {
    id: 'journey',
    title: 'Странствие',
    hint: 'темно-синяя, с цветами',
    swatches: ['#0a111f', '#1b2942', '#21897c', '#e2be70'],
  },
  {
    id: 'light',
    title: 'Светлая',
    hint: 'простая светлая',
    swatches: ['#f4f4f6', '#d4d4da', '#d84a26', '#18181b'],
  },
  {
    id: 'classic',
    title: 'Классическая',
    hint: 'темная с оранжевым',
    swatches: ['#0c0c0f', '#22222b', '#d84a26', '#f5f5f6'],
  },
];

export const GROUP_COLORS = [
  '#21897C',
  '#D84A26',
  '#3B82F6',
  '#D97706',
  '#8B5CF6',
  '#059669',
  '#E11D48',
  '#0891B2',
];

export const RADIUS = {
  modal: 20,
  card: 14,
  btn: 10,
  inner: 8,
  chip: 8,
} as const;

export function isThemeId(v: unknown): v is ThemeId {
  return v === 'journey' || v === 'light' || v === 'classic';
}
