import type { CapacitorConfig } from "@capacitor/cli";

/**
 * Up, the native app (up-mesh MS-3): the messenger's static bundle
 * (apps/web-console-next `build:mobile`, MS-2) inside a Capacitor shell for
 * iOS and Android. The bundle is on the device, so the app opens with no
 * network; it talks to the same API edge as the web.
 */
const config: CapacitorConfig = {
  appId: "com.sourceplane.up",
  appName: "Up",
  webDir: "../web-console-next/out-mobile",
  // iOS serves the bundle from capacitor://localhost, Android from
  // https://localhost. Both are in the API edge's CORS allow-list.
  android: {
    allowMixedContent: false,
  },
  ios: {
    contentInset: "never",
    limitsNavigationsToAppBoundDomains: false,
  },
};

export default config;
