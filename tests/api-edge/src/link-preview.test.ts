import { LINK_PREVIEW_LIMITS, type LinkPreviewResponse } from "@saas/contracts/link-preview";
import { isPublicAddress, isPublicHostname } from "@saas/contracts/public-url";
import worker from "@api-edge/index";
import { LinkNotAllowed, checkedUrl, dohResolver, isOwnHost, fetchLinkImage, fetchLinkPreview, parsePage, type LinkPreviewDeps } from "@api-edge/link-preview";
import { handleLinkPreviewRoute, isLinkPreviewRoute } from "@api-edge/link-preview-facade";
import { isMessagingRoute } from "@api-edge/messaging-facade";
import { isOrgRoute } from "@api-edge/org-facade";
import { RateLimiterDO } from "@api-edge/rate-limit-do";
import { __rateLimitConfigForTest, __resetRateLimitMemoryForTest } from "@api-edge/rate-limit";
import { isSoloSuppressed } from "@api-edge/solo-mode";
import type { Env } from "@api-edge/env";

// up-media MD-5: the one route where Up's servers fetch an address a person
// typed. What it must refuse, what it must cap, and that it says and keeps
// nothing about the address.

const PUBLIC_V4 = "93.184.216.34";

/** Addresses that must never be contacted, in the spellings an attacker would try. */
const REFUSED: string[] = [
  // Loopback, every way of writing 127.0.0.1.
  "http://127.0.0.1/",
  "http://127.1/",
  "http://2130706433/",
  "http://0x7f000001/",
  "http://0x7f.0.0.1/",
  "http://0177.0.0.1/",
  "http://017700000001/",
  "http://127.0.0.1.:80/",
  "http://[::1]/",
  "http://[0:0:0:0:0:0:0:1]/",
  "http://[::ffff:127.0.0.1]/",
  "http://[::ffff:7f00:1]/",
  "http://localhost/",
  "http://LOCALHOST/",
  "http://localhost./",
  "http://app.localhost/",
  // Private networks.
  "http://10.0.0.5/",
  "http://172.16.0.1/",
  "http://192.168.1.1/admin",
  "http://[fd00::1]/",
  "http://[fe80::1]/",
  "http://0.0.0.0/",
  "http://[::]/",
  // Cloud metadata.
  "http://169.254.169.254/latest/meta-data/",
  "http://[fd00:ec2::254]/latest/meta-data/",
  "http://metadata.google.internal/computeMetadata/v1/",
  "http://2852039166/",
  "http://0xa9fea9fe/",
  // Names that only mean something on the asker's network.
  "http://printer.local/",
  "http://intranet/",
  "http://wiki.corp/",
  "http://router.lan/",
  "http://nas.home.arpa/",
  "http://service.internal/",
  // Any public address literal too: a preview is of a named site.
  `http://${PUBLIC_V4}/`,
  "http://[2606:2800:220:1:248:1893:25c8:1946]/",
  // Not the web.
  "ftp://example.com/file",
  "file:///etc/passwd",
  "gopher://example.com/",
  "javascript:alert(1)",
  "data:text/html,<h1>x</h1>",
  "blob:https://example.com/abc",
  "ws://example.com/",
  // Credentials and other ports.
  "https://user:pass@example.com/",
  "https://user@example.com/",
  "https://example.com:8443/",
  "http://example.com:22/",
  "http://example.com:6379/",
  "https://example.com:25/",
  // Not addresses.
  "",
  "example.com",
  "//example.com/",
  "https://",
  "https://exa mple.com/",
  `https://example.com/${"a".repeat(LINK_PREVIEW_LIMITS.maxUrlLength)}`,
];

