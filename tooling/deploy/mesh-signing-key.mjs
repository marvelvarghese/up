#!/usr/bin/env node
// Pre-deploy for messaging-worker (up-mesh MS-4): make sure the environment
// has a mesh signing key. When the Worker has no MESH_SIGNING_KEY secret, one
// is generated here (an Ed25519 key pair; the PKCS#8 private key, base64) and
// written straight into `wrangler secret put` on stdin. The value is never
// printed, never written to disk and never leaves this process except to
// Cloudflare. An existing key is left alone: replacing it would invalidate
// every credential phones carry.
//
// THE FALLBACK. If the secret cannot be listed or written, the deploy goes
// ahead without it and the mesh routes answer 503 `mesh_unavailable` until a
// later deploy succeeds.
//
//   node tooling/deploy/mesh-signing-key.mjs --config wrangler.jsonc [--dry-run]      (in a deploy lane)
//   … --config wrangler.jsonc --env stage|prod            (by hand, outside a lane)
//
// Prints the secret's NAME and an outcome only.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { laneEnvironment } from "./lane-env.mjs";

const NAME = "MESH_SIGNING_KEY";
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const config = arg("--config", "wrangler.jsonc");
const dryRun = args.includes("--dry-run");
// The lane's own environment, never a word in the command: see lane-env.mjs.
let scope = ["--config", config];

function wrangler(rest, input) {
  return execFileSync("pnpm", ["exec", "wrangler", ...rest, ...scope], {
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
}

export function hasSecret(listed, name = NAME) {
  try {
    const parsed = JSON.parse(listed);
    if (Array.isArray(parsed)) return parsed.some((s) => s && s.name === name);
  } catch {
    /* not JSON: fall through to text */
  }
  return new RegExp(`(^|[^A-Z0-9_])${name}([^A-Z0-9_]|$)`).test(listed);
}

export function newSigningKey() {
  const { privateKey } = generateKeyPairSync("ed25519");
  return privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
}

function main() {
  const lane = laneEnvironment(args);
  if ("refuse" in lane) {
    console.error(`mesh-signing-key: refused; ${lane.refuse}`);
    process.exit(1);
  }
  if ("skip" in lane) {
    console.log(`mesh-signing-key: ${NAME} left alone; ${lane.skip}`);
    return;
  }
  scope = ["--config", config, "--env", lane.env];
  if (dryRun) {
    console.log(`mesh-signing-key: dry run; would ensure ${NAME} exists on ${lane.env}`);
    return;
  }
  let listed;
  try {
    listed = wrangler(["secret", "list"]);
  } catch {
    console.log(`mesh-signing-key: could not list secrets; deploying without changing ${NAME} (the mesh may answer 503)`);
    return;
  }
  if (hasSecret(listed)) {
    console.log(`mesh-signing-key: ${NAME} exists on ${lane.env}`);
    return;
  }
  try {
    wrangler(["secret", "put", NAME], newSigningKey());
    console.log(`mesh-signing-key: generated ${NAME} on ${lane.env}`);
  } catch {
    console.log(`mesh-signing-key: could not set ${NAME}; the mesh routes answer 503 until a later deploy sets it`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
