import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DEFAULT_THEME, RADIUS, THEMES, ThemeTokens } from '../theme';

type Props = {
  theme?: ThemeTokens;
  children: React.ReactNode;
};

type State = { error: Error | null };

export class AppErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  reset = () => this.setState({ error: null });

  render() {
    if (!this.state.error) return this.props.children;
    const t = this.props.theme ?? THEMES[DEFAULT_THEME];
    return (
      <View style={[styles.wrap, { backgroundColor: t.bg }]}>
        <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.border }]}>
          <Text style={[styles.title, { color: t.text }]}>Что-то пошло не так</Text>
          <Text style={[styles.msg, { color: t.textMuted }]}>
            {String(this.state.error?.message || this.state.error).slice(0, 260)}
          </Text>
          <View style={styles.actions}>
            <Pressable
              onPress={this.reset}
              style={[styles.btn, { backgroundColor: t.accent, borderColor: t.accent }]}
            >
              <Text style={[styles.btnText, { color: t.onAccent }]}>Попробовать снова</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 20 },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: RADIUS.modal,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  title: { fontSize: 18, fontWeight: '700' },
  msg: { fontSize: 13.5, lineHeight: 19 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 4 },
  btn: {
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: RADIUS.btn,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: { fontSize: 14, fontWeight: '700' },
});
