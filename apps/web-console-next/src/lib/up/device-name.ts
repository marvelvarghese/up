/**
 * The name a browser registers itself under: "Chrome on macOS".
 *
 * Derived from the user-agent string, which is all a page can read without
 * asking. It is a label for the member's own device list and nothing else, so
 * a wrong guess costs a confusing row, never access. Dependency-free.
 */
import { t } from "../i18n";

const MAX_LENGTH = 64; // MESSAGING_LIMITS.maxDeviceNameLength

/** Order matters: every Chromium browser also says "Chrome", and Chrome says "Safari". */
const BROWSERS: readonly (readonly [RegExp, string])[] = [
  [/\bEdg(?:e|A|iOS)?\//, "Edge"],
  [/\bOPR\/|\bOpera\b/, "Opera"],
  [/\bSamsungBrowser\//, "Samsung Internet"],
  [/\bVivaldi\//, "Vivaldi"],
  [/\bFirefox\/|\bFxiOS\//, "Firefox"],
  // No word boundary before "Chrome": a headless one says "HeadlessChrome/".
  [/Chrome\/|\bCriOS\/|\bChromium\//, "Chrome"],
  [/\bSafari\//, "Safari"],
];

const SYSTEMS: readonly (readonly [RegExp, string])[] = [
  [/\biPhone\b|\biPod\b/, "iPhone"],
  [/\biPad\b/, "iPad"],
  [/\bAndroid\b/, "Android"],
  [/\bCrOS\b/, "ChromeOS"],
  [/\bWindows\b/, "Windows"],
  [/\bMac OS X\b|\bMacintosh\b/, "macOS"],
  [/\bLinux\b|\bX11\b/, "Linux"],
];

function match(table: readonly (readonly [RegExp, string])[], userAgent: string): string | null {
  for (const [pattern, name] of table) if (pattern.test(userAgent)) return name;
  return null;
}

export function deviceNameFromUserAgent(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  const browser = match(BROWSERS, ua);
  const system = match(SYSTEMS, ua);
  const name =
    browser && system ? t("deviceName.on", { browser, system }) : browser ? browser : system ? t("deviceName.browserOn", { system }) : t("deviceName.unknown");
  return name.slice(0, MAX_LENGTH);
}

/** This browser's name; t("deviceName.unknown") where there is no navigator. */
export function thisDeviceName(): string {
  return deviceNameFromUserAgent(typeof navigator === "undefined" ? "" : navigator.userAgent);
}
