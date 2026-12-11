import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildCsp, newNonce } from "@web-console-next/lib/csp";
import { checkRunningBuild, manifestDigest, parseManifest } from "@web-console-next/lib/up/build-check";
// @ts-expect-error -- a plain .mjs build script, no types
import { writeBuildHashes } from "../../../../apps/web-console-next/scripts/build-hashes.mjs";

// up-hardening HD-1: the policy, the build hashes the deploy publishes, and
// the check Settings → About runs against them.

const API = ["https://up-api-edge-stage.cookpool.workers.dev"];
const directive = (policy: string, name: string) =>
  policy
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `)) ?? "";

describe("HD-1 Content-Security-Policy", () => {
  it("allows scripts only by origin and this response's nonce: no unsafe-inline, no unsafe-eval", () => {
    const nonce = newNonce();
    const policy = buildCsp({ nonce, apiOrigins: API });
    const script = directive(policy, "script-src");
    expect(script).toBe(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic' 'wasm-unsafe-eval'`);
    expect(script).not.toContain("'unsafe-inline'");
    expect(script).not.toMatch(/'unsafe-eval'/);
    expect(directive(policy, "style-src")).not.toContain("unsafe-inline");
  });

  it("connects only to itself and the API edge, over HTTPS and WebSocket", () => {
    const policy = buildCsp({ nonce: newNonce(), apiOrigins: [...API, "http://evil.test", "https://x.test/path"] });
    expect(directive(policy, "connect-src")).toBe(
      "connect-src 'self' https://up-api-edge-stage.cookpool.workers.dev wss://up-api-edge-stage.cookpool.workers.dev",
    );
  });

  it("forbids framing, plugins and base rewriting, and upgrades only on HTTPS", () => {
    const policy = buildCsp({ nonce: newNonce(), apiOrigins: API });
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'none'");
    expect(policy).toContain("upgrade-insecure-requests");
    expect(buildCsp({ nonce: newNonce(), apiOrigins: API, https: false })).not.toContain("upgrade-insecure-requests");
  });

  it("makes a fresh 128-bit nonce each time and refuses a weak one", () => {
    const a = newNonce();
    expect(Buffer.from(a, "base64")).toHaveLength(16);
    expect(newNonce()).not.toBe(a);
    expect(() => buildCsp({ nonce: "short", apiOrigins: API })).toThrow();
  });
});

describe("HD-1 build hashes", () => {
  let app: string;
  const files: Record<string, string> = {
    "_next/static/chunks/main-abc.js": "console.log('main')",
    "_next/static/css/app.css": "body{}",
    "icons/icon-192.png": "png",
  };

  beforeEach(() => {
    app = fs.mkdtempSync(path.join(os.tmpdir(), "up-build-"));
    for (const [rel, body] of Object.entries(files)) {
      const full = path.join(app, ".open-next", "assets", rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, body);
    }
    fs.writeFileSync(path.join(app, ".open-next", "assets", "_headers"), "x");
  });
  afterEach(() => fs.rmSync(app, { recursive: true, force: true }));

  it("hashes every served file, deterministically, and writes /up-build.json", async () => {
    const env = process.env.GITHUB_SHA;
    process.env.GITHUB_SHA = "a".repeat(40);
    const summary = path.join(app, "summary.md");
    process.env.GITHUB_STEP_SUMMARY = summary;
    try {
      const first = writeBuildHashes(app);
      const second = writeBuildHashes(app);
      expect(second.digest).toBe(first.digest);
      expect(Object.keys(first.files)).toEqual(["/_next/static/chunks/main-abc.js", "/_next/static/css/app.css", "/icons/icon-192.png"]);
      expect(first.files["/_next/static/css/app.css"]).toBe(createHash("sha256").update("body{}").digest("hex"));
      expect(first.commit).toBe("a".repeat(40));
      expect(await manifestDigest(first.files)).toBe(first.digest);
      const written = JSON.parse(fs.readFileSync(path.join(app, ".open-next", "assets", "up-build.json"), "utf8"));
      expect(parseManifest(written)).toEqual(first);
      expect(fs.readFileSync(summary, "utf8")).toContain(`sha256:${first.digest}`);
    } finally {
      process.env.GITHUB_SHA = env;
      delete process.env.GITHUB_STEP_SUMMARY;
    }
  });

  it("the About check matches loaded files, and catches a changed one", async () => {
    const manifest = writeBuildHashes(app);
    const served: Record<string, string> = {
      "/up-build.json": JSON.stringify(manifest),
      "/_next/static/chunks/main-abc.js": files["_next/static/chunks/main-abc.js"]!,
      "/_next/static/css/app.css": "body{color:red}",
    };
    const fetcher = async (p: string) => new Response(served[p] ?? "", { status: served[p] ? 200 : 404 });
    const check = await checkRunningBuild(["/_next/static/chunks/main-abc.js", "/_next/static/css/app.css", "/_next/static/chunks/extra.js"], fetcher);
    expect(check.matched).toEqual(["/_next/static/chunks/main-abc.js"]);
    expect(check.mismatched).toEqual(["/_next/static/css/app.css"]);
    expect(check.unlisted).toEqual(["/_next/static/chunks/extra.js"]);
  });

  it("refuses a list whose digest does not match it", async () => {
    const manifest = writeBuildHashes(app);
    const forged = { ...manifest, files: { ...manifest.files, "/_next/static/chunks/main-abc.js": "0".repeat(64) } };
    const fetcher = async () => new Response(JSON.stringify(forged));
    await expect(checkRunningBuild([], fetcher)).rejects.toThrow(/digest/);
  });
});
