import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { RADIUS, ThemeTokens } from '../theme';
import { countryFlag, Row } from './ResultItem';

export type SelectedDomItem = {
  key: string;
  label: string;
  ok?: boolean;
};

type Props = {
  row: Row;
  checking: boolean;
  checkingStage?: 'ping' | 'domains';
  domItems: SelectedDomItem[];
  v2rayInstalled: boolean;
  fmtWhen: (ts: number) => string;
  theme: ThemeTokens;
  onCheck: () => void;
  onSwitch: () => void;
  onCopy: () => void;
  onClear: () => void;
};

export const SelectedCard = memo(
  ({
    row,
    checking,
    checkingStage,
    domItems,
    v2rayInstalled,
    fmtWhen,
    theme,
    onCheck,
    onSwitch,
    onCopy,
    onClear,
  }: Props) => {
    const flag = countryFlag(row.loc);
    const protoBadge = row.link.proto !== 'vless' ? row.link.proto.toUpperCase() : '';
    const lat = row.avg ?? row.lat;
    const hasSpeed = row.ok && row.tested && row.mbps != null;
    const readyToSwitch = v2rayInstalled && !checking && row.ok;

    const statusColor = checking
      ? theme.accent
      : row.unchecked
        ? theme.textMuted
        : row.ok
          ? theme.good
          : theme.bad;

    const borderColor = checking
      ? theme.accentBorder
      : row.unchecked
        ? theme.border
        : row.ok
          ? theme.accentBorder
          : theme.badBorder;

    const statusText = checking
      ? checkingStage === 'domains'
        ? 'Проверка сервисов…'
        : 'Проверка…'
      : row.unchecked
        ? 'Выбран · не проверен'
        : row.ok
          ? 'Выбран · работает'
          : 'Выбран · недоступен';

    return (
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor }]}>
        <View style={[styles.stripe, { backgroundColor: statusColor }]} />

        <View style={styles.leftCol}>
          <View style={styles.topRow}>
            <View style={styles.statusWrap}>
              <View style={[styles.dot, { backgroundColor: statusColor }]} />
              <Text style={[styles.statusLabel, { color: statusColor }]} numberOfLines={1}>
                {statusText}
              </Text>
            </View>

            <View style={styles.actions}>
              <Pressable
                onPress={onCheck}
                disabled={checking}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Обновить проверку выбранного узла"
                style={({ pressed }) => [
                  styles.miniBtn,
                  { backgroundColor: theme.raised, borderColor: theme.border },
                  checking && styles.dim,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.miniBtnText, { color: theme.textStrong }]}>↻</Text>
              </Pressable>

              <Pressable
                onPress={onClear}
                hitSlop={6}
                accessibilityRole="button"
                accessibilityLabel="Снять закрепление выбранного узла"
                style={({ pressed }) => [
                  styles.miniBtn,
                  { backgroundColor: theme.raised, borderColor: theme.border },
                  pressed && styles.pressed,
                ]}
              >
                <Text style={[styles.miniBtnText, { color: theme.textMuted }]}>✕</Text>
              </Pressable>
            </View>
          </View>

          <Text style={[styles.name, { color: theme.textStrong }]} numberOfLines={1}>
            {row.link.name}
          </Text>

          <View style={styles.metaRow}>
            {flag !== '' && (
              <>
                <Text style={[styles.meta, { color: theme.textStrong, fontWeight: '600' }]}>{flag}</Text>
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
            {row.ok && lat != null && (
              <Text style={[styles.meta, { color: theme.textBody }]}>{lat} мс</Text>
            )}
            {hasSpeed && (
              <>
                <Text style={[styles.sep, { color: theme.textHint }]}>•</Text>
                <Text style={[styles.meta, { color: theme.accentSoft2 }]}>
                  ~{(row.mbps as number).toFixed(1)} Мбит/с
                </Text>
              </>
            )}
            {!row.unchecked && row.at > 0 && (
              <>
                {(row.ok || flag !== '' || protoBadge !== '') && (
                  <Text style={[styles.sep, { color: theme.textHint }]}>•</Text>
                )}
                <Text style={[styles.meta, { color: theme.textHint }]}>{fmtWhen(row.at)}</Text>
              </>
            )}
          </View>

          {domItems.length > 0 && (
            <View style={[styles.domRow, checking && styles.dim]}>
              {domItems.map(d => {
                const known = d.ok !== undefined;
                const ok = d.ok === true;
                const bg = known ? (ok ? theme.goodBg : theme.badBg) : theme.raised;
                const border = known ? (ok ? theme.goodBorder : theme.badBorder) : theme.border;
                const fg = known ? (ok ? theme.good : theme.bad) : theme.textMuted;
                const sym = known ? (ok ? '✓' : '✕') : '·';
                return (
                  <View key={d.key} style={[styles.domPill, { backgroundColor: bg, borderColor: border }]}>
                    <Text style={[styles.domPillText, { color: fg }]} numberOfLines={1}>
                      {sym} {d.label}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}
        </View>

        <Pressable
          onPress={v2rayInstalled ? onSwitch : onCopy}
          hitSlop={4}
          accessibilityRole="button"
          accessibilityLabel={v2rayInstalled ? 'Переключить в v2RayTun' : 'Копировать ссылку'}
          style={({ pressed }) => [
            styles.switchBtn,
            readyToSwitch
              ? { backgroundColor: theme.accent, borderColor: theme.accent }
              : { backgroundColor: theme.accentFill, borderColor: theme.accentBorder },
            pressed && styles.pressed,
          ]}
        >
          <Text
            style={[
              styles.switchBtnIcon,
              { color: readyToSwitch ? theme.onAccent : theme.accentSoft },
            ]}
          >
            {v2rayInstalled ? '↗' : '⧉'}
          </Text>
          <Text
            style={[
              styles.switchBtnText,
              { color: readyToSwitch ? theme.onAccent : theme.accentSoft },
            ]}
            numberOfLines={1}
          >
            {v2rayInstalled ? 'v2RayTun' : 'Копир.'}
          </Text>
        </Pressable>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  card: {
    flexDirection: 'row',
    alignItems: 'stretch',
    borderRadius: RADIUS.card,
    borderWidth: 1,
    paddingVertical: 8,
    paddingLeft: 12,
    paddingRight: 9,
    gap: 10,
    overflow: 'hidden',
  },
  leftCol: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  stripe: {
    position: 'absolute',
    left: 0,
    top: 8,
    bottom: 8,
    width: 3,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 6,
  },
  statusWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flex: 1,
    minWidth: 0,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  statusLabel: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.2,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  miniBtn: {
    minWidth: 26,
    height: 26,
    paddingHorizontal: 6,
    borderRadius: RADIUS.inner,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  switchBtn: {
    minWidth: 88,
    alignSelf: 'stretch',
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  switchBtnIcon: {
    fontSize: 15,
    fontWeight: '700',
    lineHeight: 18,
  },
  switchBtnText: {
    fontSize: 12.5,
    fontWeight: '700',
    textAlign: 'center',
  },
  miniBtnText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
  dim: {
    opacity: 0.45,
  },
  pressed: {
    opacity: 0.78,
  },
  name: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 5,
  },
  meta: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  sep: {
    fontSize: 10,
  },
  domRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 4,
    marginTop: 1,
  },
  domPill: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  domPillText: {
    fontSize: 11.5,
    fontWeight: '700',
  },
});
