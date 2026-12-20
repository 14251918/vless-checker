**English** · [Русский](README.ru.md)

<p align="center">
  <img src="assets/icon.svg" width="84" height="84" alt="VLESS Checker icon" />
</p>

# VLESS Checker

Fast batch proxy checker for Android built around Xray-core, optimized for mobile networks (LTE/4G/5G).

**[Download APK (Releases)](https://github.com/14251918/vless-checker/releases/latest)**

## Screenshots

<p align="center">
  <img src="docs/screenshots/main-journey.png" width="260" alt="Main screen in Journey theme showing verified proxy nodes with latency, stability, and speed bars" />
  &nbsp;
  <img src="docs/screenshots/settings-themes.png" width="260" alt="Tools and settings sheet with domain checks, sorting options, cycle mode, and 3 built-in themes" />
  &nbsp;
  <img src="docs/screenshots/main-light.png" width="260" alt="Main screen in Light theme showing high-contrast proxy results and filter chips" />
</p>

## What It Does

Checking 100-200 subscription nodes inside typical proxy clients over mobile data is slow because dead endpoints hold worker slots until full TLS timeouts expire. VLESS Checker splits the scan into two stages:

1. **Non-blocking TCP pre-filter (Java NIO `Selector`):** scans unique `host:port` pairs in sliding waves (~2 s) and drops unreachable endpoints before starting Xray. Survivors are ordered by TCP handshake latency so the fastest servers are verified first.
2. **Real tunnel verification via Xray-core:** launches one `libxray.so` process for up to 200 nodes with isolated local HTTP proxy inbounds (no local DNS leaks or ISP DNS poisoning), pre-resolves server hostnames through Android's active network DNS, and probes `http://cp.cloudflare.com/cdn-cgi/trace` (with fallback to `gstatic/generate_204`) to measure real latency and extract the actual exit country (`loc=XX`) in a single round-trip.

### Features

- **Protocols:** `vless://` (Reality, TLS, none, Vision flow, `tcp`/`raw`, `ws`, `grpc`, `httpupgrade`, `xhttp`/`splithttp` with `extra`, `http`/`h2`, `kcp`), `vmess://`, `ss://` (SIP002, legacy, Shadowsocks-2022), `hysteria2://`/`hy2://`, and Xray 26 parameters (`vcn`, `pcs`, `fm`, `fp=hellochrome_auto`).
- **Live streaming results:** reachable servers appear at the top as soon as they respond; dead ones drop to the bottom. Tap any row to test it in-place in a pinned top card (ping, exit country, and enabled services) without scrolling, then tap **В v2RayTun** once to switch via the optional Accessibility helper.
- **Active tunnel compatibility:** detects active tunnel transport, routes probes around it via a local bypass relay when allowed, or shows Bypass Mode guidance with a direct jump to `v2RayTun` settings.
- **Mobile-aware throttling:** automatically adapts concurrency and timeouts for cellular vs Wi-Fi.
- **Continuous cycle mode:** repeats checks back-to-back until stopped, reusing the running Xray instance when the reachable set is unchanged.
- **Background-safe Foreground Service:** keeps an active check alive with a silent notification and a **Stop** action; in the background, skips speed tests, throttles cycles, and avoids redundant disk writes.
- **On-demand checks:** optional parallel domain reachability check (YouTube, Telegram, Instagram, ChatGPT, X, Discord, or custom URLs) and throughput test on top/favorite nodes.
- **Organization & themes:** subscriptions with local cache, favorites, custom color groups, multi-key sorting (rating -> speed -> latency), and 3 built-in themes (Journey, Light, Classic).

## Scope

- Target architecture: **Android `arm64-v8a`** (Android 7.0+ / API 24+).
- Supported core: **Xray-core** protocols only (`vless`, `vmess`, `ss`, `hysteria2`/`hy2`).

## Quick Start

Download the signed APK (`vless-checker-<version>.apk`) from the [**Releases**](https://github.com/14251918/vless-checker/releases) page and install it on an `arm64-v8a` Android device. Open the APK from the built-in File Manager (rather than archive apps like WinRAR); Google Play Protect or OEM security scanners (such as HyperOS) may prompt for confirmation on non-Play developer keys.

## Build from Source

Requirements:
- Node.js 20+
- JDK 17
- Android SDK (API 36/37, NDK 27)

```bash
npm install
npm run typecheck
npm test

# Download official Xray-core android-arm64-v8a binary into modules/vless-tester/.../jniLibs
npm run fetch-xray

# Generate native Android project and build release APK
CI=1 npx expo prebuild --platform android --clean
cd android
./gradlew assembleRelease --no-daemon
```

The APK is output to `android/app/build/outputs/apk/release/app-release.apk`.

### Optional Release Signing

By default, `assembleRelease` signs with the standard Android debug keystore so anyone can build out of the box. To sign with your own release keystore, either set `VLESS_SIGNING_JSON=/path/to/signing.json` or create a gitignored `signing.local.json` in the repository root:

```json
{
  "storeFile": "/path/to/release.p12",
  "storePassword": "your-store-password",
  "keyAlias": "your-key-alias",
  "keyPassword": "your-key-password"
}
```

## Project Structure

- `App.tsx` - main screen, check orchestration, subscriptions, groups, settings
- `src/vless.ts` - URI parsers (`vless`, `vmess`, `ss`, `hysteria2`/`hy2`), SSRF host guard, Xray config builder
- `src/score.ts` - rating formula and tie-breaking row comparator
- `src/theme.ts` - semantic tokens for the 3 built-in themes
- `src/components/` - result cards, pinned selected-node card, controls, backdrop, error boundary
- `modules/vless-tester/` - native Android Expo module (NIO TCP pre-filter, Xray runner, HTTP probe, local bypass relay, optional `v2RayTun` switch helper, Foreground Service)
- `plugins/withReleaseSigning.js` - portable Expo config plugin for optional release signing
- `scripts/` - Xray fetcher (`fetch-xray.mjs`) and unit tests (`verify.test.mts`)

## License

[MIT](LICENSE)
