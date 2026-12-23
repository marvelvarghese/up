#!/usr/bin/env node
// Pre-deploy for messaging-worker (up-safety SF-2): make sure the environment
// has the key that seals what a member attaches to a report (their note and
// the messages they chose to disclose to the workspace's owners). When the
// Worker has no REPORTS_KEY secret, one is generated here (32 random bytes,
// base64) and written straight into `wrangler secret put` on stdin. The value
// is never printed, never written to disk and never leaves this process
// except to Cloudflare. An existing key is left alone: replacing it would
// make every stored report's text unreadable.
//
// THE FALLBACK. If the secret cannot be listed or written, the deploy goes
// ahead without it, and reports answer "unavailable" until a later deploy
// sets it. Nothing else in messaging depends on it.
//
//   node tooling/deploy/reports-key.mjs --config wrangler.jsonc [--dry-run]      (in a deploy lane)
//   … --config wrangler.jsonc --env stage|prod            (by hand, outside a lane)
//
// Prints the secret's NAME and an outcome only.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { laneEnvironment } from "./lane-env.mjs";

const NAME = "REPORTS_KEY";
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
  return randomBytes(32).toString("base64");
}

function main() {
  const lane = laneEnvironment(args);
  if ("refuse" in lane) {
    console.error(`reports-key: refused; ${lane.refuse}`);
    process.exit(1);
  }
  if ("skip" in lane) {
    console.log(`reports-key: ${NAME} left alone; ${lane.skip}`);
    return;
  }
  scope = ["--config", config, "--env", lane.env];
  if (dryRun) {
    console.log(`reports-key: dry run; would ensure ${NAME} exists on ${lane.env}`);
    return;
  }
  let listed;
  try {
    listed = wrangler(["secret", "list"]);
  } catch {
    console.log(`reports-key: could not list secrets; deploying without changing ${NAME} (reports may answer unavailable)`);
    return;
  }
  if (hasSecret(listed)) {
    console.log(`reports-key: ${NAME} exists on ${lane.env}`);
    return;
  }
  try {
    wrangler(["secret", "put", NAME], newSigningKey());
    console.log(`reports-key: generated ${NAME} on ${lane.env}`);
  } catch {
    console.log(`reports-key: could not set ${NAME}; reports answer unavailable until a later deploy sets it`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
