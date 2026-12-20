import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { RADIUS, ThemeTokens } from '../theme';
import { Vless } from '../vless';

export type Row = {
  link: Vless;
  ok: boolean;
  lat: number | null;
  avg: number | null;
  mbps: number | null;
  sum: number;
  runs: number;
  score: number;
  tested: boolean;
  at: number;
  spAt: number;
  src?: string;
  loc?: string; // реальная страна выхода ISO-2 (например DE, NL, FI) из cdn-cgi/trace
  dom?: Record<string, boolean>;
  unchecked?: boolean;
};

const SPEED_BAR_MAX = 50;

export function countryFlag(code?: string): string {
  if (!code || !/^[A-Z]{2}$/.test(code)) return '';
  const a = 0x1f1e6 + (code.charCodeAt(0) - 65);
  const b = 0x1f1e6 + (code.charCodeAt(1) - 65);
  return `${String.fromCodePoint(a, b)} ${code}`;
}

function statusColors(r: Row, t: ThemeTokens): { fg: string; bg: string; border: string } {
  if (r.unchecked) return { fg: t.textMuted, bg: t.raised, border: t.border };
  if (!r.ok) return { fg: t.bad, bg: t.badBg, border: t.badBorder };
  if (r.tested) {
    if (r.score >= 70) return { fg: t.good, bg: t.goodBg, border: t.goodBorder };
    if (r.score >= 40) return { fg: t.warn, bg: t.warnBg, border: t.warnBorder };
    return { fg: t.bad, bg: t.badBg, border: t.badBorder };
  }
  const l = r.avg ?? r.lat ?? 9999;
  if (l <= 450) return { fg: t.good, bg: t.goodBg, border: t.goodBorder };
  if (l <= 950) return { fg: t.warn, bg: t.warnBg, border: t.warnBorder };
  return { fg: t.bad, bg: t.badBg, border: t.badBorder };
}

type Props = {
  item: Row;
  index: number;
  fav: boolean;
  selected?: boolean;
  dots: string;
  doms: string;
  fmtWhen: (ts: number) => string;
  theme: ThemeTokens;
  onCopy: (raw: string) => void;
  onFav: (raw: string) => void;
  onMenu: (raw: string) => void;
};

