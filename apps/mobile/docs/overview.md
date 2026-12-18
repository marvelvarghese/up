# mobile: Up for iOS and Android

The native app (up-mesh MS-3). A Capacitor shell around the messenger's
static bundle (`apps/web-console-next`, `pnpm build:mobile`, MS-2): the whole
client is on the phone, so the app opens with no network, and online it talks
to the same API edge as the web, with the same end-to-end encryption.

- App id `com.sourceplane.up`, name "Up", on both platforms.
- iOS 16+, built with Swift Package Manager (no CocoaPods). Android 8+ (API 26).
- The bundle is served from `capacitor://localhost` (iOS) and
  `https://localhost` (Android); both are in the edge's CORS allow-list.
- It deploys nothing. CI builds an Android debug APK and an iOS simulator app
  on every pull request that touches it (`.github/workflows/mobile.yml`).
  Store builds, signing and native push are MS-12.

Native behaviour (UP-25, `src/lib/up/native-shell.ts` in the console): the
status bar's icons follow the page's light or dark theme; the launch screen
stays until the first screen has drawn (three seconds at most); the keyboard
resizes the page so the composer stays above it; Android's back button goes
back a screen, and on the first one leaves the app in the background; tabs
and sending give a light haptic tap. The tab bar and settings are drawn as
each platform draws its own (UP-23, UP-24).

Pages: [architecture](architecture.md), [runbook](runbook.md).
