import { isPublicAddress, isPublicHostname } from "@saas/contracts/public-url";
import { LINK_PREVIEW_LIMITS, type LinkPreviewPage } from "@saas/contracts/link-preview";

/**
 * Fetching a page for a link preview (up-media MD-5): a request from Up's
 * servers to an address a person typed. Everything here exists to make that
 * safe and quiet.
 *
 *   - Only http(s), ports 80 and 443, no user or password in the address, and
 *     a public NAME for a host: never an address literal, in any spelling
 *     (`isPublicHostname`).
 *   - The name is looked up first, and if ANY of its addresses is private,
 *     loopback, link-local (the cloud metadata address is one) or otherwise
 *     not public, nothing is fetched (`isPublicAddress`). A lookup that fails
 *     also fetches nothing.
 *   - Redirects are followed by hand, at most three, and each new address goes
 *     through the same checks before anything is sent to it.
 *   - One deadline for the whole thing; a page is read to 512 KiB and no
 *     further; a picture over 2 MiB is not handed on.
 *   - No cookies, no credentials, no referrer, nothing of the member's in the
 *     request.
 *   - Never itself, and never another host of this deployment (`isOwnHost`).
 *   - The lookup above is made before the connection, not by it: a name could
 *     answer differently a moment later. The connection itself is Cloudflare's,
 *     and its edge refuses a Worker's fetch to an address literal and to a
 *     name that resolves to a private, loopback or link-local address, or to
 *     Cloudflare's own internal ranges, at the time it connects. That, not
 *     this file, is what holds against a name that changes its answer.
 *   - NOTHING HERE LOGS, and no error carries the address: the caller gets
 *     "not allowed" or "nothing there", not what was asked.
 */

export interface LinkPreviewDeps {
  /** The outbound fetch. Called with `redirect: "manual"`. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  /** Every address `hostname` resolves to (A and AAAA). Rejects when the lookup fails. */
  resolve: (hostname: string, signal: AbortSignal) => Promise<string[]>;
  /** The edge's own host, as this request reached it: it does not fetch itself. */
  selfHost?: string | undefined;
  /**
   * The deployment's hosts by configuration (the account's `workers.dev`
   * subdomain, the console's custom domain): each, and every name under it,
   * is refused whatever host the edge was reached on.
   */
  ownHosts?: readonly string[] | undefined;
  timeoutMs?: number;
}

export class LinkNotAllowed extends Error {
  constructor() {
    super("link_not_allowed");
  }
}

const USER_AGENT = "Mozilla/5.0 (compatible; UpLinkPreview/1.0)";

/**
 * True when `hostname` is the edge itself or one of this deployment's own
 * hosts. On `workers.dev` every Worker of the account (the console, the
 * other environments' edges, anything else deployed there) is a name under
 * the same `<account>.workers.dev`, so the whole of that subdomain is
 * refused, not only the edge's own name. Trailing dots and case do not get
 * round it.
 */
/** True when `hostname` is `parent` or a name under it. Case and trailing dots do not matter. */
export function isUnder(hostname: string, parent: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  const top = parent.toLowerCase().replace(/\.+$/, "");
  return top !== "" && (host === top || host.endsWith(`.${top}`));
}

export function isOwnHost(hostname: string, selfHost: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  const self = selfHost.toLowerCase().replace(/\.+$/, "");
  if (host === self) return true;
  const labels = self.split(".");
  if (labels.length >= 3 && labels.slice(-2).join(".") === "workers.dev") {
    const account = labels.slice(-3).join(".");
    return host === account || host.endsWith(`.${account}`);
  }
  return false;
}