export const ResultItem = memo(
  ({ item, index, fav, selected, dots, doms, fmtWhen, theme, onCopy, onFav, onMenu }: Props) => {
    const sc = statusColors(item, theme);
    const hasSpeed = item.ok && item.tested && item.mbps != null;
    const speedRatio = item.mbps == null ? 0 : Math.min(item.mbps / SPEED_BAR_MAX, 1);
    const raw = item.link.raw;
    const okr = item.runs ? item.sum / item.runs : 0;
    const lat = item.avg ?? item.lat;
    const flag = countryFlag(item.loc);
    const protoBadge = item.link.proto !== 'vless' ? item.link.proto.toUpperCase() : '';

    return (
      <Pressable
        onPress={() => onCopy(raw)}
        onLongPress={() => onMenu(raw)}
        android_ripple={{ color: theme.raised }}
        style={({ pressed }) => [
          styles.card,
          {
            backgroundColor: theme.surface,
            borderColor: selected ? theme.accentBorder : theme.border,
          },
          !item.ok && !item.unchecked && styles.dead,
          pressed && { backgroundColor: theme.raised },
        ]}
      >
        <View style={[styles.stripe, { backgroundColor: selected && item.ok ? theme.accent : sc.fg }]} />
        <View style={[styles.badge, { borderColor: sc.border, backgroundColor: sc.bg }]}>
          <Text style={[styles.badgeText, { color: sc.fg }]}>
            {item.unchecked ? '-' : item.ok ? item.score : '✕'}
          </Text>
        </View>

        <View style={styles.body}>
          <View style={styles.nameRow}>
            <Text style={[styles.name, { color: theme.textStrong }]} numberOfLines={1}>
              {index + 1}. {item.link.name}
            </Text>
            {selected && (
              <View
                style={[
                  styles.selBadge,
                  { backgroundColor: theme.accentFill, borderColor: theme.accentBorder },
                ]}
              >
                <Text style={[styles.selBadgeText, { color: theme.accentSoft }]}>Выбран</Text>
              </View>
            )}
            {dots !== '' &&
              dots
                .split(',')
                .map((c, i) => <View key={i} style={[styles.groupDot, { backgroundColor: c }]} />)}
          </View>

          {item.ok ? (
            <>
              <View style={styles.metaRow}>
                {flag !== '' && (
                  <>
                    <Text style={[styles.meta, { color: theme.textStrong, fontWeight: '600' }]}>
                      {flag}
                    </Text>
                    <Text style={[styles.sep, { color: theme.textHint }]}>•</Text>
                  </>
                )}
                {protoBadge !== '' && (
                  <>
                    <Text style={[styles.meta, { color: theme.accentSoft2, fontWeight: '700' }]}>
                      {protoBadge}
                    </Text>
                    <Text style={[styles.sep, { color: theme.textHint }]}>•</Text>
                  </>
                )}
                <Text style={[styles.meta, { color: theme.textBody }]}>
                  {item.runs > 1 ? 'ср. ' : ''}
                  {lat} мс
                </Text>
                {item.runs > 1 && (
                  <>
                    <Text style={[styles.sep, { color: theme.textHint }]}>•</Text>
                    <Text style={[styles.meta, { color: theme.textMuted }]}>
                      {Math.round(okr * 100)}% ({item.runs})
                    </Text>
                  </>
                )}
                {hasSpeed && (
                  <>
                    <Text style={[styles.sep, { color: theme.textHint }]}>•</Text>
                    <Text style={[styles.meta, { color: theme.accentSoft2 }]}>
                      ~{(item.mbps as number).toFixed(1)} Мбит/с
                    </Text>
                  </>
                )}
              </View>

              {hasSpeed && (
                <View style={[styles.speedTrack, { backgroundColor: theme.deep }]}>
                  <View
                    style={[
                      styles.speedFill,
                      {
                        backgroundColor: sc.fg,
                        width: `${Math.max(speedRatio * 100, item.mbps ? 3 : 0)}%`,
                      },
                    ]}
                  />
                </View>
              )}

              {doms !== '' && (
                <View style={styles.domRow}>
                  {doms.split('|').map((p, k) => {
                    const i = p.lastIndexOf(':');
                    const okD = p.slice(i + 1) === '1';
                    return (
                      <View
                        key={k}
                        style={[
                          styles.domTag,
                          {
                            borderColor: okD ? theme.goodBorder : theme.badBorder,
                            backgroundColor: okD ? theme.goodBg : theme.badBg,
                          },
                        ]}
                      >
                        <Text
                          style={[styles.domTagText, { color: okD ? theme.good : theme.bad }]}
                          numberOfLines={1}
                        >
                          {okD ? '✓' : '✕'} {p.slice(0, i)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              )}
            </>
          ) : (
            <Text style={[styles.meta, { color: theme.textMuted }]}>
              {protoBadge !== '' ? `${protoBadge} • ` : ''}
              {item.unchecked ? 'не проверен' : 'недоступен'}
              {!item.unchecked && item.runs > 1 ? `  •  ${Math.round(okr * 100)}% (${item.runs})` : ''}
            </Text>
          )}

          {!item.unchecked && item.at > 0 && (
            <Text style={[styles.stamp, { color: theme.textHint }]}>
              проверен {fmtWhen(item.at)}
              {hasSpeed && item.spAt > 0 ? ` · скорость ${fmtWhen(item.spAt)}` : ''}
            </Text>
          )}
        </View>

        <Pressable
          onPress={() => onFav(raw)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={fav ? 'Убрать из избранного' : 'В избранное'}
          style={styles.iconBtn}
        >
          <Text style={[styles.starText, { color: fav ? theme.warn : theme.textHint }]}>
            {fav ? '★' : '☆'}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => onMenu(raw)}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel="Меню сервера"
          style={styles.iconBtn}
        >
          <Text style={[styles.menuText, { color: theme.textMuted }]}>⋮</Text>
        </Pressable>
      </Pressable>
    );
  },
);

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 11,
    paddingLeft: 13,
    paddingRight: 6,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    marginBottom: 8,
    overflow: 'hidden',
  },
  dead: {
    opacity: 0.62,
  },
  stripe: {
    position: 'absolute',
    left: 0,
    top: 10,
    bottom: 10,
    width: 3,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
  },
  badge: {
    width: 44,
    height: 44,
    borderRadius: 12,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 16,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  body: {
    flex: 1,
    minWidth: 0,
  },
  nameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  name: {
    fontSize: 14.5,
    fontWeight: '600',
    flexShrink: 1,
  },
  groupDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  selBadge: {
    borderWidth: 1,
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 0.5,
  },
  selBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  meta: {
    fontSize: 12.5,
    fontVariant: ['tabular-nums'],
  },
  sep: {
    fontSize: 10,
  },
  speedTrack: {
    height: 4,
    borderRadius: 2,
    marginTop: 6,
    overflow: 'hidden',
  },
  speedFill: {
    height: 4,
    borderRadius: 2,
  },
  domRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 6,
  },
  domTag: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
  },
  domTagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  stamp: {
    fontSize: 11,
    marginTop: 3,
  },
  iconBtn: {
    width: 34,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  starText: {
    fontSize: 20,
  },
  menuText: {
    fontSize: 20,
    fontWeight: '700',
  },
});
