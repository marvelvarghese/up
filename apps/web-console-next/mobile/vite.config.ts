import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { DEFAULT_APP_CONFIG, DEPLOY_ENVIRONMENTS, apiEdgeWorkersDevUrl } from "../src/lib/app-config";
import { mobileCsp } from "./csp";

/**
 * The messenger as a static single-page bundle for the native app
 * (up-mesh MS-2): `pnpm build:mobile` → `out-mobile/`, which `apps/mobile`
 * copies into the iOS and Android projects. The web build (Next on
 * OpenNext) is untouched; this build reuses its components and swaps
 * Next's router for the in-page one in `router.tsx`.
 *
 * UP_MOBILE_ENV picks the API the app talks to: `prod` (default) or `stage`.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");

const deployEnv = process.env.UP_MOBILE_ENV ?? "prod";
if (!(DEPLOY_ENVIRONMENTS as readonly string[]).includes(deployEnv)) {
  throw new Error(`UP_MOBILE_ENV must be one of ${DEPLOY_ENVIRONMENTS.join(", ")}`);
}

function buildCommit(): string {
  const isCommit = (v: string) => /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
  for (const name of ["NEXT_PUBLIC_BUILD_COMMIT", "GITHUB_SHA"]) {
    const value = (process.env[name] ?? "").trim().toLowerCase();
    if (isCommit(value)) return value;
  }
  try {
    const git = (args: string[]) =>
      execFileSync("git", args, { cwd: appRoot, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const head = git(["rev-parse", "HEAD"]).toLowerCase();
    if (isCommit(head) && git(["status", "--porcelain", "--untracked-files=no"]) === "") return head;
  } catch {
    /* unknown */
  }
  return "";
}

const env = {
  NEXT_PUBLIC_DEPLOY_ENV: deployEnv,
  NEXT_PUBLIC_SOLO_MODE: "false",
  NEXT_PUBLIC_BUILD_COMMIT: buildCommit(),
  NEXT_PUBLIC_PLATFORM: "mobile",
};

// Styles inserted at run time (the dialogs' scroll lock) carry this nonce.
// It is not a secret: scripts never accept a nonce in this policy, only files
// from the app itself, so the nonce can unlock styles and nothing else.
const styleNonce = randomBytes(16).toString("base64");

function cspPlugin(): Plugin {
  const api = apiEdgeWorkersDevUrl(deployEnv, DEFAULT_APP_CONFIG);
  return {
    name: "up-mobile-csp",
    transformIndexHtml(html) {
      const policy = mobileCsp({ apiOrigins: [api], styleNonce });
      return html.replace(
        "<!-- __UP_CSP__ -->",
        `<meta http-equiv="Content-Security-Policy" content="${policy}" />\n    <meta name="up-style-nonce" content="${styleNonce}" />`,
      );
    },
    async closeBundle() {
      // Cloudflare's headers file and the web push service worker are the web's.
      for (const file of ["_headers"]) rmSync(path.join(appRoot, "out-mobile", file), { force: true });
      // HD-1 for the app: hash every file in the bundle into /up-build.json,
      // so Settings → About can check what this phone is running.
      // Loaded at run time (a plain Node script, not part of this config's bundle).
      const script = pathToFileURL(path.join(appRoot, "scripts", "build-hashes.mjs")).href;
      const { writeBuildHashes } = (await import(script)) as {
        writeBuildHashes: (app: string, assets: string, label: string) => unknown;
      };
      writeBuildHashes(appRoot, path.join(appRoot, "out-mobile"), "Mobile app");
    },
  };
}

export default defineConfig({
  root: here,
  base: "/",
  publicDir: path.join(appRoot, "public"),
  define: {
    __UP_MOBILE_ENV__: JSON.stringify(env),
    ...Object.fromEntries(Object.entries(env).map(([k, v]) => [`process.env.${k}`, JSON.stringify(v)])),
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: [
      { find: /^next\/navigation$/, replacement: path.join(here, "next-navigation.ts") },
      { find: /^next\/link$/, replacement: path.join(here, "next-link.tsx") },
      { find: /^@\//, replacement: `${path.join(appRoot, "src")}/` },
    ],
    // The workspace packages export TypeScript source with NodeNext `./x.js` specifiers.
    extensions: [".ts", ".tsx", ".mjs", ".js", ".jsx", ".json"],
  },
  css: { postcss: appRoot },
  worker: { format: "es" },
  build: {
    outDir: path.join(appRoot, "out-mobile"),
    emptyOutDir: true,
    target: "es2022",
    sourcemap: false,
    assetsInlineLimit: 0,
    rollupOptions: {
      onwarn(warning, warn) {
        // Next's "use client" markers mean nothing to a client-only bundle.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        if (warning.code === "SOURCEMAP_ERROR") return;
        warn(warning);
      },
    },
  },
  plugins: [cspPlugin(), nodeNextJsToTs()],
});

/** `./x.js` → `./x.ts` inside workspace source packages (what Next's extensionAlias does). */
function nodeNextJsToTs(): Plugin {
  return {
    name: "up-nodenext-js-to-ts",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !source.startsWith(".") || !source.endsWith(".js")) return null;
      for (const ext of [".ts", ".tsx"]) {
        const resolved = await this.resolve(source.slice(0, -3) + ext, importer, { ...options, skipSelf: true });
        if (resolved) return resolved;
      }
      return null;
    },
  };
}