describe("MD-5 which addresses the edge will fetch", () => {
  it.each(REFUSED)("refuses %s", (address) => {
    expect(() => checkedUrl(address)).toThrow(LinkNotAllowed);
  });

  it.each([undefined, null, 12, {}, ["https://example.com/"]])("refuses %p", (value) => {
    expect(() => checkedUrl(value)).toThrow(LinkNotAllowed);
  });

  it("accepts a public site by name, over https or http, and drops the fragment", () => {
    expect(checkedUrl("https://example.com/a/b?c=d#section").toString()).toBe("https://example.com/a/b?c=d");
    expect(checkedUrl("http://news.example.co.uk/").toString()).toBe("http://news.example.co.uk/");
    expect(checkedUrl("https://example.com:443/").toString()).toBe("https://example.com/");
    expect(checkedUrl("https://xn--bcher-kva.example/").hostname).toBe("xn--bcher-kva.example");
  });

  it("does not fetch itself", () => {
    expect(() => checkedUrl("https://api.up.example/v1/auth/session", "api.up.example")).toThrow(LinkNotAllowed);
    expect(() => checkedUrl("https://API.UP.example/", "api.up.example")).toThrow(LinkNotAllowed);
  });

  it("does not fetch any host of its own deployment on workers.dev, whatever the Worker's name", () => {
    const self = "up-api-edge-stage.acme.workers.dev";
    for (const own of [
      `https://${self}/v1/auth/session`,
      "https://up-web-console-next-stage.acme.workers.dev/",
      "https://up-api-edge-prod.acme.workers.dev/health",
      "https://anything.else.acme.workers.dev/",
      "https://acme.workers.dev/",
      "https://UP-API-EDGE-PROD.ACME.workers.dev./",
    ]) {
      expect(() => checkedUrl(own, self)).toThrow(LinkNotAllowed);
    }
    // Someone else's Worker is a site like any other.
    expect(checkedUrl("https://blog.someone-else.workers.dev/post", self).hostname).toBe("blog.someone-else.workers.dev");
    expect(checkedUrl("https://notacme.workers.dev/", self).hostname).toBe("notacme.workers.dev");
    expect(isOwnHost("api.up.example", "api.up.example.")).toBe(true);
    expect(isOwnHost("www.up.example", "api.up.example")).toBe(false);
  });

  it("an error never carries the address", () => {
    try {
      checkedUrl("http://169.254.169.254/latest/meta-data/");
      throw new Error("not refused");
    } catch (error) {
      expect(String(error)).not.toMatch(/169|meta/);
      expect((error as Error).message).toBe("link_not_allowed");
    }
  });

  it("knows a public name from a local one", () => {
    for (const host of ["example.com", "sub.example.co.uk", "xn--bcher-kva.example"]) expect([host, isPublicHostname(host)]).toEqual([host, true]);
    for (const host of ["localhost", "localhost.", "a.localhost", "intranet", "x.local", "x.internal", "127.0.0.1", "1.2.3.4", "[::1]", "::1", "", "a..b", "ex ample.com", "x.test", "x.onion"]) {
      expect([host, isPublicHostname(host)]).toEqual([host, false]);
    }
  });

  it("knows a public address from every kind that is not", () => {
    const notPublic = [
      "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.255.255", "169.254.169.254", "169.254.0.1",
      "172.16.0.1", "172.31.255.255", "192.0.0.1", "192.0.2.1", "192.168.0.1", "198.18.0.1", "198.19.255.255", "198.51.100.1",
      "203.0.113.9", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
      "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:169.254.169.254", "::ffff:7f00:1", "::7f00:1", "64:ff9b::7f00:1", "64:ff9b::a9fe:a9fe",
      "2002:7f00:1::", "2002:a9fe:a9fe::1", "fc00::1", "fd00:ec2::254", "fe80::1", "febf::1", "ff02::1", "2001:db8::1", "2001:0:4136:e378::1", "100::1", "4000::1",
      "not an address", "", "1.2.3", "1.2.3.4.5", "256.1.1.1", "1:2:3", ":::", "12345::1",
    ];
    for (const address of notPublic) expect([address, isPublicAddress(address)]).toEqual([address, false]);
    const isPublic = [PUBLIC_V4, "1.1.1.1", "8.8.8.8", "100.63.255.255", "100.128.0.1", "172.15.0.1", "172.32.0.1", "192.167.1.1", "198.17.0.1", "223.255.255.254", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e", "::ffff:8.8.8.8", "64:ff9b::808:808", "2002:808:808::1"];
    for (const address of isPublic) expect([address, isPublicAddress(address)]).toEqual([address, true]);
  });
});

type Fetched = { url: string; init: RequestInit };

/** A small internet: pages by address, and what each name resolves to. */
function internet(pages: Record<string, () => Response>, dns: Record<string, string[] | Error> = {}) {
  const fetched: Fetched[] = [];
  const lookups: string[] = [];
  const deps: LinkPreviewDeps = {
    fetch: async (url, init) => {
      fetched.push({ url, init });
      const page = pages[url];
      return page ? page() : new Response("nothing", { status: 404 });
    },
    resolve: async (hostname) => {
      lookups.push(hostname);
      const answer = dns[hostname] ?? [PUBLIC_V4];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    selfHost: "api.up.example",
  };
  return { deps, fetched, lookups };
}

const html = (head: string, status = 200, type = "text/html; charset=utf-8") => () => new Response(`<!doctype html><html><head>${head}</head><body>hi</body></html>`, { status, headers: { "content-type": type } });
const redirect = (location: string, status = 302) => () => new Response(null, { status, headers: { location } });

describe("MD-5 fetching a page for its preview", () => {
  it("reads the title, description, site and picture the page declares", async () => {
    const net = internet({
      "https://example.com/story": html(
        `<title>Plain title</title>
         <meta property="og:title" content="Harbour reopens &amp; ferries return">
         <meta property="og:description" content='The &quot;long&quot; wait is over.'>
         <meta property="og:site_name" content="The Harbour Times">
         <meta property="og:image" content="/img/harbour.jpg">`,
      ),
    });
    expect(await fetchLinkPreview("https://example.com/story#top", net.deps)).toEqual({
      url: "https://example.com/story",
      title: "Harbour reopens & ferries return",
      description: 'The "long" wait is over.',
      site: "The Harbour Times",
      imageUrl: "https://example.com/img/harbour.jpg",
    });
    expect(net.lookups).toEqual(["example.com"]);
    expect(net.fetched).toHaveLength(1);
  });

  it("asks as nobody: no cookie, no authorization, no referrer, redirects by hand", async () => {
    const net = internet({ "https://example.com/": html("<title>Example</title>") });
    await fetchLinkPreview("https://example.com/", net.deps);
    const { init } = net.fetched[0]!;
    expect(init.method).toBe("GET");
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const headers = new Headers(init.headers);
    expect([...headers.keys()].sort()).toEqual(["accept", "user-agent"]);
    expect(headers.get("user-agent")).toMatch(/UpLinkPreview/);
    expect(init.body).toBeUndefined();
    // Nothing else is set: no credentials mode, no referrer, no body.
    expect(Object.keys(init).sort()).toEqual(["headers", "method", "redirect", "signal"]);
  });

  it("falls back from Open Graph to Twitter's tags to the plain title, and to the host for the site", async () => {
    const net = internet({
      "https://a.example.com/": html(`<meta name="twitter:title" content="From Twitter"><meta name="twitter:description" content="Short"><meta name="twitter:image" content="https://cdn.example.com/t.png"><title>Plain</title>`),
      "https://www.example.org/": html(`<TITLE>\n  Plain   title\n</TITLE><meta name=description content=Unquoted>`),
      "https://c.example.com/": html(`<meta property="og:description" content="No title anywhere">`),
    });
    expect(await fetchLinkPreview("https://a.example.com/", net.deps)).toEqual({
      url: "https://a.example.com/",
      title: "From Twitter",
      description: "Short",
      site: "a.example.com",
      imageUrl: "https://cdn.example.com/t.png",
    });
    expect(await fetchLinkPreview("https://www.example.org/", net.deps)).toEqual({ url: "https://www.example.org/", title: "Plain title", description: "Unquoted", site: "example.org" });
    expect(await fetchLinkPreview("https://c.example.com/", net.deps)).toBeNull();
  });

  it("what comes out is text: no markup, no control or direction characters, capped", () => {
    const page = parsePage(
      `<meta property="og:title" content="&lt;script&gt;alert(1)&lt;/script&gt; Hello\u202e dlrow\u0007 &#x1F600; &#128512; &bogus; &#x110000;">
       <meta property="og:description" content="${"d".repeat(900)}">
       <meta property="og:site_name" content="${"s".repeat(200)}">
       <meta property="og:image" content="javascript:alert(1)">`,
      new URL("https://example.com/"),
    )!;
    expect(page.title).toBe("alert(1) Hello dlrow 😀 😀 &bogus;");
    expect(page.description).toHaveLength(LINK_PREVIEW_LIMITS.maxDescriptionLength);
    expect(page.description!.endsWith("…")).toBe(true);
    expect(page.site).toHaveLength(LINK_PREVIEW_LIMITS.maxSiteLength);
    expect(page.imageUrl).toBeUndefined();
    const long = parsePage(`<title>${"t".repeat(500)}</title>`, new URL("https://example.com/"))!;
    expect(long.title).toHaveLength(LINK_PREVIEW_LIMITS.maxTitleLength);
  });

  it("reads a hostile page in time proportional to its length: no pattern that costs its square", () => {
    const K = LINK_PREVIEW_LIMITS.maxHtmlBytes;
    const page = new URL("https://example.com/");
    const hostile: [string, string][] = [
      ["a title and half a megabyte of <", `<title>${"<".repeat(K)}`],
      ["half a megabyte of unclosed <meta", "<meta ".repeat(Math.floor(K / 6))],
      ["unclosed <meta, then one > at the very end", `${"<meta ".repeat(Math.floor(K / 6) - 1)}>`],
      ["<title with no end", `<title ${"x".repeat(K)}`],
      ["a title, then < > pairs", `<title>ok</title>${"<>".repeat(K / 2)}`],
      ["one meta with a huge unclosed quote", `<meta property="og:title" content="${"a".repeat(K)}`],
      ["many metas with unclosed quotes", `<meta name="x" content="y>`.repeat(Math.floor(K / 26))],
      ["attribute names with no =", `<meta ${"a ".repeat(900)}>`.repeat(Math.floor(K / 1810))],
      ["entities without end", `<title>${"&#x".repeat(Math.floor(K / 3))}</title>`],
      ["a real title after the noise", `${"<meta x".repeat(1000)}><title>Still here</title>`],
    ];
    for (const [what, html] of hostile) {
      // The best of three: one reading on a busy runner also counts its pauses and the first, uncompiled pass.
      // A pattern that cost its square would take seconds every time.
      let took = Infinity;
      let parsed: ReturnType<typeof parsePage> = null;
      for (let run = 0; run < 3; run++) {
        const started = performance.now();
        parsed = parsePage(html.slice(0, K), page);
        took = Math.min(took, performance.now() - started);
      }
      expect([what, took < 50]).toEqual([what, true]);
      if (parsed) expect(parsed.title.length).toBeLessThanOrEqual(LINK_PREVIEW_LIMITS.maxTitleLength);
    }
    // What it still reads out of a page built to be slow.
    expect(parsePage(`${"<meta x".repeat(1000)}><title>Still here</title>`, page)?.title).toBe("Still here");
    expect(parsePage(`<title>ok</title>${"<>".repeat(1000)}`, page)?.title).toBe("ok");
    // Nothing after </head> counts, however it is dressed.
    expect(parsePage(`<head><title>Real</title></head><body><meta property="og:title" content="Injected"></body>`, page)?.title).toBe("Real");
    expect(parsePage(`<metadata property="og:title" content="Not a meta tag"><title>T</title>`, page)?.title).toBe("T");
  });

  it("does not fetch a host of its own deployment by configuration, whatever name it was reached on", () => {
    const own = ["acme.workers.dev", "app.up.example"];
    for (const address of ["https://up-web-console-next-prod.acme.workers.dev/", "https://acme.workers.dev/", "https://app.up.example/login", "https://x.app.up.example./", "https://APP.UP.EXAMPLE/"]) {
      expect(() => checkedUrl(address, "api.elsewhere.example", own)).toThrow(LinkNotAllowed);
    }
    expect(checkedUrl("https://up.example/", "api.elsewhere.example", own).hostname).toBe("up.example");
    expect(checkedUrl("https://notapp.up.example/", "api.elsewhere.example", own).hostname).toBe("notapp.up.example");
    // A picture a page points at on one of them is left out; a redirect to one is refused.
    expect(parsePage(`<title>T</title><meta property="og:image" content="https://app.up.example/a.png">`, new URL("https://example.com/"), undefined, own)?.imageUrl).toBeUndefined();
  });

  it("leaves out a picture whose address would not be fetched", () => {
    for (const image of ["http://169.254.169.254/latest/", "http://localhost/x.png", "http://10.0.0.1/x.png", "https://example.com:8443/x.png", "file:///etc/passwd", "https://api.up.example/x.png"]) {
      const page = parsePage(`<title>T</title><meta property="og:image" content="${image}">`, new URL("https://example.com/"), "api.up.example");
      expect([image, page?.imageUrl]).toEqual([image, undefined]);
    }
  });

  it("fetches nothing when the name resolves to a private, loopback, link-local or metadata address", async () => {
    for (const address of ["127.0.0.1", "10.0.0.8", "192.168.1.10", "169.254.169.254", "::1", "fd00:ec2::254", "::ffff:10.0.0.8", "100.64.1.1"]) {
      const net = internet({ "https://rebind.example.com/": html("<title>Inside</title>") }, { "rebind.example.com": [address] });
      await expect(fetchLinkPreview("https://rebind.example.com/", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
      expect([address, net.fetched]).toEqual([address, []]);
    }
  });

  it("fetches nothing when ANY of the name's addresses is not public, when it has none, or when the lookup fails", async () => {
    const pages = { "https://two.example.com/": html("<title>Inside</title>") };
    for (const answer of [[PUBLIC_V4, "10.0.0.1"], ["2606:4700:4700::1111", "::1"], [], new Error("SERVFAIL")]) {
      const net = internet(pages, { "two.example.com": answer });
      await expect(fetchLinkPreview("https://two.example.com/", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
      expect(net.fetched).toEqual([]);
    }
  });

  it("follows a redirect by hand, checking and resolving each new address", async () => {
    const net = internet({
      "http://short.example.com/x": redirect("https://example.com/story"),
      "https://example.com/story": redirect("/story/"),
      "https://example.com/story/": html("<title>Arrived</title>"),
    });
    expect(await fetchLinkPreview("http://short.example.com/x", net.deps)).toEqual({ url: "https://example.com/story/", title: "Arrived", site: "example.com" });
    expect(net.fetched.map((f) => f.url)).toEqual(["http://short.example.com/x", "https://example.com/story", "https://example.com/story/"]);
    expect(net.lookups).toEqual(["short.example.com", "example.com", "example.com"]);
    for (const { init } of net.fetched) expect(init.redirect).toBe("manual");
  });

  it.each([
    "http://127.0.0.1/admin",
    "http://169.254.169.254/latest/meta-data/iam/security-credentials/",
    "http://[::1]/",
    "http://localhost:8080/",
    "http://2130706433/",
    "http://metadata.google.internal/",
    "file:///etc/passwd",
    "https://example.com:8443/",
    "https://user:pass@example.com/",
    "https://api.up.example/v1/auth/session",
    "gopher://example.com/",
  ])("does not follow a redirect to %s", async (location) => {
    const net = internet({ "https://bounce.example.com/": redirect(location, 301), [location]: html("<title>Inside</title>") });
    await expect(fetchLinkPreview("https://bounce.example.com/", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
    expect(net.fetched.map((f) => f.url)).toEqual(["https://bounce.example.com/"]);
  });

  it("does not follow a redirect to a public-looking name that resolves inside", async () => {
    const net = internet(
      { "https://bounce.example.com/": redirect("https://inner.example.net/"), "https://inner.example.net/": html("<title>Inside</title>") },
      { "inner.example.net": ["192.168.0.4"] },
    );
    await expect(fetchLinkPreview("https://bounce.example.com/", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
    expect(net.fetched.map((f) => f.url)).toEqual(["https://bounce.example.com/"]);
  });

  it("shows nothing when the connection itself is refused: a name that answered the lookup with a public address and then leads inside", async () => {
    // Cloudflare's edge answers a Worker's fetch like this when the name it connects to resolves to a private,
    // loopback or link-local address (530, error 1016), is an address literal (403, error 1003), or is one of
    // Cloudflare's own internal ranges (409): the last line of defence against a name that changes its answer.
    for (const status of [530, 403, 409]) {
      const net = internet({ "https://rebind.example/": () => new Response("error code: 1016", { status, headers: { "content-type": "text/html" } }) });
      expect(await fetchLinkPreview("https://rebind.example/", net.deps)).toBeNull();
      expect(await fetchLinkImage("https://rebind.example/", net.deps)).toBeNull();
    }
  });

  it("gives up after three redirects, and on a redirect that leads nowhere", async () => {
    const net = internet({
      "https://a.example.com/": redirect("https://b.example.com/"),
      "https://b.example.com/": redirect("https://c.example.com/"),
      "https://c.example.com/": redirect("https://d.example.com/"),
      "https://d.example.com/": redirect("https://e.example.com/"),
      "https://e.example.com/": html("<title>Too far</title>"),
      "https://lost.example.com/": () => new Response(null, { status: 302 }),
    });
    expect(await fetchLinkPreview("https://a.example.com/", net.deps)).toBeNull();
    expect(net.fetched).toHaveLength(LINK_PREVIEW_LIMITS.maxRedirects + 1);
    expect(await fetchLinkPreview("https://lost.example.com/", net.deps)).toBeNull();
  });

  it("shows nothing for what is not a page, is not there, or fails", async () => {
    const net = internet({
      "https://example.com/file.pdf": () => new Response("%PDF", { headers: { "content-type": "application/pdf" } }),
      "https://example.com/data": () => Response.json({ title: "not html" }),
      "https://example.com/gone": html("<title>Not found</title>", 404),
      "https://example.com/error": html("<title>Oops</title>", 500),
      "https://example.com/untyped": () => new Response("<title>Untyped</title>"),
    });
    net.deps.fetch = ((inner) => async (url: string, init: RequestInit) => {
      if (url === "https://example.com/down") throw new TypeError("connect failed");
      return inner(url, init);
    })(net.deps.fetch);
    for (const path of ["file.pdf", "data", "gone", "error", "untyped", "down", "missing"]) {
      expect([path, await fetchLinkPreview(`https://example.com/${path}`, net.deps)]).toEqual([path, null]);
    }
  });

  it("reads no more than 512 KiB of a page", async () => {
    let pulled = 0;
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const endless = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled++;
            if (pulled === 1) controller.enqueue(new TextEncoder().encode("<html><head><title>Early</title>"));
            else controller.enqueue(chunk);
          },
        }),
        { headers: { "content-type": "text/html" } },
      );
    const late = () => new Response(`${" ".repeat(LINK_PREVIEW_LIMITS.maxHtmlBytes + 10)}<title>Late</title>`, { headers: { "content-type": "text/html" } });
    const net = internet({ "https://example.com/endless": endless, "https://example.com/late": late });
    expect((await fetchLinkPreview("https://example.com/endless", net.deps))?.title).toBe("Early");
    // It stopped: about 512 KiB in 64 KiB pieces, not the page's "forever".
    expect(pulled).toBeLessThan(16);
    expect(await fetchLinkPreview("https://example.com/late", net.deps)).toBeNull();
  });

  it("gives up at its deadline, redirects and lookups included", async () => {
    const hang = (signal: AbortSignal) => new Promise<never>((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("timed out", "TimeoutError"))));
    const slowSite = internet({});
    slowSite.deps.timeoutMs = 60;
    slowSite.deps.fetch = (_url, init) => hang(init.signal!);
    const started = Date.now();
    expect(await fetchLinkPreview("https://slow.example.com/", slowSite.deps)).toBeNull();
    expect(Date.now() - started).toBeLessThan(2000);

    const slowLookup = internet({ "https://slow.example.com/": html("<title>Never</title>") });
    slowLookup.deps.timeoutMs = 60;
    slowLookup.deps.resolve = (_host, signal) => hang(signal);
    await expect(fetchLinkPreview("https://slow.example.com/", slowLookup.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
    expect(slowLookup.fetched).toEqual([]);
    expect(LINK_PREVIEW_LIMITS.timeoutMs).toBe(5000);
  });
});

describe("MD-5 fetching the page's picture", () => {
  const picture = (type: string, size: number, headers: Record<string, string> = {}) => () => new Response(new Uint8Array(size).fill(7), { headers: { "content-type": type, ...headers } });

  it("hands on a picture of a known type, up to 2 MiB", async () => {
    const net = internet({ "https://cdn.example.com/a.jpg": picture("image/jpeg; q=1", 5000) });
    const image = await fetchLinkImage("https://cdn.example.com/a.jpg", net.deps);
    expect(image?.type).toBe("image/jpeg");
    expect(image?.bytes).toHaveLength(5000);
    expect(new Headers(net.fetched[0]!.init.headers).get("accept")).toMatch(/^image\//);
  });

  it("hands on nothing that is not a picture, is a drawing that can carry script, or is too large", async () => {
    const net = internet({
      "https://cdn.example.com/page": html("<title>Not a picture</title>"),
      "https://cdn.example.com/a.svg": picture("image/svg+xml", 500),
      "https://cdn.example.com/declared.png": picture("image/png", 10, { "content-length": String(LINK_PREVIEW_LIMITS.maxImageBytes + 1) }),
      "https://cdn.example.com/undeclared.png": picture("image/png", LINK_PREVIEW_LIMITS.maxImageBytes + 1),
      "https://cdn.example.com/empty.png": picture("image/png", 0),
      "https://cdn.example.com/gone.png": () => new Response("no", { status: 404, headers: { "content-type": "image/png" } }),
    });
    for (const path of ["page", "a.svg", "declared.png", "undeclared.png", "empty.png", "gone.png"]) {
      expect([path, await fetchLinkImage(`https://cdn.example.com/${path}`, net.deps)]).toEqual([path, null]);
    }
  });

  it("is under the same rules as a page: addresses, lookups and redirects", async () => {
    const net = internet(
      { "https://cdn.example.com/r.png": redirect("http://169.254.169.254/latest/user-data"), "https://inside.example.com/x.png": picture("image/png", 10) },
      { "inside.example.com": ["10.0.0.3"] },
    );
    await expect(fetchLinkImage("http://127.0.0.1/x.png", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
    await expect(fetchLinkImage("https://cdn.example.com/r.png", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
    await expect(fetchLinkImage("https://inside.example.com/x.png", net.deps)).rejects.toBeInstanceOf(LinkNotAllowed);
    expect(net.fetched.map((f) => f.url)).toEqual(["https://cdn.example.com/r.png"]);
  });
});

describe("MD-5 looking a name up over HTTPS", () => {
  const answering = (byType: Record<string, unknown>, status = 200) => {
    const asked: string[] = [];
    const resolve = dohResolver(async (url, init) => {
      asked.push(url);
      expect(new Headers(init.headers).get("accept")).toBe("application/dns-json");
      const type = new URL(url).searchParams.get("type")!;
      return new Response(JSON.stringify(byType[type] ?? { Status: 0 }), { status });
    });
    return { asked, resolve };
  };
  const signal = new AbortController().signal;

  it("asks for both kinds of address and keeps only addresses", async () => {
    const { asked, resolve } = answering({
      A: { Status: 0, Answer: [{ type: 5, data: "edge.example.net." }, { type: 1, data: PUBLIC_V4 }] },
      AAAA: { Status: 0, Answer: [{ type: 28, data: "2606:2800:220:1:248:1893:25c8:1946" }] },
    });
    expect(await resolve("example.com", signal)).toEqual([PUBLIC_V4, "2606:2800:220:1:248:1893:25c8:1946"]);
    expect(asked).toHaveLength(2);
    expect(asked.every((url) => url.startsWith("https://cloudflare-dns.com/dns-query?name=example.com&type="))).toBe(true);
  });

  it("a name that does not exist has no addresses; a failed lookup is a failure", async () => {
    expect(await answering({ A: { Status: 3 }, AAAA: { Status: 3 } }).resolve("nope.example.com", signal)).toEqual([]);
    await expect(answering({ A: { Status: 2 } }).resolve("broken.example.com", signal)).rejects.toThrow();
    await expect(answering({}, 500).resolve("example.com", signal)).rejects.toThrow();
  });
});

// --- The route ---------------------------------------------------------------

function limiter(): DurableObjectNamespace {
  const instances = new Map<string, RateLimiterDO>();
  return {
    idFromName: (name: string) => ({ __key: name }) as unknown as DurableObjectId,
    get(id: unknown) {
      const key = (id as { __key: string }).__key;
      return {
        async fetch(input: RequestInfo, init?: RequestInit) {
          let instance = instances.get(key);
          if (!instance) instances.set(key, (instance = new RateLimiterDO({} as DurableObjectState, {})));
          return instance.fetch(new Request(input as string, init));
        },
      };
    },
  } as unknown as DurableObjectNamespace;
}

function makeEnv() {
  const identityCalls: string[] = [];
  const identity = {
    fetch(input: string | Request | URL, init?: RequestInit) {
      identityCalls.push(String(input));
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      const id = auth.replace("Bearer ", "").split(".")[0]!;
      return Promise.resolve(Response.json({ data: { actor: { actorType: "user", actorId: id, email: `${id}@t.test` }, user: { id, email: `${id}@t.test` } } }));
    },
  } as unknown as Fetcher;
  const env = { ENVIRONMENT: "test", IDENTITY_WORKER: identity, RATE_LIMITER_DO: limiter() } as Env;
  return { env, identityCalls };
}

function ask(path: string, url: unknown, bearer: string | null = "usr_alice.s1", method = "POST"): Request {
  const headers: Record<string, string> = { "content-type": "application/json", "x-request-id": "req_test" };
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  return new Request(`https://api.up.example${path}`, { method, headers, ...(method === "POST" ? { body: JSON.stringify({ url }) } : {}) });
}

const SECRET_ADDRESS = "https://private-clinic.example.com/appointments/4471?patient=asha";

describe("MD-5 the route on the edge", () => {
  const realNow = Date.now;
  let logged: string[] = [];
  const levels = ["log", "info", "warn", "error", "debug"] as const;
  const original = Object.fromEntries(levels.map((level) => [level, console[level]]));
  beforeEach(() => {
    __resetRateLimitMemoryForTest();
    const at = realNow();
    Date.now = () => at;
    logged = [];
    for (const level of levels) {
      console[level] = (...args: unknown[]) => void logged.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    }
  });
  afterEach(() => {
    Date.now = realNow;
    for (const level of levels) console[level] = original[level]!;
  });

  it("is the edge's own, takes only POST, and is not hidden in solo mode", () => {
    for (const path of ["/v1/link-preview", "/v1/link-preview/image"]) {
      expect(isLinkPreviewRoute(path)).toBe(true);
      expect(isMessagingRoute(path)).toBe(false);
      expect(isOrgRoute(path)).toBe(false);
      expect(isSoloSuppressed(path, "POST")).toBe(false);
    }
    expect(isLinkPreviewRoute("/v1/link-preview/other")).toBe(false);
    expect(isLinkPreviewRoute("/v1/link-previews")).toBe(false);
  });

  it("answers a signed-in person with the page's preview, uncached", async () => {
    const { env } = makeEnv();
    const net = internet({ [SECRET_ADDRESS]: html(`<meta property="og:title" content="Your appointment">`) });
    const res = await handleLinkPreviewRoute(ask("/v1/link-preview", SECRET_ADDRESS), env, "req_test", "/v1/link-preview", { deps: net.deps });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { data: LinkPreviewResponse };
    expect(body.data.preview).toEqual({ url: SECRET_ADDRESS, title: "Your appointment", site: "private-clinic.example.com" });
  });

  it("reaches the worker's router", async () => {
    const { env } = makeEnv();
    const res = await worker.fetch(ask("/v1/link-preview", "http://127.0.0.1/"), env);
    expect(res.status).toBe(400);
    const get = await worker.fetch(ask("/v1/link-preview", "", "usr_alice.s1", "GET"), env);
    expect(get.status).toBe(405);
  });

  it("needs a session: without one, 401, and nothing is looked up or fetched", async () => {
    const { env } = makeEnv();
    for (const path of ["/v1/link-preview", "/v1/link-preview/image"]) {
      const net = internet({ [SECRET_ADDRESS]: html("<title>T</title>") });
      const res = await handleLinkPreviewRoute(ask(path, SECRET_ADDRESS, null), env, "req_test", path, { deps: net.deps });
      expect(res.status).toBe(401);
      expect(net.lookups).toEqual([]);
      expect(net.fetched).toEqual([]);
    }
  });

  it.each(["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://localhost/", "file:///etc/passwd", "https://example.com:8443/", ""])(
    "refuses %p with 400 and an answer that does not repeat it",
    async (address) => {
      const { env } = makeEnv();
      const net = internet({});
      for (const path of ["/v1/link-preview", "/v1/link-preview/image"]) {
        const res = await handleLinkPreviewRoute(ask(path, address), env, "req_test", path, { deps: net.deps });
        expect(res.status).toBe(400);
        const text = await res.text();
        expect(JSON.parse(text).error.code).toBe("link_not_allowed");
        if (address) expect(text).not.toContain(new URL(address).hostname || "passwd");
      }
      expect(net.fetched).toEqual([]);
    },
  );

  it("a body that is not { url } is refused the same way", async () => {
    const { env } = makeEnv();
    const net = internet({});
    for (const body of ["", "not json", "[]", '"https://example.com/"', JSON.stringify({ link: "https://example.com/" }), JSON.stringify({ url: "x".repeat(5000) })]) {
      const req = new Request("https://api.up.example/v1/link-preview", { method: "POST", headers: { authorization: "Bearer usr_alice.s1", "content-type": "application/json" }, body });
      const res = await handleLinkPreviewRoute(req, env, "req_test", "/v1/link-preview", { deps: net.deps });
      expect([body.slice(0, 20), res.status]).toEqual([body.slice(0, 20), 400]);
    }
    expect(net.fetched).toEqual([]);
  });

  it("serves a picture as bytes that can only ever be a picture", async () => {
    const { env } = makeEnv();
    const net = internet({ "https://cdn.example.com/a.png": () => new Response(new Uint8Array(300).fill(1), { headers: { "content-type": "image/png", "set-cookie": "track=1" } }) });
    const res = await handleLinkPreviewRoute(ask("/v1/link-preview/image", "https://cdn.example.com/a.png"), env, "req_test", "/v1/link-preview/image", { deps: net.deps });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(new Uint8Array(await res.arrayBuffer())).toHaveLength(300);

    const none = await handleLinkPreviewRoute(ask("/v1/link-preview/image", "https://cdn.example.com/missing.png"), env, "req_test", "/v1/link-preview/image", { deps: net.deps });
    expect(none.status).toBe(404);
    expect(await none.text()).not.toContain("cdn.example.com");
  });

  it("is rate-limited per account, across that account's sessions, and not across accounts", async () => {
    const { env } = makeEnv();
    const net = internet({ "https://example.com/": html("<title>T</title>") });
    const go = (bearer: string) => handleLinkPreviewRoute(ask("/v1/link-preview", "https://example.com/", bearer), env, "req_test", "/v1/link-preview", { deps: net.deps });
    // Three sessions of one account, twenty requests each: sixty in all.
    const statuses: number[] = [];
    for (let i = 0; i < 60; i++) statuses.push((await go(`usr_alice.s${i % 3}`)).status);
    expect(statuses.every((status) => status === 200)).toBe(true);
    const over = await go("usr_alice.s9");
    expect(over.status).toBe(429);
    expect(((await over.json()) as { error: { details: { scope: string } } }).error.details.scope).toBe("account");
    expect(net.fetched).toHaveLength(60);
    expect((await go("usr_ben.s1")).status).toBe(200);
    // And per session before the account is known.
    expect(__rateLimitConfigForTest.link_preview.identity).toEqual({ limit: 60, windowSec: 60 });
  });

  it("fetches nothing when the limiter cannot count: no binding, or a limiter that fails", async () => {
    const page = { "https://example.com/": html("<title>T</title>"), "https://example.com/a.png": () => new Response(new Uint8Array(10), { headers: { "content-type": "image/png" } }) };
    const broken = { idFromName: () => ({}), get: () => ({ fetch: async () => Promise.reject(new Error("limiter is down")) }) } as unknown as Env["RATE_LIMITER_DO"];
    for (const [what, limiterBinding] of [["no binding", undefined], ["a limiter that fails", broken]] as const) {
      const { env } = makeEnv();
      const without = { ...env, RATE_LIMITER_DO: limiterBinding } as Env;
      const net = internet(page);
      const res = await handleLinkPreviewRoute(ask("/v1/link-preview", "https://example.com/"), without, "req_test", "/v1/link-preview", { deps: net.deps });
      expect([what, res.status]).toEqual([what, 200]);
      expect(((await res.json()) as { data: LinkPreviewResponse }).data.preview).toBeNull();
      const picture = await handleLinkPreviewRoute(ask("/v1/link-preview/image", "https://example.com/a.png"), without, "req_test", "/v1/link-preview/image", { deps: net.deps });
      expect([what, picture.status]).toEqual([what, 404]);
      expect([what, net.fetched, net.lookups]).toEqual([what, [], []]);
    }
    // With the limiter there, the same requests are answered.
    const { env } = makeEnv();
    const net = internet(page);
    const res = await handleLinkPreviewRoute(ask("/v1/link-preview", "https://example.com/"), env, "req_test", "/v1/link-preview", { deps: net.deps });
    expect(((await res.json()) as { data: LinkPreviewResponse }).data.preview?.title).toBe("T");
  });

  it("refuses the deployment's configured hosts even when reached on another name", async () => {
    const { env } = makeEnv();
    const net = internet({});
    const configured = { ...env, CONSOLE_CUSTOM_DOMAIN: "app.up.example" } as Env;
    // No `ownHosts` override here: the route's own configuration is what is tested.
    const deps = { fetch: net.deps.fetch, resolve: net.deps.resolve };
    for (const address of ["https://app.up.example/login", "https://up-web-console-next-prod.cookpool.workers.dev/", "https://anything.cookpool.workers.dev/"]) {
      const res = await handleLinkPreviewRoute(ask("/v1/link-preview", address), configured, "req_test", "/v1/link-preview", { deps });
      expect([address, res.status]).toEqual([address, 400]);
    }
    expect(net.fetched).toEqual([]);
    expect(net.lookups).toEqual([]);
  });

  it("logs no address, host, path or title, whatever happens", async () => {
    const { env } = makeEnv();
    const net = internet(
      {
        [SECRET_ADDRESS]: html(`<meta property="og:title" content="Your appointment with Dr Okafor">`),
        "https://private-clinic.example.com/redirect": redirect("http://169.254.169.254/latest/"),
        "https://private-clinic.example.com/logo.png": () => new Response(new Uint8Array(10), { headers: { "content-type": "image/png" } }),
      },
      { "inside.private-clinic.example.com": ["10.0.0.1"], "broken.private-clinic.example.com": new Error("SERVFAIL for broken.private-clinic.example.com") },
    );
    net.deps.fetch = ((inner) => async (url: string, init: RequestInit) => {
      if (url.includes("/explode")) throw new Error(`connect ECONNREFUSED ${url}`);
      return inner(url, init);
    })(net.deps.fetch);
    const cases: [string, string][] = [
      ["/v1/link-preview", SECRET_ADDRESS],
      ["/v1/link-preview", "https://private-clinic.example.com/redirect"],
      ["/v1/link-preview", "https://private-clinic.example.com/explode"],
      ["/v1/link-preview", "https://private-clinic.example.com/missing"],
      ["/v1/link-preview", "https://inside.private-clinic.example.com/"],
      ["/v1/link-preview", "https://broken.private-clinic.example.com/"],
      ["/v1/link-preview", "http://private-clinic.example.com:8080/appointments"],
      ["/v1/link-preview/image", "https://private-clinic.example.com/logo.png"],
      ["/v1/link-preview/image", "https://private-clinic.example.com/explode.png"],
    ];
    // Many times over, so a sampled log line would be seen too.
    for (let round = 0; round < 5; round++) {
      __resetRateLimitMemoryForTest();
      for (const [path, address] of cases) {
        const res = await handleLinkPreviewRoute(ask(path, address, `usr_r${round}.s1`), env, "req_test", path, { deps: net.deps });
        const text = res.headers.get("content-type")?.includes("json") ? await res.text() : "";
        if (res.status !== 200) expect(text).not.toMatch(/clinic|appointments|169\.254|Okafor/);
      }
    }
    const everything = logged.join("\n");
    expect(everything).not.toMatch(/clinic|appointments|patient|169\.254|Okafor|example\.com/i);
  });
});
