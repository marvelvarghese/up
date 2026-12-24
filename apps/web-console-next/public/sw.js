/* eslint-disable no-restricted-globals */
// Up's service worker: the installable web app, its content-free push
// wake-up (UP5), and the app opening with no network (up-flow FL-6).
//
// PUSH. A push for a message is strictly empty: no sender, conversation or
// message text ever reaches the push service or this worker. One push has a
// body (up-calls CL-4), and the body says one thing: {"up":"call"}. It is
// sealed to this browser's own subscription keys, names nobody, and lets this
// worker show "Incoming call" with Accept and Decline instead of "You may
// have new messages". Who is calling is in the encrypted offer, which only
// the page can open.
//
// OFFLINE. What this worker keeps, and all it keeps:
//
//   1. The build's own static files (/_next/static/**, /icons/**, the
//      manifest): cache-first, in a cache named after the build. On install
//      it reads /up-build.json (HD-1) and keeps each file only if its bytes
//      hash to what the list publishes, so the cache holds exactly the build
//      CI hashed. A new build is a new worker (the build stamps BUILD below),
//      a new cache, and the old ones deleted.
//   2. One copy of the app's page per workspace: the page at /w/{workspace},
//      as the server sent it, headers included. The app is the same page at
//      every address under a workspace and takes its view from the address,
//      so one copy opens any of them; no chat's address, and so nobody's id,
//      is ever written here. Pages are always asked of the network first and
//      never changed; only when the network fails is the kept copy answered.
//      Its Content-Security-Policy header names the nonce its inline scripts
//      carry, so the policy holds exactly as it was served.
//
//   3. In "up-words", written by the page and only read here: the words of the
//      notifications below, when the app is not in English (up-reach RC-2).
//
// Never kept: anything from another origin (the API edge is another origin;
// this worker does not touch those requests at all), anything that is not a
// GET, /up-build.json itself, the pages' data requests, and any answer that
// is not a plain 200.
//
// One hand-written file, no build step, no imports. The native apps carry
// their whole bundle on the device and are left alone (see NATIVE).

const ICON = "/icons/icon-192.png";
const CALL_TAG = "up-call";

// Replaced by scripts/build-hashes.mjs with a value that changes whenever any
// served file does. "dev" in a build that did not go through it.
const BUILD = "dev";

const STATIC_CACHE = `up-static-${BUILD}`;
const PAGE_CACHE = `up-pages-${BUILD}`;
const OURS = /^up-(static|pages)-/;
/** How many workspaces' pages are kept. */
const MAX_PAGES = 8;
const PRECACHE_AT_ONCE = 6;

// Capacitor serves the native bundle from the device (https://localhost on
// Android, capacitor://localhost on iOS): nothing to add there.
const NATIVE = self.location.protocol === "capacitor:" || self.location.origin === "https://localhost";

// A precaution, pending proof either way: in Firefox a page opened by a
// reload was seen to stop while its crypto worker's script and module, both
// files this worker answers, were never delivered. Nothing shows this worker
// is the cause and nothing clears it, so in Firefox it keeps nothing and
// registers no fetch handler at all (push still works; the app opens from the
// network as it did before there was a worker). No capability separates the
// engines here, so this goes by the engine's own name: Gecko says "Gecko/"
// followed by a date or version, where the others say "like Gecko".
const GECKO = /\bGecko\/\d/.test((self.navigator && self.navigator.userAgent) || "");
/** Where this worker keeps and answers nothing. */
const HANDS_OFF = NATIVE || GECKO;

/** The build's own static files: named by content hash, or part of the installed app. */
function isStaticPath(pathname) {
  return (
    pathname.startsWith("/_next/static/") ||
    pathname.startsWith("/icons/") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/favicon.ico"
  );
}

/** The messenger's pages: the entry and everything under a workspace. Never sign-in, never the admin console. */
function isAppPage(pathname) {
  return pathname === "/" || pathname === "/w" || pathname.startsWith("/w/");
}

