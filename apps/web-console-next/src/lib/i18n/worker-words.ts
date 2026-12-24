import { language, t } from "./index";

/** Where the service worker (`public/sw.js`) looks for its words. Not one of its own caches: it outlives a build. */
export const WORKER_WORDS = { cache: "up-words", path: "/up-words.json" } as const;

/**
 * The notifications the service worker shows are worded by it, with no page
 * open and no catalogue at hand: the page leaves it the words, in the
 * language the app is in. In English it needs none: they are its own.
 */
export function tellWorkerTheWords(): void {
  if (typeof caches === "undefined" || !("serviceWorker" in navigator)) return;
  if (language() === "en") {
    void caches.delete(WORKER_WORDS.cache).catch(() => undefined);
    return;
  }
  const words = { wakeUp: t("worker.wakeUp"), incomingCall: t("worker.incomingCall"), accept: t("calls.accept"), decline: t("calls.decline") };
  void caches
    .open(WORKER_WORDS.cache)
    .then((cache) => cache.put(WORKER_WORDS.path, new Response(JSON.stringify(words), { headers: { "content-type": "application/json" } })))
    .catch(() => undefined);
}
