/**
 * The native app's shell behaviour (UP-25): what makes the Capacitor app feel
 * like the phone's own rather than a web page. On the web every export here
 * does nothing.
 *
 * - The status bar's icons follow the page's light or dark theme (the page
 *   already runs under the bar on both: MainActivity draws edge to edge).
 * - The launch screen stays until the first screen has drawn, so the app
 *   never flashes white.
 * - Android's back button goes back a screen, and on the first screen sends
 *   the app to the background, as Android's own apps do, instead of quitting.
 * - A light tap of haptic feedback where the platform's apps give one: on a
 *   tab and on sending.
 *
 * The plugins are imported only inside the native app, so the web build
 * never loads them.
 */

import { upPlatform } from "./platform";

/** The status bar's icon colour for a theme: light icons on a dark page, dark icons on a light one. */
export function statusBarStyle(dark: boolean): "Dark" | "Light" {
  // Capacitor's names describe the bar's background: "Dark" means light text.
  return dark ? "Dark" : "Light";
}

/** What Android's back button does: go back a screen, or leave the app in the background on the first one. */
export function backButtonAction(canGoBack: boolean): "back" | "minimize" {
  return canGoBack ? "back" : "minimize";
}

function isDark(): boolean {
  return document.documentElement.classList.contains("dark");
}

/**
 * Starts the shell's behaviour once, from the app's root. Returns a function
 * that stops it.
 */
export async function startNativeShell(): Promise<() => void> {
  const platform = upPlatform();
  if (platform === "web") return () => {};
  const stops: (() => void)[] = [];
  try {
    const { StatusBar, Style } = await import("@capacitor/status-bar");
    const apply = () => void StatusBar.setStyle({ style: Style[statusBarStyle(isDark())] }).catch(() => undefined);
    apply();
    // next-themes switches the class on <html>; follow it.
    const observer = new MutationObserver(apply);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    stops.push(() => observer.disconnect());
  } catch {
    // An older shell without the plugin: the bar keeps the system's default.
  }
  try {
    const { SplashScreen } = await import("@capacitor/splash-screen");
    // After the first frame of the first screen.
    requestAnimationFrame(() => void SplashScreen.hide({ fadeOutDuration: 150 }).catch(() => undefined));
  } catch {
    /* no splash plugin: the system hides it */
  }
  if (platform === "android") {
    try {
      const { App } = await import("@capacitor/app");
      const handle = await App.addListener("backButton", ({ canGoBack }) => {
        if (backButtonAction(canGoBack) === "back") window.history.back();
        else void App.minimizeApp();
      });
      stops.push(() => void handle.remove());
    } catch {
      /* no app plugin: Capacitor's default back behaviour */
    }
  }
  return () => {
    for (const stop of stops) stop();
  };
}

/** A light tap, in the native app only; nothing on the web or where the phone has no haptics. */
export function tapFeedback(): void {
  if (upPlatform() === "web") return;
  void import("@capacitor/haptics")
    .then(({ Haptics, ImpactStyle }) => Haptics.impact({ style: ImpactStyle.Light }))
    .catch(() => undefined);
}
