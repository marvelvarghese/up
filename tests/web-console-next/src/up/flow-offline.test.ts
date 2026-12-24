/**
 * up-flow FL-6: the web app opens with no network.
 *
 * The service worker itself (public/sw.js) runs here against a made-up
 * browser: a cache, a network that can be cut, and the events a browser
 * sends a worker. Then the pieces around it: the build's stamp, what the
 * page tells the worker, the shell's view from the address, and what is
 * remembered for a start with no network.
 */
import { createHash, webcrypto } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { loadedStaticPaths, offlineLinkHref, pathSegments } from "@web-console-next/lib/up/flow/offline-shell";
import { forgetRemembered, recall, remember, withRemembered } from "@web-console-next/lib/up/flow/remembered";
// @ts-expect-error -- a plain .mjs build script, no types
import { stampServiceWorker, writeBuildHashes } from "../../../../apps/web-console-next/scripts/build-hashes.mjs";

const SW = path.resolve(process.cwd(), "../../apps/web-console-next/public/sw.js");
const ORIGIN = "https://up.example";
const API = "https://api.example";

const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0";
const FIREFOX_ANDROID = "Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0";

const sha256 = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

class FakeCache {
  readonly entries = new Map<string, Response>();
  private key(target: string | { url: string }): string {
    return new URL(typeof target === "string" ? target : target.url, ORIGIN).href;
  }
  async match(target: string | { url: string }): Promise<Response | undefined> {
    return this.entries.get(this.key(target))?.clone();
  }
  async put(target: string | { url: string }, response: Response): Promise<void> {
    const key = this.key(target);
    this.entries.delete(key);
    this.entries.set(key, response);
  }
  async delete(target: string | { url: string }): Promise<boolean> {
    return this.entries.delete(this.key(target));
  }
  async keys(): Promise<{ url: string }[]> {
    return [...this.entries.keys()].map((url) => ({ url }));
  }
}

class FakeCaches {
  readonly all = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    if (!this.all.has(name)) this.all.set(name, new FakeCache());
    return this.all.get(name)!;
  }
  async match(target: string | { url: string }, options: { cacheName: string }): Promise<Response | undefined> {
    return this.all.get(options.cacheName)?.match(target);
  }
  async keys(): Promise<string[]> {
    return [...this.all.keys()];
  }
  async delete(name: string): Promise<boolean> {
    return this.all.delete(name);
  }
}

interface Served {
  body: string;
  type?: string;
  status?: number;
  headers?: Record<string, string>;
  redirected?: boolean;
}

