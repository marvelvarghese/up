#!/usr/bin/env node
// BUILD PROVENANCE (up-hardening HD-1).
//
// After the console is built (or a prebuilt one is fetched), hash every file
// the browser can be served from `.open-next/assets/` and write the list as
// `/up-build.json` beside them:
//
//   { "format": "up-build/v1", "commit": "<sha or null>",
//     "digest": "<sha256 of the sorted '<sha256>  <path>' lines>",
//     "files": { "/_next/static/…": "<sha256>", … } }
//
// The same lines and digest go to the CI log and, on GitHub, to the job
// summary, so every deployed build's hashes are published with the run that
// deployed it. Settings → About fetches `/up-build.json`, checks the scripts
// this page actually loaded against it, and shows the digest and commit:
// anyone can compare them with the public run for that commit, or rebuild
// the commit and compare again.
//
//   node scripts/build-hashes.mjs [--app <dir>]
//
// Deterministic: no timestamps, sorted paths. Node only, no dependencies.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MANIFEST = "up-build.json";

function walk(dir, base = dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** The commit the build inlined, read back from next.config's rule (env first, then nothing). */
function commitOf() {
  for (const name of ["NEXT_PUBLIC_BUILD_COMMIT", "GITHUB_SHA"]) {
    const value = (process.env[name] ?? "").trim().toLowerCase();
    if (/^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) return value;
  }
  return null;
}

export const SW_FILE = "/sw.js";
const SW_BUILD_LINE = /^const BUILD = "[^"]*";$/m;

/**
 * Give the service worker this build's name (up-flow FL-6), so that a new
 * build is a new worker: the browser installs it, it keeps the new build's
 * files, and the old build's caches are deleted. The name is a hash of every
 * other file's hash, so it changes exactly when something served changes,
 * and the same files always give the same worker. `files[SW_FILE]` is
 * updated to the stamped file's hash.
 */
export function stampServiceWorker(assets, files) {
  const file = path.join(assets, SW_FILE.slice(1));
  if (!(SW_FILE in files) || !fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, "utf8");
  if (!SW_BUILD_LINE.test(source)) return null;
  const lines = Object.keys(files)
    .filter((rel) => rel !== SW_FILE)
    .sort()
    .map((rel) => `${files[rel]}  ${rel}`);
  const build = sha256(`${lines.join("\n")}\n`).slice(0, 16);
  const stamped = source.replace(SW_BUILD_LINE, `const BUILD = "${build}";`);
  fs.writeFileSync(file, stamped);
  files[SW_FILE] = sha256(stamped);
  return build;
}

/**
 * `assetsDir` defaults to the web build's `.open-next/assets`; the native
 * app's bundle (up-mesh MS-3) passes `out-mobile`, so its About panel can
 * check itself the same way.
 */
export function writeBuildHashes(appDir, assetsDir = path.join(appDir, ".open-next", "assets"), label = "Console") {
  const assets = assetsDir;
  if (!fs.existsSync(assets)) {
    console.log(`· build-hashes: no ${assets}; nothing to hash`);
    return null;
  }
  const files = {};
  for (const file of walk(assets).sort()) {
    const rel = `/${path.relative(assets, file).split(path.sep).join("/")}`;
    if (rel === `/${MANIFEST}` || rel === "/_headers") continue;
    files[rel] = sha256(fs.readFileSync(file));
  }
  stampServiceWorker(assets, files);
  const lines = Object.keys(files)
    .sort()
    .map((rel) => `${files[rel]}  ${rel}`);
  const digest = sha256(`${lines.join("\n")}\n`);
  const manifest = { format: "up-build/v1", commit: commitOf(), digest, files };
  fs.writeFileSync(path.join(assets, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`✓ build-hashes: ${lines.length} files, digest sha256:${digest}, commit ${manifest.commit ?? "unknown"}`);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) {
    fs.appendFileSync(
      summary,
      [
        `### ${label} build hashes (HD-1)`,
        "",
        `Commit: \`${manifest.commit ?? "unknown"}\`  `,
        `Digest: \`sha256:${digest}\` over ${lines.length} files`,
        "",
        "<details><summary>Every file</summary>",
        "",
        "```",
        ...lines,
        "```",
        "</details>",
        "",
      ].join("\n"),
    );
  }
  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf("--app");
  const app = i >= 0 ? path.resolve(process.argv[i + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  writeBuildHashes(app);
}
