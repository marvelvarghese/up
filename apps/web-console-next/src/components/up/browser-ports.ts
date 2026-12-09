"use client";

import type { TabChannel, TakeoverMessage } from "@/lib/up/device-session";

/**
 * Can this window keep keys? Opens (and removes) a throwaway database. False
 * where IndexedDB is missing or refuses: some private windows, and browsers
 * set to block site data.
 */
export function probeIndexedDb(): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined" || !indexedDB) return resolve(false);
      const name = "up-storage-probe";
      const request = indexedDB.open(name);
      request.onsuccess = () => {
        request.result.close();
        try {
          indexedDB.deleteDatabase(name);
        } catch {
          /* leaving an empty database behind is harmless */
        }
        resolve(true);
      };
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(true);
    } catch {
      resolve(false);
    }
  });
}

/**
 * The channel a store's tabs use to hand it over ("Use here"). Without
 * BroadcastChannel there is no hand-over, only the message.
 */
export function openTabChannel(storeName: string): TabChannel | undefined {
  if (typeof BroadcastChannel === "undefined") return undefined;
  const channel = new BroadcastChannel(`up-device:${storeName}`);
  return {
    post: (message) => channel.postMessage(message),
    subscribe: (listener) => {
      const onMessage = (event: MessageEvent<TakeoverMessage>) => {
        const message = event.data;
        if (message && (message.type === "takeover" || message.type === "released")) listener(message);
      };
      channel.addEventListener("message", onMessage);
      return () => channel.removeEventListener("message", onMessage);
    },
    close: () => channel.close(),
  };
}
