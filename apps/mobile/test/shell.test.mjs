// The native shell's committed config (up-mesh MS-3): what an app-store build
// would ship. Run with `node --test`; no device, no SDK.
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { test } from "node:test";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("one app id on both platforms, and the bundle is the messenger's static build", () => {
  const config = read("capacitor.config.ts");
  assert.match(config, /appId: "com\.sourceplane\.up"/);
  assert.match(config, /appName: "Up"/);
  assert.match(config, /webDir: "\.\.\/web-console-next\/out-mobile"/);
  assert.match(read("android/app/build.gradle"), /applicationId "com\.sourceplane\.up"/);
  assert.equal((read("ios/App/App.xcodeproj/project.pbxproj").match(/PRODUCT_BUNDLE_IDENTIFIER = com\.sourceplane\.up;/g) ?? []).length, 2);
});

test("Android never allows clear-text traffic or mixed content", () => {
  assert.match(read("capacitor.config.ts"), /allowMixedContent: false/);
  assert.doesNotMatch(read("android/app/src/main/AndroidManifest.xml"), /usesCleartextTraffic="true"/);
});

test("no live-reload server URL is committed: the app always runs the bundle on the phone", () => {
  assert.doesNotMatch(read("capacitor.config.ts"), /server:\s*\{[^}]*url:/s);
});

test("the icons are Up's mark on its petrol accent, not the template's (UP-26)", () => {
  assert.match(read("android/app/src/main/res/values/ic_launcher_background.xml"), /#0A6E75/);
  assert.ok(existsSync(new URL("../scripts/icons.py", import.meta.url)));
  assert.ok(existsSync(new URL("../ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png", import.meta.url)));
});

test("UP-25: the launch screen waits for the first screen, with a fallback, and the keyboard resizes the page", () => {
  const config = read("capacitor.config.ts");
  assert.match(config, /SplashScreen:\s*\{[^}]*launchAutoHide: true[^}]*launchShowDuration: 3000/s);
  assert.match(config, /Keyboard:\s*\{[^}]*resize: "native"/s);
  for (const plugin of ["app", "haptics", "keyboard", "splash-screen", "status-bar"]) {
    assert.match(read("package.json"), new RegExp(`"@capacitor/${plugin}"`));
    assert.match(read("android/capacitor.settings.gradle"), new RegExp(`capacitor-${plugin}`));
    assert.match(read("ios/App/CapApp-SPM/Package.swift"), new RegExp(`@capacitor/${plugin}`, "i"));
  }
});

test("MS-14: both native halves of the mesh plugin report permissions and open the system's settings", () => {
  const swift = read("ios/App/App/UpMeshPlugin.swift");
  const java = read("android/app/src/main/java/com/sourceplane/up/mesh/UpMeshPlugin.java");
  for (const method of ["permissions", "openSettings"]) {
    assert.match(swift, new RegExp(`CAPPluginMethod\\(name: "${method}"`));
    assert.match(swift, new RegExp(`@objc func ${method}\\(`));
    assert.match(java, new RegExp(`@PluginMethod\\s+public void ${method}\\(`));
  }
  // Asking what is allowed must never raise the system's permission prompt.
  const javaPermissions = java.slice(java.indexOf("public void permissions("), java.indexOf("public void openSettings("));
  assert.doesNotMatch(javaPermissions, /requestPermission/);
});