/** A browser as a worker sees it. `site` is what the origin serves; `online` false fails every request. */
function browser(options: { source?: string; origin?: string; protocol?: string; caches?: FakeCaches; userAgent?: string } = {}) {
  const origin = options.origin ?? ORIGIN;
  const site = new Map<string, Served>();
  const asked: string[] = [];
  const state = { online: true };
  const caches = options.caches ?? new FakeCaches();
  const listeners = new Map<string, (event: unknown) => void>();
  const waits: Promise<unknown>[] = [];

  const fetch = async (target: string | { url: string }): Promise<Response> => {
    const url = new URL(typeof target === "string" ? target : target.url, origin);
    asked.push(url.href);
    if (!state.online) throw new TypeError("Failed to fetch");
    const served = url.origin === origin ? site.get(url.pathname) : undefined;
    const response = new Response(served?.body ?? "not found", {
      status: served ? (served.status ?? 200) : 404,
      headers: { "content-type": served?.type ?? "text/plain", ...(served?.headers ?? {}) },
    });
    Object.defineProperty(response, "type", { value: "basic" });
    Object.defineProperty(response, "redirected", { value: served?.redirected ?? false });
    const clone = response.clone.bind(response);
    response.clone = () => {
      const copy = clone();
      Object.defineProperty(copy, "type", { value: "basic" });
      Object.defineProperty(copy, "redirected", { value: served?.redirected ?? false });
      return copy;
    };
    return response;
  };

  const self = {
    location: { origin, protocol: options.protocol ?? "https:" },
    navigator: { userAgent: options.userAgent ?? CHROME },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined, matchAll: async () => [] },
    registration: { showNotification: async (_title: string, _options: { body: string; actions?: { title: string }[] }): Promise<void> => undefined },
  };
  const source = options.source ?? fs.readFileSync(SW, "utf8");
  new Function("self", "caches", "fetch", "crypto", source)(self, caches, fetch, webcrypto);

  const settle = async () => {
    while (waits.length > 0) await waits.shift();
  };
  const lifecycle = async (type: "install" | "activate") => {
    listeners.get(type)?.({ waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await settle();
  };
  /** A request as the page makes it. Returns the worker's answer, or "untouched" when the worker leaves it to the browser. */
  const request = async (target: string, init: { method?: string; navigate?: boolean } = {}): Promise<Response | "untouched" | "failed"> => {
    let answer: Promise<Response> | null = null;
    listeners.get("fetch")?.({
      request: { url: new URL(target, origin).href, method: init.method ?? "GET", mode: init.navigate ? "navigate" : "cors" },
      respondWith: (promise: Promise<Response>) => {
        answer = promise;
      },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
    if (!answer) return "untouched";
    try {
      const response = await (answer as Promise<Response>);
      await settle();
      return response;
    } catch {
      return "failed";
    }
  };
  /** The worker's answer alone, as the page gets it: before anything the worker is still doing in the background. */
  const answer = async (target: string): Promise<Response | null> => {
    let answered: Promise<Response> | null = null;
    listeners.get("fetch")?.({
      request: { url: new URL(target, origin).href, method: "GET", mode: "cors" },
      respondWith: (promise: Promise<Response>) => {
        answered = promise;
      },
      waitUntil: (promise: Promise<unknown>) => waits.push(promise),
    });
    return answered ? await (answered as Promise<Response>) : null;
  };
  const message = async (data: unknown, from = origin) => {
    listeners.get("message")?.({ data, origin: from, waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
    await settle();
  };
  return { site, asked, state, caches, lifecycle, request, answer, settle, message, listeners, self };
}

/** The status of the worker's answer; "failed" when the worker rejected, which it must never do. */
async function status(answer: Promise<Response | "untouched" | "failed">): Promise<number | "untouched" | "failed"> {
  const got = await answer;
  return typeof got === "string" ? got : got.status;
}

/** A published build list for `files`, as scripts/build-hashes.mjs writes it. */
function publish(site: Map<string, Served>, files: Record<string, string>, overrides: { digest?: string } = {}) {
  const hashes: Record<string, string> = {};
  for (const [file, body] of Object.entries(files)) {
    hashes[file] = sha256(body);
    site.set(file, { body, type: file.endsWith(".js") ? "application/javascript" : "application/octet-stream" });
  }
  const lines = Object.keys(hashes)
    .sort()
    .map((file) => `${hashes[file]}  ${file}`);
  const digest = overrides.digest ?? sha256(`${lines.join("\n")}\n`);
  site.set("/up-build.json", { body: JSON.stringify({ format: "up-build/v1", commit: null, digest, files: hashes }), type: "application/json" });
  return hashes;
}

const PAGE: Served = {
  body: '<html><script nonce="abc123">boot()</script></html>',
  type: "text/html; charset=utf-8",
  headers: { "content-security-policy": "script-src 'self' 'nonce-abc123' 'strict-dynamic'" },
};

const keptIn = (caches: FakeCaches, prefix: string) =>
  [...caches.all.entries()].filter(([name]) => name.startsWith(prefix)).flatMap(([, cache]) => [...cache.entries.keys()].map((url) => new URL(url).pathname));

describe("the service worker keeps the build's files", () => {
  const FILES = {
    "/_next/static/chunks/app.js": "console.log('app')",
    "/_next/static/chunks/worker.js": "console.log('worker')",
    "/_next/static/media/libsignal.wasm": "\0asm",
    "/icons/icon-192.png": "png",
    "/sw.js": "the worker",
    "/login.html": "<html>sign in</html>",
  };

  it("on install: every static file in the published list, each checked against its hash", async () => {
    const b = browser();
    publish(b.site, FILES);
    await b.lifecycle("install");
    expect(keptIn(b.caches, "up-static-").sort()).toEqual([
      "/_next/static/chunks/app.js",
      "/_next/static/chunks/worker.js",
      "/_next/static/media/libsignal.wasm",
      "/icons/icon-192.png",
    ]);
    // Nothing but this origin was asked.
    expect(b.asked.every((url) => url.startsWith(`${ORIGIN}/`))).toBe(true);
  });

  it("a file whose bytes are not what the list says is not kept", async () => {
    const b = browser();
    publish(b.site, FILES);
    b.site.set("/_next/static/chunks/app.js", { body: "console.log('someone else')", type: "application/javascript" });
    await b.lifecycle("install");
    expect(keptIn(b.caches, "up-static-")).not.toContain("/_next/static/chunks/app.js");
    expect(keptIn(b.caches, "up-static-")).toContain("/_next/static/chunks/worker.js");
  });

  it("a list that does not match its own digest keeps nothing", async () => {
    const b = browser();
    publish(b.site, FILES, { digest: "0".repeat(64) });
    await b.lifecycle("install");
    expect(keptIn(b.caches, "up-static-")).toEqual([]);
  });

  it("no list, or no network: install still succeeds and keeps nothing", async () => {
    const none = browser();
    await none.lifecycle("install");
    expect(keptIn(none.caches, "up-static-")).toEqual([]);
    const cut = browser();
    cut.state.online = false;
    await cut.lifecycle("install");
    expect(keptIn(cut.caches, "up-static-")).toEqual([]);
  });

  it("answers a kept file with no network, and keeps one it had not seen the first time it is asked for", async () => {
    const b = browser();
    publish(b.site, FILES);
    await b.lifecycle("install");
    b.site.set("/_next/static/chunks/late.js", { body: "late", type: "application/javascript" });
    const first = await b.request("/_next/static/chunks/late.js");
    expect(first !== "untouched" && first !== "failed" && (await first.text())).toBe("late");
    b.state.online = false;
    for (const [file, body] of [
      ["/_next/static/chunks/app.js", FILES["/_next/static/chunks/app.js"]],
      ["/_next/static/chunks/late.js", "late"],
    ] as const) {
      const answer = await b.request(file);
      expect(answer !== "untouched" && answer !== "failed" && (await answer.text())).toBe(body);
    }
    // One it never had: a plain failed answer. The worker itself never rejects.
    expect(await status(b.request("/_next/static/chunks/never.js"))).toBe(504);
  });

  it("never rejects: a cache that cannot be opened, read or written is an empty one, and the network answers", async () => {
    for (const broken of ["open", "match", "put"] as const) {
      const caches = new FakeCaches();
      const b = browser({ caches });
      publish(b.site, FILES);
      if (broken === "open") {
        caches.open = async () => {
          throw new DOMException("The operation is insecure.", "SecurityError");
        };
      } else {
        const open = caches.open.bind(caches);
        caches.open = async (name: string) => {
          const cache = await open(name);
          cache[broken] = async () => {
            throw new DOMException("QuotaExceededError", "QuotaExceededError");
          };
          return cache;
        };
      }
      const answer = await b.request("/icons/icon-192.png");
      expect(answer).not.toBe("failed");
      expect(answer !== "untouched" && answer !== "failed" && (await answer.text())).toBe(FILES["/icons/icon-192.png"]);
      // And with no network either: a failed answer, still not a rejection.
      b.state.online = false;
      expect(await status(b.request("/icons/icon-192.png"))).toBe(504);
      expect(await status(b.request("/w/acme", { navigate: true }))).toBe(504);
    }
  });

  it("hands a file on without waiting for it to be kept", async () => {
    const caches = new FakeCaches();
    const b = browser({ caches });
    b.site.set("/icons/apple-touch-icon.png", { body: "icon", type: "image/png" });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const open = caches.open.bind(caches);
    caches.open = async (name: string) => {
      const cache = await open(name);
      const put = cache.put.bind(cache);
      cache.put = async (target, response) => {
        await held;
        return put(target, response);
      };
      return cache;
    };
    const answered = await b.answer("/icons/apple-touch-icon.png");
    expect(await answered?.text()).toBe("icon");
    release();
    await b.settle();
    b.state.online = false;
    const kept = await b.request("/icons/apple-touch-icon.png");
    expect(kept !== "untouched" && kept !== "failed" && (await kept.text())).toBe("icon");
  });

  it("a new build is a new cache, and the old build's caches are deleted", async () => {
    const source = fs.readFileSync(SW, "utf8");
    const caches = new FakeCaches();
    const old = browser({ caches, source: source.replace('const BUILD = "dev";', 'const BUILD = "aaaa";') });
    publish(old.site, FILES);
    await old.lifecycle("install");
    old.site.set("/w/acme", PAGE);
    await old.request("/w/acme", { navigate: true });
    (await caches.open("someone-elses-cache")).entries.set(`${ORIGIN}/x`, new Response("x"));
    expect((await caches.keys()).sort()).toEqual(["someone-elses-cache", "up-pages-aaaa", "up-static-aaaa"]);

    const next = browser({ caches, source: source.replace('const BUILD = "dev";', 'const BUILD = "bbbb";') });
    publish(next.site, { ...FILES, "/_next/static/chunks/app.js": "console.log('app v2')" });
    await next.lifecycle("install");
    await next.lifecycle("activate");
    expect((await caches.keys()).sort()).toEqual(["someone-elses-cache", "up-static-bbbb"]);
    next.state.online = false;
    const answer = await next.request("/_next/static/chunks/app.js");
    expect(answer !== "untouched" && answer !== "failed" && (await answer.text())).toBe("console.log('app v2')");
  });
});

describe("the service worker and the app's pages", () => {
  it("asks the network first, always, and answers what the network answered", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    const first = await b.request("/w/acme", { navigate: true });
    expect(first !== "untouched" && first !== "failed" && (await first.text())).toBe(PAGE.body);
    b.site.set("/w/acme", { ...PAGE, body: "<html>newer</html>" });
    const second = await b.request("/w/acme", { navigate: true });
    expect(second !== "untouched" && second !== "failed" && (await second.text())).toBe("<html>newer</html>");
  });

  const CHAT: Served = { ...PAGE, body: "<html>the same app, asked for at a chat's address</html>" };

  it("keeps one copy per workspace, the workspace's own page, and never a chat's address", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    b.site.set("/w/acme/c/usr_1", CHAT);
    const answer = await b.request("/w/acme/c/usr_1", { navigate: true });
    // What the network answered is what the page gets.
    expect(answer !== "untouched" && answer !== "failed" && (await answer.text())).toBe(CHAT.body);
    await b.request("/w/acme/c/usr_2", { navigate: true });
    await b.request("/w/acme/settings/privacy", { navigate: true });
    expect(keptIn(b.caches, "up-pages-")).toEqual(["/w/acme"]);
    const everything = [...b.caches.all.values()].flatMap((cache) => [...cache.entries.keys()]).join(" ");
    expect(everything).not.toContain("usr_");
    // The workspace's page was asked for once, not at every visit.
    expect(b.asked.filter((url) => url === `${ORIGIN}/w/acme`)).toHaveLength(1);
  });

  it("with no network, answers the kept copy exactly as served: same body, same policy header, same nonce", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    await b.request("/w/acme", { navigate: true });
    b.state.online = false;
    for (const address of ["/w/acme", "/w/acme/c/usr_1", "/w/acme/c/usr_2", "/w/acme/settings"]) {
      const answer = await b.request(address, { navigate: true });
      expect(answer).not.toBe("failed");
      if (answer === "untouched" || answer === "failed") return;
      expect(await answer.text()).toBe(PAGE.body);
      expect(answer.headers.get("content-security-policy")).toBe(PAGE.headers!["content-security-policy"]);
      expect(answer.headers.get("content-security-policy")).toContain("'nonce-abc123'");
    }
  });

  it("with no network, the entry address is sent to the workspace last kept; another workspace gets nothing", async () => {
    const b = browser();
    b.site.set("/w/first", PAGE);
    b.site.set("/w/acme", PAGE);
    await b.request("/w/first", { navigate: true });
    await b.request("/w/acme", { navigate: true });
    b.state.online = false;
    const entry = await b.request("/", { navigate: true });
    expect(entry !== "untouched" && entry !== "failed" && entry.status).toBe(302);
    expect(entry !== "untouched" && entry !== "failed" && entry.headers.get("location")).toBe(`${ORIGIN}/w/acme`);
    expect(await status(b.request("/w/other", { navigate: true }))).toBe(504);
    expect(await status(b.request("/w/other/c/usr_1", { navigate: true }))).toBe(504);
  });

  it("with nothing kept, no network is no network", async () => {
    const b = browser();
    b.state.online = false;
    expect(await status(b.request("/w/acme", { navigate: true }))).toBe(504);
    expect(await status(b.request("/", { navigate: true }))).toBe(504);
  });

  it("keeps only a plain page: not an error, not a redirect's landing, not something that is not a page", async () => {
    const b = browser();
    b.site.set("/w/gone", { ...PAGE, status: 404 });
    b.site.set("/w/moved", { ...PAGE, redirected: true });
    b.site.set("/w/json", { body: "{}", type: "application/json" });
    await b.request("/w/gone", { navigate: true });
    await b.request("/w/moved", { navigate: true });
    await b.request("/w/json", { navigate: true });
    await b.request("/w/gone/c/usr_1", { navigate: true });
    expect(keptIn(b.caches, "up-pages-")).toEqual([]);
  });

  it("an address with a query is never what is kept: the plain workspace page is asked for instead", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    await b.request("/w/acme?code=123456", { navigate: true });
    expect(keptIn(b.caches, "up-pages-")).toEqual(["/w/acme"]);
    expect([...(await b.caches.open("up-pages-dev")).entries.keys()]).toEqual([`${ORIGIN}/w/acme`]);
    expect(b.asked).toEqual([`${ORIGIN}/w/acme?code=123456`, `${ORIGIN}/w/acme`]);
  });

  it("an invitation's secret is in the address's fragment and is never kept: not in a key, not asked of the network again", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    b.site.set("/join", PAGE);
    // A group invite opens the workspace with its token after the #; a workspace invite opens /join the same way.
    await b.request("/w/acme#group=cnv_1&token=SECRET-ONE", { navigate: true });
    await b.request("/w/acme/c/cnv_1#group=cnv_1&token=SECRET-TWO", { navigate: true });
    expect(await b.request("/join#org=org_1&token=SECRET-THREE", { navigate: true })).toBe("untouched");
    await b.message({ type: "up-keep-page", path: "/w/acme#group=cnv_1&token=SECRET-FOUR" });
    const keys = [...b.caches.all.values()].flatMap((cache) => [...cache.entries.keys()]);
    expect(keys).toEqual([`${ORIGIN}/w/acme`]);
    expect(keys.join(" ")).not.toContain("SECRET");
    // With no network, the join page is not something this worker answers, and a link with a token still opens the app.
    b.state.online = false;
    expect(await b.request("/join#org=org_1&token=SECRET-THREE", { navigate: true })).toBe("untouched");
    const offline = await b.request("/w/acme#group=cnv_1&token=SECRET-ONE", { navigate: true });
    expect(offline !== "untouched" && offline !== "failed" && (await offline.text())).toBe(PAGE.body);
  });

  it("the page that installed the worker says where it is, and its workspace's page is kept; a page elsewhere, or a stranger's message, is not", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    b.site.set("/login", PAGE);
    await b.message({ type: "up-keep-page", path: "/login" });
    await b.message({ type: "up-keep-page", path: "https://evil.example/w/acme" });
    await b.message({ type: "up-keep-page", path: "//evil.example/w/acme" });
    await b.message({ type: "up-keep-page", path: "/w/acme" }, "https://evil.example");
    expect(keptIn(b.caches, "up-pages-")).toEqual([]);
    expect(b.asked).toEqual([]);
    await b.message({ type: "up-keep-page", path: "/w/acme/c/usr_1" });
    expect(keptIn(b.caches, "up-pages-")).toEqual(["/w/acme"]);
    expect(b.asked).toEqual([`${ORIGIN}/w/acme`]);
  });

  it("a local build keeps the files the page says it loaded; a deployed build takes them only from its checked list", async () => {
    const local = browser();
    local.site.set("/_next/static/chunks/app.js", { body: "app" });
    local.site.set("/secret.txt", { body: "no" });
    await local.message({ type: "up-keep-files", paths: ["/_next/static/chunks/app.js", "/secret.txt", `${API}/v1/x`] });
    expect(keptIn(local.caches, "up-static-")).toEqual(["/_next/static/chunks/app.js"]);

    const source = fs.readFileSync(SW, "utf8").replace('const BUILD = "dev";', 'const BUILD = "cccc";');
    const deployed = browser({ source });
    deployed.site.set("/_next/static/chunks/app.js", { body: "app" });
    await deployed.message({ type: "up-keep-files", paths: ["/_next/static/chunks/app.js"] });
    expect(keptIn(deployed.caches, "up-static-")).toEqual([]);
  });
});

