import { platformLabel, upPlatform } from "@/lib/up/platform";

// up-mesh MS-3: Settings → About names the shell the messenger runs in.
describe("upPlatform", () => {
  it("is the web without a native Capacitor bridge", () => {
    expect(upPlatform({})).toBe("web");
    expect(upPlatform({ Capacitor: { isNativePlatform: () => false, getPlatform: () => "web" } })).toBe("web");
  });

  it("names iOS and Android inside the native shell", () => {
    expect(upPlatform({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "ios" } })).toBe("ios");
    expect(upPlatform({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "android" } })).toBe("android");
  });

  it("treats anything unknown as the web", () => {
    expect(upPlatform({ Capacitor: { isNativePlatform: () => true, getPlatform: () => "electron" } })).toBe("web");
    expect(upPlatform(undefined)).toBe("web");
  });

  it("has a label for each", () => {
    expect([platformLabel("ios"), platformLabel("android"), platformLabel("web")]).toEqual([
      "Up for iOS",
      "Up for Android",
      "Up for the web",
    ]);
  });
});
