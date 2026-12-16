import { navStyle, platformLabel, upPlatform } from "@/lib/up/platform";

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

describe("navStyle (UP-23)", () => {
  const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36";
  it("follows the native app", () => {
    expect(navStyle("ios", PIXEL)).toBe("ios");
    expect(navStyle("android", IPHONE)).toBe("android");
  });
  it("in a browser, gives Apple's devices Apple's bar and everything else Material's", () => {
    expect(navStyle("web", IPHONE)).toBe("ios");
    expect(navStyle("web", "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)")).toBe("ios");
    expect(navStyle("web", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("ios");
    expect(navStyle("web", PIXEL)).toBe("android");
    expect(navStyle("web", "Mozilla/5.0 (X11; Linux x86_64) Chrome/126.0")).toBe("android");
  });
});