function hex(buffer) {
  return Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sha256(bytes) {
  return hex(await crypto.subtle.digest("SHA-256", bytes));
}

/** The digest over a build list, computed the way scripts/build-hashes.mjs computes it. */
async function listDigest(files) {
  const lines = Object.keys(files)
    .sort()
    .map((file) => `${files[file]}  ${file}`);
  return sha256(new TextEncoder().encode(`${lines.join("\n")}\n`));
}

/**
 * Keep the build's static files, each checked against the published list.
 * Quietly does nothing where there is no list (a local build), or when the
 * list does not match its own digest. A file whose bytes do not match is not
 * kept. Returns how many were kept.
 */
async function precache() {
  const response = await fetch("/up-build.json", { cache: "no-store" });
  if (!response.ok) return 0;
  const manifest = await response.json();
  if (!manifest || manifest.format !== "up-build/v1" || !manifest.files || typeof manifest.files !== "object") return 0;
  if ((await listDigest(manifest.files)) !== manifest.digest) return 0;
  const cache = await caches.open(STATIC_CACHE);
  const wanted = Object.keys(manifest.files).filter(isStaticPath);
  let kept = 0;
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const path = wanted[next++];
      try {
        if (await cache.match(path)) {
          kept += 1;
          continue;
        }
        const fetched = await fetch(path, { cache: "no-cache" });
        if (!fetched.ok || fetched.status !== 200) continue;
        const bytes = await fetched.arrayBuffer();
        if ((await sha256(bytes)) !== manifest.files[path]) continue;
        const headers = new Headers();
        const type = fetched.headers.get("content-type");
        if (type) headers.set("content-type", type);
        await cache.put(path, new Response(bytes, { status: 200, headers }));
        kept += 1;
      } catch {
        // Not reachable now: it is kept when the page first asks for it.
      }
    }
  };
  await Promise.all(Array.from({ length: PRECACHE_AT_ONCE }, worker));
  return kept;
}

/**
 * What is answered when a request this worker took cannot be met: the network
 * failed (or the page let go of the request) and nothing is kept. A plain
 * failed answer, never a rejection: a worker that rejects makes the browser
 * report the worker as broken (Firefox logs it as an error of the page, and
 * shows "Corrupted Content" for a navigation) where the truth is only that
 * there is no network.
 */
function unreachable() {
  return new Response("Up could not be reached, and this device has no copy of what was asked for.", {
    status: 504,
    statusText: "No network",
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/**
 * A static file: from the build's cache; otherwise the network, and kept for
 * next time. The answer is not held back while it is being kept, and a cache
 * that cannot be read is the same as an empty one.
 */
async function staticFile(event) {
  const request = event.request;
  let cache = null;
  try {
    cache = await caches.open(STATIC_CACHE);
    const kept = await cache.match(request, { ignoreVary: true });
    if (kept) return kept;
  } catch {
    cache = null;
  }
  let response;
  try {
    response = await fetch(request);
  } catch {
    return unreachable();
  }
  if (cache && response.status === 200 && response.type === "basic") {
    const copy = response.clone();
    event.waitUntil(cache.put(request, copy).catch(() => undefined));
  }
  return response;
}

/** `/w/{workspace}` for an address under a workspace; null for any other. */
function workspaceRoot(pathname) {
  const parts = pathname.split("/");
  return parts[1] === "w" && parts[2] ? `/w/${parts[2]}` : null;
}

function plainPage(response) {
  const html = (response.headers.get("content-type") || "").includes("text/html");
  return response.status === 200 && response.type === "basic" && !response.redirected && html;
}

async function keepPage(root, response) {
  const cache = await caches.open(PAGE_CACHE);
  const key = `${self.location.origin}${root}`;
  await cache.delete(key);
  await cache.put(key, response);
  const keys = await cache.keys();
  // Oldest first: forget what is beyond the limit.
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_PAGES))) await cache.delete(old);
}