describe("what the service worker never touches", () => {
  it("the API edge, any other origin, anything that is not a GET, the build list, data requests, sign-in", async () => {
    const b = browser();
    b.site.set("/login", PAGE);
    b.site.set("/up-build.json", { body: "{}", type: "application/json" });
    expect(await b.request(`${API}/v1/organizations`)).toBe("untouched");
    expect(await b.request(`${API}/v1/organizations/org_1/conversations/cnv_1/messages`, { method: "POST" })).toBe("untouched");
    expect(await b.request("https://cdn.example/_next/static/chunks/app.js")).toBe("untouched");
    expect(await b.request("/_next/static/chunks/app.js", { method: "POST" })).toBe("untouched");
    expect(await b.request("/up-build.json")).toBe("untouched");
    expect(await b.request("/sw.js")).toBe("untouched");
    expect(await b.request("/w/acme?_rsc=1abc")).toBe("untouched");
    expect(await b.request("/login", { navigate: true })).toBe("untouched");
    expect(await b.request("/admin/users", { navigate: true })).toBe("untouched");
    expect(b.asked).toEqual([]);
    expect(await b.caches.keys()).toEqual([]);
  });

  it("the native apps: the worker does nothing there", async () => {
    for (const where of [
      { origin: "https://localhost", protocol: "https:" },
      { origin: "capacitor://localhost", protocol: "capacitor:" },
    ]) {
      const b = browser(where);
      publish(b.site, { "/_next/static/chunks/app.js": "app" });
      await b.lifecycle("install");
      expect(await b.request("/_next/static/chunks/app.js")).toBe("untouched");
      expect(await b.request("/w/acme", { navigate: true })).toBe("untouched");
      await b.message({ type: "up-keep-page", path: "/w/acme" }, where.origin);
      expect(b.asked).toEqual([]);
      expect(await b.caches.keys()).toEqual([]);
    }
  });

  it("Firefox, as a precaution: no fetch handler is registered, nothing is kept, and a push still wakes it", async () => {
    for (const userAgent of [FIREFOX, FIREFOX_ANDROID]) {
      const b = browser({ userAgent });
      publish(b.site, { "/_next/static/chunks/app.js": "app" });
      b.site.set("/w/acme", PAGE);
      await b.lifecycle("install");
      await b.lifecycle("activate");
      expect(b.listeners.has("fetch")).toBe(false);
      expect(await b.request("/_next/static/chunks/app.js")).toBe("untouched");
      expect(await b.request("/w/acme", { navigate: true })).toBe("untouched");
      await b.message({ type: "up-keep-page", path: "/w/acme" });
      expect(b.asked).toEqual([]);
      expect(await b.caches.keys()).toEqual([]);
      expect(b.listeners.has("push")).toBe(true);
    }
    // The engines that only say "like Gecko" are not Firefox.
    for (const userAgent of [CHROME, SAFARI]) {
      expect(browser({ userAgent }).listeners.has("fetch")).toBe(true);
    }
  });

  it("Firefox: what an earlier build of the worker kept there is deleted, by the new build and by a panic wipe", async () => {
    const caches = new FakeCaches();
    await (await caches.open("up-static-0123456789abcdef")).put("/_next/static/chunks/app.js", new Response("old"));
    await (await caches.open("up-pages-0123456789abcdef")).put("/w/acme", new Response("old page"));
    const b = browser({ userAgent: FIREFOX, caches });
    await b.lifecycle("install");
    await b.lifecycle("activate");
    expect(await caches.keys()).toEqual([]);
    await (await caches.open("up-static-left")).put("/x", new Response("x"));
    await b.message({ type: "up-forget" });
    expect(await caches.keys()).toEqual([]);
  });

  it("after a panic wipe's word: what it kept is deleted, and it keeps and answers nothing more", async () => {
    const b = browser();
    b.site.set("/w/acme", PAGE);
    b.site.set("/_next/static/chunks/app.js", { body: "app" });
    await b.request("/w/acme", { navigate: true });
    await b.request("/_next/static/chunks/app.js");
    (await b.caches.open("thumbnails")).entries.set(`${ORIGIN}/x`, new Response("x"));
    expect((await b.caches.keys()).sort()).toEqual(["thumbnails", "up-pages-dev", "up-static-dev"]);
    await b.message({ type: "up-forget" }, "https://evil.example");
    expect((await b.caches.keys()).sort()).toEqual(["thumbnails", "up-pages-dev", "up-static-dev"]);

    await b.message({ type: "up-forget" });
    // Its own caches only: the wipe itself empties the rest.
    expect(await b.caches.keys()).toEqual(["thumbnails"]);
    expect(await b.request("/_next/static/chunks/app.js")).toBe("untouched");
    expect(await b.request("/w/acme", { navigate: true })).toBe("untouched");
    await b.message({ type: "up-keep-page", path: "/w/acme" });
    await b.message({ type: "up-keep-files", paths: ["/_next/static/chunks/app.js"] });
    expect(await b.caches.keys()).toEqual(["thumbnails"]);
  });

  it("still wakes for a push, and shows nothing a push carries", () => {
    const b = browser();
    expect(b.listeners.has("push")).toBe(true);
    expect(b.listeners.has("notificationclick")).toBe(true);
    const source = fs.readFileSync(SW, "utf8");
    expect(source).toContain('"You may have new messages"');
    // A message push has no body. Since up-calls CL-4 one push has: {"up":"call"}. The worker reads a body
    // in one place only, to answer one question (is this the call marker?), and never as text.
    expect(source.match(/event\.data\.json\(/g)).toHaveLength(1);
    expect(source).not.toMatch(/event\.data\.(text|arrayBuffer|blob|bytes)\(/);
    const reader = source.slice(source.indexOf("function isCallPush("), source.indexOf("async function windows("));
    expect(reader).toContain("event.data.json(");
    expect(reader).toMatch(/return Boolean\(data\) && data\.up === "call";/);
    // Whatever a push carried, what is shown is fixed words: every title is a literal in this file, and every body is
    // one of the words notificationWords answers with. It is given nothing, and the push is out of its reach.
    const titles = [...source.matchAll(/showNotification\(([^,]+),/g)].map((match) => match[1]!.trim());
    const bodies = [...source.matchAll(/^\s*body: (.+),$/gm)].map((match) => match[1]!.trim());
    expect(titles).toEqual(['"Up"', '"Up"']);
    expect(bodies).toEqual(["words.incomingCall", "(await notificationWords()).wakeUp"]);
    expect(source.match(/const words = await notificationWords\(\);/g)).toHaveLength(1);
    const words = source.slice(source.indexOf("async function notificationWords() {"), source.indexOf("function isCallPush("));
    expect(words).toContain('{ wakeUp: "You may have new messages", incomingCall: "Incoming call", accept: "Accept", decline: "Decline" }');
    expect(words).not.toMatch(/\bevent\b|\bpush\b|\bdata\b|fetch\(/);
    // What the page leaves for it (RC-2) is the catalogue's own sentences, with no value in any of them.
    const left = fs.readFileSync(path.resolve(path.dirname(SW), "../src/lib/i18n/worker-words.ts"), "utf8");
    const given = /const words = \{ (.*) \};/.exec(left)![1]!;
    expect(given).toMatch(/^(\w+: t\("[\w.]+"\)(, )?)+$/);
  });

  it("shows the app's language's words, or English, and never a push's own (RC-2)", async () => {
    const shown = async (kept: unknown, data: unknown) => {
      const caches = new FakeCaches();
      if (kept !== null) (await caches.open("up-words")).entries.set(`${ORIGIN}/up-words.json`, new Response(typeof kept === "string" ? kept : JSON.stringify(kept)));
      const b = browser({ caches });
      const said: string[] = [];
      b.self.registration.showNotification = async (title: string, options: { body: string; actions?: { title: string }[] }) =>
        void said.push([title, options.body, ...(options.actions ?? []).map((action) => action.title)].join(" | "));
      const waits: Promise<unknown>[] = [];
      b.listeners.get("push")!({ waitUntil: (promise: Promise<unknown>) => waits.push(promise), data: data === null ? null : { json: () => data } });
      await Promise.all(waits);
      return said;
    };
    const spanish = { wakeUp: "Puede que tengas mensajes nuevos", incomingCall: "Llamada entrante", accept: "Aceptar", decline: "Rechazar" };
    const carried = { up: "call", body: "SECRET", title: "SECRET", wakeUp: "SECRET", incomingCall: "SECRET", accept: "SECRET" };
    expect(await shown(spanish, null)).toEqual(["Up | Puede que tengas mensajes nuevos"]);
    expect(await shown(spanish, carried)).toEqual(["Up | Llamada entrante | Aceptar | Rechazar"]);
    expect(await shown(null, carried)).toEqual(["Up | Incoming call | Accept | Decline"]);
    expect(await shown(null, { ...carried, up: "message" })).toEqual(["Up | You may have new messages"]);
    // Words that cannot be read, or are not words, leave the English.
    expect(await shown("not json", null)).toEqual(["Up | You may have new messages"]);
    expect(await shown({ wakeUp: 7 }, null)).toEqual(["Up | You may have new messages"]);
  });
});

describe("the build stamps the worker", () => {
  function build(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "up-flow-build-"));
    for (const [file, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), body);
    }
    return dir;
  }
  const source = () => fs.readFileSync(SW, "utf8");
  const stampOf = (dir: string) => /^const BUILD = "([^"]*)";$/m.exec(fs.readFileSync(path.join(dir, "sw.js"), "utf8"))![1]!;

  it("with a name that changes when any served file does, and only then", () => {
    const one = build({ "sw.js": source(), "_next/static/chunks/app.js": "v1" });
    const same = build({ "sw.js": source(), "_next/static/chunks/app.js": "v1" });
    const other = build({ "sw.js": source(), "_next/static/chunks/app.js": "v2" });
    for (const dir of [one, same, other]) writeBuildHashes(dir, dir);
    expect(stampOf(one)).toMatch(/^[0-9a-f]{16}$/);
    expect(stampOf(same)).toBe(stampOf(one));
    expect(stampOf(other)).not.toBe(stampOf(one));
  });

  it("and publishes the stamped worker's own hash, so the list still describes exactly what is served", () => {
    const dir = build({ "sw.js": source(), "_next/static/chunks/app.js": "v1" });
    writeBuildHashes(dir, dir);
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "up-build.json"), "utf8")) as { digest: string; files: Record<string, string> };
    expect(manifest.files["/sw.js"]).toBe(sha256(fs.readFileSync(path.join(dir, "sw.js"))));
    const lines = Object.keys(manifest.files)
      .sort()
      .map((file) => `${manifest.files[file]}  ${file}`);
    expect(manifest.digest).toBe(sha256(`${lines.join("\n")}\n`));
    // Hashing the same directory again changes nothing.
    const before = fs.readFileSync(path.join(dir, "up-build.json"), "utf8");
    writeBuildHashes(dir, dir);
    expect(fs.readFileSync(path.join(dir, "up-build.json"), "utf8")).toBe(before);
  });

  it("leaves a build with no worker, or a worker with no stamp line, alone", () => {
    const none = build({ "_next/static/chunks/app.js": "v1" });
    expect(stampServiceWorker(none, { "/_next/static/chunks/app.js": sha256("v1") })).toBeNull();
    const plain = build({ "sw.js": "self.addEventListener('push', () => {})" });
    expect(stampServiceWorker(plain, { "/sw.js": sha256("self.addEventListener('push', () => {})") })).toBeNull();
    expect(fs.readFileSync(path.join(plain, "sw.js"), "utf8")).toBe("self.addEventListener('push', () => {})");
  });

  it("a stamped worker installs from the list that names it", async () => {
    const dir = build({ "sw.js": source(), "_next/static/chunks/app.js": "v1" });
    writeBuildHashes(dir, dir);
    const b = browser({ source: fs.readFileSync(path.join(dir, "sw.js"), "utf8") });
    b.site.set("/up-build.json", { body: fs.readFileSync(path.join(dir, "up-build.json"), "utf8"), type: "application/json" });
    b.site.set("/_next/static/chunks/app.js", { body: "v1" });
    await b.lifecycle("install");
    expect(keptIn(b.caches, `up-static-${stampOf(dir)}`)).toEqual(["/_next/static/chunks/app.js"]);
  });
});