/** The address as the edge will fetch it, or a `LinkNotAllowed` thrown. Never mentions the address. */
export function checkedUrl(raw: unknown, selfHost?: string, ownHosts: readonly string[] = []): URL {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > LINK_PREVIEW_LIMITS.maxUrlLength) throw new LinkNotAllowed();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new LinkNotAllowed();
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new LinkNotAllowed();
  if (url.username || url.password) throw new LinkNotAllowed();
  // The parser drops a scheme's own port, so any port left is a different one.
  if (url.port !== "") throw new LinkNotAllowed();
  if (!isPublicHostname(url.hostname)) throw new LinkNotAllowed();
  if (selfHost && isOwnHost(url.hostname, selfHost)) throw new LinkNotAllowed();
  if (ownHosts.some((own) => isUnder(url.hostname, own))) throw new LinkNotAllowed();
  url.hash = "";
  return url;
}

/** DNS over HTTPS (JSON), for the Worker, which has no resolver of its own to ask. */
export function dohResolver(fetchImpl: (url: string, init: RequestInit) => Promise<Response>, endpoint = "https://cloudflare-dns.com/dns-query") {
  return async (hostname: string, signal: AbortSignal): Promise<string[]> => {
    const addresses: string[] = [];
    for (const type of ["A", "AAAA"]) {
      const response = await fetchImpl(`${endpoint}?name=${encodeURIComponent(hostname)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal,
      });
      if (!response.ok) throw new Error("lookup failed");
      const body = (await response.json()) as { Status?: number; Answer?: { type?: number; data?: string }[] };
      // 0: answered. 3: no such name. Anything else is a failed lookup.
      if (body.Status !== 0 && body.Status !== 3) throw new Error("lookup failed");
      for (const answer of body.Answer ?? []) {
        // 1 is A, 28 is AAAA; a CNAME in the chain is not an address.
        if ((answer.type === 1 || answer.type === 28) && typeof answer.data === "string") addresses.push(answer.data);
      }
    }
    return addresses;
  };
}

async function assertPublic(url: URL, deps: LinkPreviewDeps, signal: AbortSignal): Promise<void> {
  let addresses: string[];
  try {
    addresses = await deps.resolve(url.hostname, signal);
  } catch {
    throw new LinkNotAllowed();
  }
  if (addresses.length === 0 || !addresses.every(isPublicAddress)) throw new LinkNotAllowed();
}

/**
 * GET `start`, following at most `maxRedirects` redirects by hand, each
 * checked. Resolves to the final response and its address, or null when the
 * site did not answer with a 2xx. Throws `LinkNotAllowed` for an address (the
 * first or a redirect's) that fails the checks.
 */
async function fetchChecked(start: URL, accept: string, deps: LinkPreviewDeps, signal: AbortSignal): Promise<{ response: Response; url: URL } | null> {
  let url = start;
  for (let hop = 0; hop <= LINK_PREVIEW_LIMITS.maxRedirects; hop++) {
    await assertPublic(url, deps, signal);
    const response = await deps.fetch(url.toString(), {
      method: "GET",
      redirect: "manual",
      headers: { accept, "user-agent": USER_AGENT },
      signal,
    });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => undefined);
      if (!location) return null;
      let next: string;
      try {
        next = new URL(location, url).toString();
      } catch {
        throw new LinkNotAllowed();
      }
      url = checkedUrl(next, deps.selfHost, deps.ownHosts);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    return { response, url };
  }
  return null; // too many redirects
}

/** Read at most `limit` bytes of a body. `over`: there was more. */
async function readCapped(response: Response, limit: number): Promise<{ bytes: Uint8Array; over: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { bytes: new Uint8Array(0), over: false };
  const chunks: Uint8Array[] = [];
  let size = 0;
  let over = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.byteLength > limit) {
      chunks.push(value.subarray(0, limit - size));
      size = limit;
      over = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(value);
    size += value.byteLength;
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { bytes, over };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      try {
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      } catch {
        return "";
      }
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

/** The most of any one value (a title, a meta tag's content) that is looked at. A card shows far less. */
const MAX_VALUE_CHARS = 4096;
/** The longest tag that is read as a tag; a `<` with no `>` this near is not one. */
const MAX_TAG_CHARS = 2048;
/** More `<meta>` tags than any real page has; the rest are not read. */
const MAX_META_TAGS = 400;

/**
 * `text` without anything that looks like a tag. One pass, by hand: a page
 * is an attacker's input, and a pattern like `<[^>]*>` over a megabyte of
 * `<` with no `>` costs the square of its length.
 */
function withoutTags(text: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = text.indexOf("<", at);
    if (open === -1) return out + text.slice(at);
    out += text.slice(at, open);
    const close = text.indexOf(">", open + 1);
    if (close === -1) return out; // an unclosed tag swallows the rest
    out += " ";
    at = close + 1;
  }
}

/** Plain text for a card: entities decoded, anything that looks like a tag or a control character gone, one line, capped. */
function clean(value: string | undefined, max: number): string | undefined {
  if (!value) return undefined;
  const text = withoutTags(decodeEntities(value.slice(0, MAX_VALUE_CHARS)))
    // Control and direction-override characters are exactly what must not reach a card.
    .replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** Where `<name` starts a tag at or after `from` in `lower` (already lower-cased), or -1. */
function findTag(lower: string, name: string, from: number): number {
  for (let at = from; ; ) {
    const found = lower.indexOf(`<${name}`, at);
    if (found === -1) return -1;
    const after = lower.charCodeAt(found + name.length + 1);
    // The name ends here: "<meta " and "<meta>" and "<meta/", not "<metadata".
    if (Number.isNaN(after) || after === 62 || after === 47 || after <= 32) return found;
    at = found + 1;
  }
}

/**
 * The title, description, site name and picture a page declares: Open Graph
 * first, then Twitter's, then the plain `<title>` and description. Reads
 * `<head>` by scanning for tags by hand, on purpose: nothing is rendered,
 * nothing is executed, what comes out is treated as text, and the work is in
 * proportion to the page's length whatever the page contains.
 */
export function parsePage(html: string, pageUrl: URL, selfHost?: string, ownHosts: readonly string[] = []): LinkPreviewPage | null {
  const whole = html.slice(0, LINK_PREVIEW_LIMITS.maxHtmlBytes);
  const lowerWhole = whole.toLowerCase();
  // Everything a preview is made of is in the head; a page that never closes it is read to the cap.
  const headEnd = lowerWhole.indexOf("</head");
  const head = headEnd === -1 ? whole : whole.slice(0, headEnd);
  const lower = headEnd === -1 ? lowerWhole : lowerWhole.slice(0, headEnd);

  const meta = new Map<string, string>();
  let tags = 0;
  let at = findTag(lower, "meta", 0);
  while (at !== -1 && tags < MAX_META_TAGS) {
    const close = head.indexOf(">", at);
    if (close === -1) break; // no tag closes after this point
    if (close - at > MAX_TAG_CHARS) {
      // Too far to be this tag's end, and so it is for every `<meta` before the last stretch: skip to there,
      // or each of them would look for the same `>` again.
      at = findTag(lower, "meta", Math.max(at + 5, close - MAX_TAG_CHARS));
      continue;
    }
    tags++;
    const tag = head.slice(at, close + 1);
    const attributes = new Map<string, string>();
    for (const m of tag.matchAll(/([a-zA-Z:_-]{1,40})\s{0,8}=\s{0,8}(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attributes.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
    }
    const key = (attributes.get("property") ?? attributes.get("name") ?? "").toLowerCase();
    const content = attributes.get("content");
    if (key && content !== undefined && !meta.has(key)) meta.set(key, content);
    at = findTag(lower, "meta", close + 1);
  }

  let titleTag: string | undefined;
  const titleAt = findTag(lower, "title", 0);
  if (titleAt !== -1) {
    const open = head.indexOf(">", titleAt);
    if (open !== -1 && open - titleAt <= MAX_TAG_CHARS) {
      const end = lower.indexOf("</title", open + 1);
      titleTag = head.slice(open + 1, end === -1 ? open + 1 + MAX_VALUE_CHARS : Math.min(end, open + 1 + MAX_VALUE_CHARS));
    }
  }

  const title = clean(meta.get("og:title") ?? meta.get("twitter:title") ?? titleTag, LINK_PREVIEW_LIMITS.maxTitleLength);
  if (!title) return null;
  const description = clean(
    meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description"),
    LINK_PREVIEW_LIMITS.maxDescriptionLength,
  );
  const site = clean(meta.get("og:site_name"), LINK_PREVIEW_LIMITS.maxSiteLength) ?? pageUrl.hostname.replace(/^www\./, "");
  let imageUrl: string | undefined;
  const image = meta.get("og:image:secure_url") ?? meta.get("og:image") ?? meta.get("twitter:image") ?? meta.get("twitter:image:src");
  if (image) {
    try {
      // A picture's address has to pass the same checks as the page's; one that does not is left out.
      imageUrl = checkedUrl(new URL(decodeEntities(image.slice(0, MAX_VALUE_CHARS)).trim(), pageUrl).toString(), selfHost, ownHosts).toString();
    } catch {
      imageUrl = undefined;
    }
  }
  return { url: pageUrl.toString(), title, ...(description ? { description } : {}), ...(site ? { site } : {}), ...(imageUrl ? { imageUrl } : {}) };
}

function charsetOf(contentType: string): string {
  const label = /charset\s*=\s*"?([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    new TextDecoder(label);
    return label;
  } catch {
    return "utf-8";
  }
}

function deadline(deps: LinkPreviewDeps): AbortSignal {
  return AbortSignal.timeout(deps.timeoutMs ?? LINK_PREVIEW_LIMITS.timeoutMs);
}

/**
 * What to show for `raw`. Null: an acceptable address with nothing to show
 * (unreachable, not a page, no title, too slow). Throws `LinkNotAllowed` when
 * the address, or one it redirects to, is not one the edge will fetch.
 */
export async function fetchLinkPreview(raw: unknown, deps: LinkPreviewDeps): Promise<LinkPreviewPage | null> {
  const start = checkedUrl(raw, deps.selfHost, deps.ownHosts);
  const signal = deadline(deps);
  try {
    const got = await fetchChecked(start, "text/html,application/xhtml+xml;q=0.9", deps, signal);
    if (!got) return null;
    const type = got.response.headers.get("content-type") ?? "";
    if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(type)) {
      await got.response.body?.cancel().catch(() => undefined);
      return null;
    }
    const { bytes } = await readCapped(got.response, LINK_PREVIEW_LIMITS.maxHtmlBytes);
    return parsePage(new TextDecoder(charsetOf(type)).decode(bytes), got.url, deps.selfHost, deps.ownHosts);
  } catch (error) {
    if (error instanceof LinkNotAllowed) throw error;
    return null;
  }
}

const IMAGE_TYPES = /^image\/(jpeg|png|webp|gif|avif)\b/i;

/** A page's picture, for the device to shrink. Null when there is nothing usable. Throws `LinkNotAllowed` like `fetchLinkPreview`. */
export async function fetchLinkImage(raw: unknown, deps: LinkPreviewDeps): Promise<{ bytes: Uint8Array; type: string } | null> {
  const start = checkedUrl(raw, deps.selfHost, deps.ownHosts);
  const signal = deadline(deps);
  try {
    const got = await fetchChecked(start, "image/avif,image/webp,image/png,image/jpeg,image/gif", deps, signal);
    if (!got) return null;
    const type = (got.response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    const declared = Number(got.response.headers.get("content-length") ?? 0);
    if (!IMAGE_TYPES.test(type) || declared > LINK_PREVIEW_LIMITS.maxImageBytes) {
      await got.response.body?.cancel().catch(() => undefined);
      return null;
    }
    const { bytes, over } = await readCapped(got.response, LINK_PREVIEW_LIMITS.maxImageBytes);
    return over || bytes.byteLength === 0 ? null : { bytes, type };
  } catch (error) {
    if (error instanceof LinkNotAllowed) throw error;
    return null;
  }
}
