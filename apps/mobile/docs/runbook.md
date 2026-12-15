# mobile: runbook

## Build locally

Node 24 or later (the Capacitor 9 CLI refuses older).

```sh
pnpm install
cd apps/mobile
pnpm build              # the bundle (prod API) + cap sync
pnpm android:debug      # needs JAVA_HOME (Android Studio's jbr works) and ANDROID_HOME
pnpm ios:sim            # needs Xcode
```

`pnpm bundle:stage` builds against the stage API instead.

## Run on a phone

- Android: `adb install android/app/build/outputs/apk/debug/app-debug.apk`.
- iOS: open `ios/App/App.xcodeproj` in Xcode, pick your team under Signing,
  run on the device.

## Check it

1. Online: sign in, open a chat, send and receive, open a safety number.
2. Settings → About names "Up for iOS" or "Up for Android" and the build
   digest, and the integrity check passes.
3. Turn on airplane mode, force-quit, reopen: the chat list and history open.

## Battery budget (up-mesh MS-11)

**Budget:** an hour in a 3-phone mesh with the screen off costs at most
**4 % of the battery on Android** and **2 % on iPhone** (where the page is
suspended in the background and only the system's Bluetooth keeps running).

What spends it, and the knobs:

| | In front | Behind |
|---|---|---|
| Android BLE scan | `SCAN_MODE_LOW_LATENCY` | `SCAN_MODE_LOW_POWER` |
| Android BLE advertising | `LOW_LATENCY`, high power | `LOW_POWER`, medium power |
| iOS | CoreBluetooth's own background throttling | same |
| LAN (mDNS + TCP) | on | on while the process lives |

How to measure (not yet done on phones):

1. Three phones, charged to 100 %, same workspace, airplane mode with
   Bluetooth on, the app open and signed in, then the screen off.
2. One hour; one phone sends a message every 5 minutes.
3. Android: `adb shell dumpsys batterystats --charged com.sourceplane.up`;
   iPhone: Settings → Battery, the app's share of the last hour.
4. Record the numbers in `specs/epics/up-mesh/IMPLEMENTATION-STATUS.md`.

## Panic wipe

Settings → About: tap the Up mark three times (no question asked), or "Wipe
this device…". Deletes every IndexedDB database (keys, history, the mesh's
keys and pack), local storage (the sign-in token) and every cache, then goes
to the sign-in screen. The account and other devices are untouched.

## Common failures

- **CORS errors on iOS**: the edge must allow `capacitor://localhost`
  (`apps/api-edge/src/cors.ts`).
- **White screen**: `cap sync` ran before the bundle was built; run `pnpm build`.
- **Gradle cannot find Java**: set `JAVA_HOME`.