describe("the shell with no network", () => {
  it("takes its view from the address", () => {
    expect(pathSegments("/w/acme", "acme")).toEqual([]);
    expect(pathSegments("/w/acme/", "acme")).toEqual([]);
    expect(pathSegments("/w/acme/c/usr_1", "acme")).toEqual(["c", "usr_1"]);
    expect(pathSegments("/w/acme/settings/privacy", "acme")).toEqual(["settings", "privacy"]);
    expect(pathSegments("/w/caf%C3%A9/c/usr_1", "café")).toEqual(["c", "usr_1"]);
    expect(pathSegments("/w/caf%C3%A9/c/usr_1", "caf%C3%A9")).toEqual(["c", "usr_1"]);
    // Not this workspace, or not a workspace address at all: the list.
    expect(pathSegments("/w/other/c/usr_1", "acme")).toEqual([]);
    expect(pathSegments("/", "acme")).toEqual([]);
    expect(pathSegments("/login", "acme")).toEqual([]);
  });

  const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false };
  const anchor = (href: string, extra: { target?: string; download?: boolean } = {}) => ({
    href,
    target: extra.target ?? "",
    hasAttribute: (name: string) => name === "download" && !!extra.download,
  });

  it("moves in place for a plain click on a link inside the workspace", () => {
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/acme/c/usr_1`), ORIGIN, "acme")).toBe("/w/acme/c/usr_1");
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/acme`), ORIGIN, "acme")).toBe("/w/acme");
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/acme/settings?tab=a#b`), ORIGIN, "acme")).toBe("/w/acme/settings?tab=a#b");
  });

  it("leaves every other click to the browser", () => {
    expect(offlineLinkHref(click, null, ORIGIN, "acme")).toBeNull();
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/other/c/usr_1`), ORIGIN, "acme")).toBeNull();
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/acme-two`), ORIGIN, "acme")).toBeNull();
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/login`), ORIGIN, "acme")).toBeNull();
    expect(offlineLinkHref(click, anchor("https://elsewhere.example/w/acme"), ORIGIN, "acme")).toBeNull();
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/acme`, { target: "_blank" }), ORIGIN, "acme")).toBeNull();
    expect(offlineLinkHref(click, anchor(`${ORIGIN}/w/acme`, { download: true }), ORIGIN, "acme")).toBeNull();
    for (const changed of [{ button: 1 }, { metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { defaultPrevented: true }]) {
      expect(offlineLinkHref({ ...click, ...changed }, anchor(`${ORIGIN}/w/acme`), ORIGIN, "acme")).toBeNull();
    }
  });

  it("tells the worker only about this origin's static files", () => {
    expect(
      loadedStaticPaths(
        [
          { name: `${ORIGIN}/_next/static/chunks/app.js` },
          { name: `${ORIGIN}/_next/static/chunks/app.js` },
          { name: `${ORIGIN}/icons/icon-192.png` },
          { name: `${ORIGIN}/up-build.json` },
          { name: `${API}/v1/organizations` },
          { name: "https://cdn.example/_next/static/x.js" },
          { name: "not a url" },
        ],
        ORIGIN,
      ),
    ).toEqual(["/_next/static/chunks/app.js", "/icons/icon-192.png"]);
  });
});

