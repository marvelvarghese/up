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

## Common failures

- **CORS errors on iOS**: the edge must allow `capacitor://localhost`
  (`apps/api-edge/src/cors.ts`).
- **White screen**: `cap sync` ran before the bundle was built; run `pnpm build`.
- **Gradle cannot find Java**: set `JAVA_HOME`.
