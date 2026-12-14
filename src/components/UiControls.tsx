import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { RADIUS, ThemeTokens } from '../theme';

type BtnVariant = 'idle' | 'toggle' | 'primary' | 'danger';

export const ActionBtn = memo(
  ({
    label,
    onPress,
    theme,
    variant = 'idle',
    disabled,
    badge,
    compact,
    accessibilityLabel,
  }: {
    label: string;
    onPress: () => void;
    theme: ThemeTokens;
    variant?: BtnVariant;
    disabled?: boolean;
    badge?: number;
    compact?: boolean;
    accessibilityLabel?: string;
  }) => {
    const bg =
      variant === 'primary'
        ? theme.accent
        : variant === 'danger'
          ? theme.badBg
          : variant === 'toggle'
            ? theme.accentFill
            : theme.raised;
    const border =
      variant === 'primary'
        ? theme.accent
        : variant === 'danger'
          ? theme.badBorder
          : variant === 'toggle'
            ? theme.accentBorder
            : theme.border;
    const textColor =
      variant === 'primary'
        ? theme.onAccent
        : variant === 'danger'
          ? theme.bad
          : variant === 'toggle'
            ? theme.accentSoft
            : theme.textStrong;

    return (
      <Pressable
        onPress={onPress}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? label}
        hitSlop={4}
        style={({ pressed }) => [
          styles.btn,
          compact && styles.btnCompact,
          { backgroundColor: bg, borderColor: border },
          disabled && styles.disabled,
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.btnText, compact && styles.btnTextCompact, { color: textColor }]} numberOfLines={1}>
          {label}
        </Text>
        {!!badge && (
          <View
            style={[
              styles.badge,
              { backgroundColor: variant === 'primary' ? theme.accentHover : theme.accent },
            ]}
          >
            <Text style={[styles.badgeText, { color: theme.onAccent }]}>{badge}</Text>
          </View>
        )}
      </Pressable>
    );
  },
);

export const SegBtn = memo(
  ({
    label,
    active,
    onPress,
    theme,
    disabled,
  }: {
    label: string;
    active: boolean;
    onPress: () => void;
    theme: ThemeTokens;
    disabled?: boolean;
  }) => (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[
        styles.segBtn,
        active && {
          backgroundColor: theme.segActive,
          borderColor: theme.border,
          borderWidth: theme.isDark ? 0 : 1,
        },
        disabled && styles.disabled,
      ]}
    >
      <Text
        style={[styles.segText, { color: active ? theme.textStrong : theme.textMuted }]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  ),
);

export const FilterChip = memo(
  ({
    label,
    active,
    onPress,
    onLongPress,
    dotColor,
    dashed,
    theme,
  }: {
    label: string;
    active?: boolean;
    onPress: () => void;
    onLongPress?: () => void;
    dotColor?: string;
    dashed?: boolean;
    theme: ThemeTokens;
  }) => (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => [
        styles.fchip,
        {
          backgroundColor: active ? theme.accentFill : dashed ? 'transparent' : theme.surface,
          borderColor: active ? theme.accentBorder : theme.border,
          borderStyle: dashed ? 'dashed' : 'solid',
        },
        pressed && styles.pressed,
      ]}
    >
      {dotColor ? <View style={[styles.dot, { backgroundColor: dotColor }]} /> : null}
      <Text
        style={[
          styles.fchipText,
          { color: active ? theme.accentSoft : dashed ? theme.accentSoft2 : theme.textBody },
        ]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  ),
);

export const StatTile = memo(
  ({
    label,
    value,
    valueColor,
    theme,
  }: {
    label: string;
    value: string;
    valueColor?: string;
    theme: ThemeTokens;
  }) => (
    <View style={[styles.stat, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <Text
        style={[styles.statVal, { color: valueColor ?? theme.textStrong }]}
        numberOfLines={1}
        adjustsFontSizeToFit
      >
        {value}
      </Text>
      <Text style={[styles.statLbl, { color: theme.textMuted }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  ),
);

export const ThemeSwatches = memo(
  ({ swatches, borderColor }: { swatches: readonly [string, string, string, string]; borderColor: string }) => (
    <View style={[styles.swatchBox, { borderColor }]}>
      {swatches.map((hex, i) => (
        <View key={i} style={[styles.swatchBar, { backgroundColor: hex }]} />
      ))}
    </View>
  ),
);

const styles = StyleSheet.create({
  btn: {
    minHeight: 38,
    paddingHorizontal: 12,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  btnCompact: {
    minHeight: 34,
    paddingHorizontal: 10,
    borderRadius: RADIUS.inner,
  },
  btnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  btnTextCompact: {
    fontSize: 12.5,
  },
  badge: {
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  disabled: {
    opacity: 0.42,
  },
  pressed: {
    opacity: 0.78,
  },
  segBtn: {
    minHeight: 32,
    paddingHorizontal: 14,
    borderRadius: RADIUS.inner,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segText: {
    fontSize: 13,
    fontWeight: '600',
  },
  fchip: {
    minHeight: 36,
    maxWidth: 220,
    paddingHorizontal: 12,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  fchipText: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  stat: {
    flex: 1,
    borderRadius: RADIUS.card,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  statVal: {
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: -0.4,
    fontVariant: ['tabular-nums'],
  },
  statLbl: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  swatchBox: {
    width: 34,
    height: 22,
    borderRadius: 6,
    borderWidth: 1,
    overflow: 'hidden',
    flexDirection: 'row',
  },
  swatchBar: {
    flex: 1,
  },
});