/** Keep the page of the workspace `pathname` is under, unless it is kept already. */
async function keepWorkspacePage(pathname) {
  const root = workspaceRoot(pathname);
  if (!root) return;
  const cache = await caches.open(PAGE_CACHE);
  if (await cache.match(`${self.location.origin}${root}`, { ignoreVary: true })) return;
  const response = await fetch(root, { headers: { accept: "text/html" }, cache: "no-store" });
  if (plainPage(response)) await keepPage(root, response);
}

/** The kept copy for an address: its workspace's page. The entry address is sent on to the workspace last kept. */
async function keptPage(url) {
  const cache = await caches.open(PAGE_CACHE);
  const root = workspaceRoot(url.pathname);
  if (root) return cache.match(`${url.origin}${root}`, { ignoreVary: true });
  const keys = await cache.keys();
  const last = keys[keys.length - 1];
  return last ? Response.redirect(last.url, 302) : undefined;
}

/**
 * A page: the network, always. The kept copy is answered only when the network
 * cannot be reached, and the page from the network is handed on at once: it is
 * kept in the background, never waited for.
 */
async function page(event, url) {
  let response;
  try {
    response = await fetch(event.request);
  } catch {
    const kept = await keptPage(url).catch(() => undefined);
    return kept || unreachable();
  }
  try {
    const root = workspaceRoot(url.pathname);
    if (root && plainPage(response)) {
      if (url.pathname === root && url.search === "") event.waitUntil(keepPage(root, response.clone()).catch(() => undefined));
      else event.waitUntil(keepWorkspacePage(url.pathname).catch(() => undefined));
    }
  } catch {
    // Keeping a copy is a convenience; the page itself is what was asked for.
  }
  return response;
}

self.addEventListener("install", (event) => {
  // The files are kept in the background of the first visit; a failure here never blocks the worker.
  if (!HANDS_OFF) event.waitUntil(precache().catch(() => 0));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      // A new build replaces what the last one kept.
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => OURS.test(name) && name !== STATIC_CACHE && name !== PAGE_CACHE).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

// Set by the panic wipe (the page's "up-forget"): from then on this worker keeps and answers nothing.
let forgotten = false;

function onFetch(event) {
  if (forgotten) return;
  const request = event.request;
  if (request.method !== "GET") return;
  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }
  // The API edge and everything else that is not this origin: not this worker's business.
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    if (isAppPage(url.pathname)) event.respondWith(page(event, url));
    return;
  }
  if (isStaticPath(url.pathname)) event.respondWith(staticFile(event));
  // Everything else (the pages' data requests, /up-build.json, /sw.js): the network, untouched.
}

// Not registered where the worker is hands-off: a worker with no fetch handler is never asked.
if (!HANDS_OFF) self.addEventListener("fetch", onFetch);

/** A build with no published list (a local one): keep the static files the page says it loaded. */
async function keepFiles(paths) {
  const cache = await caches.open(STATIC_CACHE);
  for (const path of paths.slice(0, 400)) {
    try {
      const url = new URL(String(path), self.location.origin);
      if (url.origin !== self.location.origin || !isStaticPath(url.pathname)) continue;
      if (await cache.match(url.href, { ignoreVary: true })) continue;
      const response = await fetch(url.href);
      if (response.status === 200 && response.type === "basic") await cache.put(url.href, response);
    } catch {
      // Kept when it is next asked for.
    }
  }
}

// The page that installed this worker loaded before it was in control: it says what to keep.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (NATIVE || !data || typeof data !== "object") return;
  if (event.origin && event.origin !== self.location.origin) return;
  if (data.type === "up-forget") {
    forgotten = true;
    event.waitUntil(
      caches.keys().then((names) => Promise.all(names.filter((name) => OURS.test(name)).map((name) => caches.delete(name)))),
    );
    return;
  }
  if (forgotten || GECKO) return;
  if (data.type === "up-keep-page" && typeof data.path === "string") {
    // Only a path of this origin, and only its workspace is read from it: never a query or a fragment
    // (an invitation's secret travels after the #).
    if (!data.path.startsWith("/") || data.path.startsWith("//")) return;
    let asked;
    try {
      asked = new URL(data.path, self.location.origin);
    } catch {
      return;
    }
    if (asked.origin !== self.location.origin) return;
    event.waitUntil(keepWorkspacePage(asked.pathname).catch(() => undefined));
  } else if (data.type === "up-keep-files" && Array.isArray(data.paths) && BUILD === "dev") {
    // A deployed build keeps its files from the published list, each one checked.
    event.waitUntil(keepFiles(data.paths));
  }
});