describe("what is remembered for a start with no network", () => {
  function storage() {
    const map = new Map<string, string>();
    return {
      map,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
      get length() {
        return map.size;
      },
      key: (index: number) => [...map.keys()][index] ?? null,
    };
  }

  it("keeps the latest answer per kind and scope, and forgets all of it on sign-out, and nothing else", () => {
    const store = storage();
    store.setItem("up.next.token", "session");
    remember("profile", "", { id: "usr_1" }, store);
    remember("people", "org_1", ["a"], store);
    remember("people", "org_2", ["b"], store);
    remember("people", "org_1", ["a", "c"], store);
    expect(recall("profile", "", store)).toEqual({ id: "usr_1" });
    expect(recall("people", "org_1", store)).toEqual(["a", "c"]);
    expect(recall("people", "org_2", store)).toEqual(["b"]);
    expect(recall("orgs", "", store)).toBeNull();
    forgetRemembered(store);
    expect(recall("profile", "", store)).toBeNull();
    expect(recall("people", "org_1", store)).toBeNull();
    expect([...store.map.keys()]).toEqual(["up.next.token"]);
  });

  it("a browser with no storage, a full one, or a damaged entry: nothing remembered, nothing thrown", () => {
    expect(recall("profile", "", null)).toBeNull();
    expect(() => remember("profile", "", {}, null)).not.toThrow();
    expect(() => forgetRemembered(null)).not.toThrow();
    const full = { ...storage(), setItem: () => { throw new Error("QuotaExceededError"); } };
    expect(() => remember("profile", "", {}, full)).not.toThrow();
    const damaged = storage();
    damaged.setItem("up.remembered.v1.profile.", "{not json");
    expect(recall("profile", "", damaged)).toBeNull();
  });

  const unreachable = { code: "network_error", message: "Failed to fetch" };
  const refused = { code: "unauthenticated", message: "Sign in again" };
  const OLD = { name: "as it was" };
  const NEW = { name: "as it is" };

  it("the server's answer always wins", () => {
    expect(withRemembered({ data: NEW, loading: false, error: null }, OLD)).toEqual({ data: NEW, loading: false, error: null, offline: false });
    expect(withRemembered({ data: NEW, loading: false, error: null }, OLD, true).data).toBe(NEW);
  });

  it("the server not reached, or not even asked because the device is offline: the remembered answer", () => {
    expect(withRemembered({ data: null, loading: false, error: unreachable }, OLD)).toEqual({ data: OLD, loading: false, error: null, offline: true });
    expect(withRemembered({ data: null, loading: false, error: null }, OLD)).toEqual({ data: OLD, loading: false, error: null, offline: true });
  });

  it("the first ask is still a wait; asking again while showing the remembered answer is not", () => {
    expect(withRemembered({ data: null, loading: true, error: null }, OLD)).toEqual({ data: null, loading: true, error: null, offline: false });
    expect(withRemembered({ data: null, loading: true, error: null }, OLD, true)).toEqual({ data: OLD, loading: false, error: null, offline: true });
  });

  it("a refusal from the server is never overruled by what is remembered", () => {
    expect(withRemembered({ data: null, loading: false, error: refused }, OLD)).toEqual({ data: null, loading: false, error: refused, offline: false });
    expect(withRemembered({ data: null, loading: false, error: refused }, OLD, true).error).toBe(refused);
  });

  it("nothing remembered: the failure is shown as it is", () => {
    expect(withRemembered({ data: null, loading: false, error: unreachable }, null)).toEqual({ data: null, loading: false, error: unreachable, offline: false });
  });
});