test("HD-10: the camera can be asked for, with a reason, and is not needed to install", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  for (const permission of ["CAMERA"]) {
    assert.match(manifest, new RegExp(`<uses-permission android:name="android\\.permission\\.${permission}" />`));
  }
  for (const feature of ["camera", "camera.any"]) {
    assert.match(manifest, new RegExp(`<uses-feature android:name="android\\.hardware\\.${feature.replace(".", "\\.")}" android:required="false" />`));
  }
  const plist = read("ios/App/App/Info.plist");
  for (const key of ["NSCameraUsageDescription", "NSPhotoLibraryUsageDescription", "NSPhotoLibraryAddUsageDescription"]) {
    const reason = plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`))?.[1] ?? "";
    assert.ok(reason.startsWith("Up ") && reason.length > 30, `${key} says why`);
  }
});

test("HD-10: nothing of the app goes into a phone backup or a phone-to-phone transfer", () => {
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:allowBackup="false"/);
  assert.match(manifest, /android:fullBackupContent="@xml\/backup_rules"/);
  assert.match(manifest, /android:dataExtractionRules="@xml\/data_extraction_rules"/);
  const domains = ["root", "file", "database", "sharedpref", "external"];
  const legacy = read("android/app/src/main/res/xml/backup_rules.xml");
  assert.doesNotMatch(legacy, /<include/);
  for (const domain of domains) assert.match(legacy, new RegExp(`<exclude domain="${domain}" path="\\." />`));
  const rules = read("android/app/src/main/res/xml/data_extraction_rules.xml");
  assert.doesNotMatch(rules, /<include/);
  for (const section of ["cloud-backup", "device-transfer"]) {
    const body = rules.slice(rules.indexOf(`<${section}>`), rules.indexOf(`</${section}>`));
    for (const domain of domains) assert.match(body, new RegExp(`<exclude domain="${domain}" path="\\." />`));
  }
});

test("CL-4: both native halves of the calls plugin offer what the page asks for, and are wired into the apps", () => {
  const swift = read("ios/App/App/UpCallsPlugin.swift");
  const java = read("android/app/src/main/java/com/sourceplane/up/calls/UpCallsPlugin.java");
  const page = read("../web-console-next/src/lib/up/calls/native.ts");
  assert.match(swift, /jsName = "UpCalls"/);
  assert.match(java, /@CapacitorPlugin\(name = "UpCalls"\)/);
  for (const method of ["voipToken", "reportIncoming", "reportOutgoing", "reportConnected", "reportEnded", "pending", "clearPending", "setSpeaker"]) {
    assert.match(page, new RegExp(`\\b${method}\\(`));
    assert.match(swift, new RegExp(`CAPPluginMethod\\(name: "${method}"`));
    assert.match(swift, new RegExp(`@objc func ${method}\\(`));
    assert.match(java, new RegExp(`@PluginMethod\\s+public void ${method}\\(`));
  }

  // iOS: PushKit and CallKit start with the app (a call push can start it with no page), and the file is in the build.
  assert.match(read("ios/App/App/AppDelegate.swift"), /UpCallCenter\.shared\.start\(\)/);
  assert.match(read("ios/App/App/UpMeshPlugin.swift"), /registerPluginInstance\(UpCallsPlugin\(\)\)/);
  assert.match(read("ios/App/App.xcodeproj/project.pbxproj"), /UpCallsPlugin\.swift in Sources/);
  assert.match(read("ios/App/App/Info.plist"), /<key>UIBackgroundModes<\/key>\s*<array>[^]*?<string>voip<\/string>[^]*?<\/array>/);
  // Every call push becomes a system call, named only "Up"; calls stay out of Recents (and so out of iCloud).
  assert.match(swift, /reportNewIncomingCall/);
  assert.match(swift, /localizedCallerName = "Up"/);
  assert.match(swift, /includesCallsInRecents = false/);

  // Android: Up's messaging service stands in for Capacitor's, and the telecom service is declared.
  const manifest = read("android/app/src/main/AndroidManifest.xml");
  assert.match(manifest, /android:name="\.calls\.UpMessagingService"/);
  assert.match(manifest, /android:name="\.calls\.UpCallConnectionService"/);
  assert.match(manifest, /android\.permission\.BIND_TELECOM_CONNECTION_SERVICE/);
  for (const permission of ["MANAGE_OWN_CALLS", "USE_FULL_SCREEN_INTENT", "POST_NOTIFICATIONS"]) {
    assert.match(manifest, new RegExp(`android\\.permission\\.${permission}"`));
  }
  assert.match(read("android/app/src/main/java/com/sourceplane/up/MainActivity.java"), /registerPlugin\(UpCallsPlugin\.class\)/);
  // A push that is not a call still reaches Capacitor's push plugin.
  assert.match(read("android/app/src/main/java/com/sourceplane/up/calls/UpMessagingService.java"), /super\.onMessageReceived\(message\)/);
});
