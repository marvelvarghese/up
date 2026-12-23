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
