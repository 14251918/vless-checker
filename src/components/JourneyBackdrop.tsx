import React, { memo } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ThemeTokens } from '../theme';

const FLOWERS = require('../../assets/journey-flowers.png');

type Star = { left: `${number}%`; top: `${number}%`; size: number; kind: 'white' | 'gold' | 'mint'; opacity: number };

const STARS: Star[] = [
  { left: '11%', top: '8%', size: 2, kind: 'white', opacity: 0.45 },
  { left: '24%', top: '14%', size: 2.5, kind: 'gold', opacity: 0.55 },
  { left: '39%', top: '6%', size: 1.5, kind: 'white', opacity: 0.35 },
  { left: '56%', top: '12%', size: 2, kind: 'mint', opacity: 0.48 },
  { left: '72%', top: '7%', size: 2, kind: 'white', opacity: 0.42 },
  { left: '86%', top: '15%', size: 2.5, kind: 'gold', opacity: 0.50 },
  { left: '16%', top: '26%', size: 1.5, kind: 'mint', opacity: 0.40 },
  { left: '64%', top: '23%', size: 1.5, kind: 'white', opacity: 0.34 },
  { left: '91%', top: '29%', size: 2, kind: 'white', opacity: 0.36 },
  { left: '8%', top: '42%', size: 2, kind: 'white', opacity: 0.28 },
  { left: '82%', top: '48%', size: 2, kind: 'mint', opacity: 0.35 },
  { left: '47%', top: '34%', size: 1.5, kind: 'gold', opacity: 0.38 },
];

export const JourneyBackdrop = memo(({ theme }: { theme: ThemeTokens }) => {
  if (theme.id !== 'journey') {
    return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: theme.bg }]} />;
  }

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <LinearGradient
        colors={theme.heroGrad}
        start={{ x: 0.5, y: 0 }}
        end={{ x: 0.5, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      {/* Dual soft atmospheric top glows (Journey signature) */}
      <View style={[styles.glowLeft, { backgroundColor: theme.glowA }]} />
      <View style={[styles.glowRight, { backgroundColor: theme.glowB }]} />

      {/* Sparse delicate starfield */}
      {STARS.map((st, idx) => {
        const bg =
          st.kind === 'gold' ? theme.gold : st.kind === 'mint' ? theme.accentSoft : theme.textStrong;
        return (
          <View
            key={idx}
            style={{
              position: 'absolute',
              left: st.left,
              top: st.top,
              width: st.size,
              height: st.size,
              borderRadius: st.size / 2,
              backgroundColor: bg,
              opacity: st.opacity,
            }}
          />
        );
      })}

      {/* Corner botanical motif (bottom-right) */}
      <Image source={FLOWERS} resizeMode="contain" style={styles.flowers} />
    </View>
  );
});

const styles = StyleSheet.create({
  glowLeft: {
    position: 'absolute',
    width: 300,
    height: 300,
    borderRadius: 150,
    top: -140,
    left: -110,
  },
  glowRight: {
    position: 'absolute',
    width: 320,
    height: 320,
    borderRadius: 160,
    top: -150,
    right: -120,
  },
  flowers: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 340,
    height: 170,
    opacity: 0.85,
  },
});
