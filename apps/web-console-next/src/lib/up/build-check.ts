/**
 * Check the running build against its published hashes (up-hardening HD-1).
 *
 * The deploy writes `/up-build.json`: the commit, a SHA-256 of every file
 * the browser can be served, and one digest over that list, which CI also
 * prints in the run that deployed it (scripts/build-hashes.mjs). Here the
 * page fetches the list, hashes each script and stylesheet it actually
 * loaded from this origin, and reports which match. A member can then compare
 * the digest with the public CI run for the commit, or rebuild it.
 *
 * Dependency-free; nothing here logs.
 */
import { t } from "../i18n";

export interface BuildManifest {
  format: "up-build/v1";
  commit: string | null;
  digest: string;
  files: Record<string, string>;
}

export interface BuildCheck {
  manifest: BuildManifest;
  /** Paths this page loaded whose bytes hash to the listed value. */
  matched: string[];
  /** Paths this page loaded that are listed with a different hash. */
  mismatched: string[];
  /** Paths this page loaded that the list does not name. */
  unlisted: string[];
}

const HEX64 = /^[0-9a-f]{64}$/;

export function parseManifest(value: unknown): BuildManifest {
  if (!value || typeof value !== "object") throw new Error("not a build manifest");
  const r = value as Record<string, unknown>;
  if (r.format !== "up-build/v1") throw new Error("unknown build manifest format");
  if (typeof r.digest !== "string" || !HEX64.test(r.digest)) throw new Error("bad digest");
  const commit = typeof r.commit === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(r.commit) ? r.commit : null;
  if (!r.files || typeof r.files !== "object") throw new Error("bad file list");
  const files: Record<string, string> = {};
  for (const [file, hash] of Object.entries(r.files as Record<string, unknown>)) {
    if (file.startsWith("/") && typeof hash === "string" && HEX64.test(hash)) files[file] = hash;
  }
  return { format: "up-build/v1", commit, digest: r.digest, files };
}

async function hex(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The digest over a manifest's list, computed the way the build computed it. */
export async function manifestDigest(files: Record<string, string>): Promise<string> {
  const lines = Object.keys(files)
    .sort()
    .map((file) => `${files[file]}  ${file}`);
  return hex(new TextEncoder().encode(`${lines.join("\n")}\n`).buffer as ArrayBuffer);
}

/**
 * Fetch the manifest and hash `loaded` (same-origin paths of scripts and
 * stylesheets on this page). Throws when the manifest is missing or its
 * digest does not match its own list.
 */
export async function checkRunningBuild(
  loaded: string[],
  fetcher: (path: string) => Promise<Response> = (p) => fetch(p, { cache: "no-store" }),
): Promise<BuildCheck> {
  const response = await fetcher("/up-build.json");
  if (!response.ok) throw new Error(t("buildCheck.thisDeployPublishedNoBuildHashes"));
  const manifest = parseManifest(await response.json());
  if ((await manifestDigest(manifest.files)) !== manifest.digest) throw new Error("The published list does not match its own digest.");
  const matched: string[] = [];
  const mismatched: string[] = [];
  const unlisted: string[] = [];
  for (const file of [...new Set(loaded)].sort()) {
    const expected = manifest.files[file];
    if (!expected) {
      unlisted.push(file);
      continue;
    }
    const body = await (await fetcher(file)).arrayBuffer();
    ((await hex(body)) === expected ? matched : mismatched).push(file);
  }
  return { manifest, matched, mismatched, unlisted };
}

/** Same-origin script and stylesheet paths this document loaded. */
export function loadedAssets(doc: Document = document): string[] {
  const out: string[] = [];
  const add = (url: string | null) => {
    if (!url) return;
    const parsed = new URL(url, doc.baseURI);
    if (parsed.origin === doc.location.origin && parsed.pathname.startsWith("/_next/static/")) out.push(parsed.pathname);
  };
  doc.querySelectorAll("script[src]").forEach((el) => add(el.getAttribute("src")));
  doc.querySelectorAll('link[rel="stylesheet"][href]').forEach((el) => add(el.getAttribute("href")));
  return out;
}
