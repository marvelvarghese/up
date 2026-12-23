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

## Release builds and push (up-mesh MS-12)

**Store builds.** Actions → *Native app release* → Run workflow. It builds a
signed Android App Bundle and uploads it to Play's internal testing track
(`scripts/play-upload.mjs`, the Play Developer API), and archives, signs and
uploads the iOS app to TestFlight (`xcodebuild`, `xcrun altool` with an App
Store Connect API key). Each job skips with a notice until its secrets exist;
the list is at the top of `.github/workflows/mobile-release.yml`. The version
code / build number is the workflow's run number.

What the owner needs first:

1. Apple: an App ID `com.sourceplane.up` with Push Notifications, an Apple
   Distribution certificate (.p12), an App Store provisioning profile for the
   App ID, an App Store Connect API key, and the app record in App Store
   Connect.
2. Google: the app in Play Console (package `com.sourceplane.up`), an upload
   keystore, a service account with release rights, and a Firebase project
   with an Android app (its `google-services.json`, for FCM).
3. Push: an APNs auth key (.p8) and the FCM service account set on
   messaging-worker (see `ai/context/operations.md`).

**Before a store submission: location.** Since up-actions AC-8 the app
declares location on every Android version (`ACCESS_COARSE_LOCATION`,
`ACCESS_FINE_LOCATION`; no background location) and "when in use" on iOS.
It is asked for only when someone presses "Location" in a chat's attach
menu and then "Use my location", and one point is read and sent, end-to-end
encrypted. The listings must say so: Play Console → App content → Data
safety (location: approximate and precise, collected only when the person
shares it, not shared with third parties, not used for tracking) and App
Store Connect → App Privacy (the same). Up's server never sees the point.

**Push.** The app asks for notification permission after sign-in, and
sends the token to `PUT …/devices/{dev}/native-push`. When a message is
stored for a device with no open socket, messaging-worker sends APNs or FCM
a notification that says only "Up — New message". A token the service calls
gone is dropped; revoking the device drops it too.

Check: with the app closed, send it a message from another device; the
notification arrives and opening it shows the message.

## Battery budget (up-mesh MS-11)

**Budget:** an hour in a 3-phone mesh with the screen off costs at most
**4 % of the battery on Android** and **2 % on iPhone** (where the page is
suspended in the background and the native relay runs on Bluetooth's
wake-ups, MS-13).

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

## Check the background relay (up-mesh MS-13)

Three phones, A and C out of each other's range, B an iPhone between them;
airplane mode with Bluetooth on, all signed in to one workspace, each opened
once online so it has its credential and pack.

1. Open Up on B, then lock B's screen and put it in a pocket for a minute.
2. Send from A to C. C gets it: B relayed it from the background.
3. Send from A to B. B shows "Up — New message nearby" (if notifications are
   allowed). Unlock B and open Up: the message is in the chat.
4. Repeat the battery measurement above with B's screen off throughout.

On a Mac without phones: `swift test --package-path apps/mobile/ios/UpMeshCore`
and `pnpm --filter @saas/mesh exec vitest run test/native-relay.test.ts`.

## Check the Mesh page (up-mesh MS-14)

Settings → Mesh, on an iPhone and on an Android phone signed in to one
workspace. None of this has been done on a phone yet.

1. On the default ("Whenever Up is open"): the page says "On" while online,
   and the other phone appears by name under "In reach now".
2. "Only with no connection", online: the page says "Standing by". Turn on
   airplane mode with Wi-Fi and Bluetooth back on: within a few seconds it
   says "On". Turn airplane mode off: it stands by again. "Off": the chat
   list never shows "Nearby mesh", with no connection either.
3. Switch Bluetooth off on the page, with the phones on no common Wi-Fi: the
   other phone leaves "In reach now". Switch it on: it comes back.
4. Refuse Bluetooth for Up in the system's settings: the page says "Not
   allowed". "Open the system's settings for Up" lands on Up's page there.
   On iPhone the local-network line says iOS does not tell apps.
5. "Refresh now" online: both dates move. In airplane mode: it says it could
   not reach the server, and the dates stay.
6. Three phones in a line, the middle one with "Relay for others" off: a
   message from one end does not reach the other; switched on, it does. With
   it on and the far phone away, the middle phone's page counts what it holds.
7. iPhone, "Background relay" off: repeat the MS-13 check; the pocketed
   iPhone does not relay.
8. Close and reopen Up: every choice is as it was left.

In a browser, without phones: `tests/web-console-next/e2e/mesh-settings.spec.ts`
draws the phone's page with the test standing in for the native plugin.

## Check voice notes (up-media MD-4)

On an iPhone (in Safari and in the app) and on an Android phone, signed in
to one workspace, with a desktop Chrome signed in as a third device if there
is one. None of this has been done on a phone yet, and no automated test
records a voice note on Safari's engine: the test browser's WebKit has no
recorder, so the tests skip there.

1. Tap the microphone. The permission prompt appears once; after "Allow" it
   does not come back on the next note. After "Don't allow", Up says how to
   turn the microphone on, and nothing is sent.
2. While recording: the timer runs, the level moves when you speak and rests
   when you are quiet, pause holds the timer. "Stop and listen" plays the
   note back before anything is sent. Discard sends nothing.
3. Hold the button, speak, let go: the note is sent. Hold, slide up to the
   lock, let go: it goes on recording until Send.
4. On the other phone the note shows a shape that is not a flat line, and
   its length. Play it: the time runs down, the speed button goes 1×, 1.5×,
   2× and the voice stays intelligible. A second note below it starts by
   itself when the first ends.
5. Both directions across the platforms, since each records its own format:
   a note recorded on the iPhone (MP4/AAC) plays on the Android phone and in
   desktop Chrome; a note recorded on Android or in Chrome (WebM/Opus) plays
   on the iPhone, in Safari and in the app. A note that cannot be played
   says "Couldn't play" under its bars; write down which pair it was.
6. Lock the phone or switch apps while recording, then come back: the note
   is either still recording or stopped and waiting to be listened to, not
   lost without a word.

## Panic wipe

Settings → About: tap the Up mark three times (no question asked), or "Wipe
this device…". Deletes every IndexedDB database (keys, history, the mesh's
keys and pack), local storage (the sign-in token) and every cache, clears the
iPhone's background relay (its key and what it held), then goes to the
sign-in screen. The account and other devices are untouched.

## Common failures

- **CORS errors on iOS**: the edge must allow `capacitor://localhost`
  (`apps/api-edge/src/cors.ts`).
- **White screen**: `cap sync` ran before the bundle was built; run `pnpm build`.
- **Gradle cannot find Java**: set `JAVA_HOME`.