/** The notifications' words, as the page left them in the app's language (src/lib/i18n/worker-words.ts), or English. */
async function notificationWords() {
  const words = { wakeUp: "You may have new messages", incomingCall: "Incoming call", accept: "Accept", decline: "Decline" };
  try {
    const kept = await caches.match("/up-words.json", { cacheName: "up-words" });
    const said = kept ? await kept.json() : {};
    for (const key of Object.keys(words)) if (said && typeof said[key] === "string" && said[key]) words[key] = said[key];
  } catch {
    // English, then.
  }
  return words;
}

function isCallPush(event) {
  if (!event.data) return false;
  try {
    const data = event.data.json();
    return Boolean(data) && data.up === "call";
  } catch {
    return false;
  }
}

async function windows() {
  return self.clients.matchAll({ type: "window", includeUncontrolled: true });
}

async function closeCallNotifications() {
  // Not every engine lets a worker list its notifications; where it cannot, the call's own stays until dismissed.
  if (typeof self.registration.getNotifications !== "function") return;
  try {
    const showing = await self.registration.getNotifications({ tag: CALL_TAG });
    for (const notification of showing) notification.close();
  } catch {
    // Nothing to take down that this worker can reach.
  }
}

self.addEventListener("push", (event) => {
  const call = isCallPush(event);
  event.waitUntil(
    (async () => {
      const clients = await windows();
      const hasFocusedClient = clients.some((client) => client.focused && client.visibilityState === "visible");

      if (call) {
        // An open, visible page rings by itself.
        if (hasFocusedClient) return;
        const words = await notificationWords();
        await self.registration.showNotification("Up", {
          body: words.incomingCall,
          tag: CALL_TAG,
          renotify: true,
          requireInteraction: true,
          icon: ICON,
          badge: ICON,
          actions: [
            { action: "accept", title: words.accept },
            { action: "decline", title: words.decline },
          ],
          data: { url: "/", call: true },
        });
        return;
      }

      // Whatever follows a call push (the hang-up of a call nobody took, or
      // anything else) means it is no longer ringing: the call notification goes.
      await closeCallNotifications();
      if (hasFocusedClient) return;

      // The installed app's icon (up-flow FL-7): a push cannot say how many, so a dot. The app
      // writes the real count over it when it opens.
      if (self.navigator && typeof self.navigator.setAppBadge === "function") {
        await self.navigator.setAppBadge().catch(() => undefined);
      }

      await self.registration.showNotification("Up", {
        body: (await notificationWords()).wakeUp,
        tag: "up-wakeup",
        renotify: true,
        icon: ICON,
        badge: ICON,
        data: { url: "/" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  const targetUrl = data.url || "/";
  // For a call: the button pressed, or "accept" nothing — pressing the notification itself just opens Up, which rings.
  const action = data.call && (event.action === "accept" || event.action === "decline") ? event.action : null;
  event.waitUntil(
    (async () => {
      const clients = await windows();
      if (action === "decline") {
        // Only an open page can decline (the answer is an encrypted message). With none, the call rings out.
        for (const client of clients) client.postMessage({ type: "up-call", action: "decline" });
        return;
      }
      for (const client of clients) {
        if ("focus" in client) {
          if (action) client.postMessage({ type: "up-call", action });
          await client.focus();
          return;
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(action ? `${targetUrl}?call=${action}` : targetUrl);
      }
    })(),
  );
});
