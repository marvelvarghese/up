#!/usr/bin/env node
// Pre-deploy for messaging-worker (up-messenger UP5): make sure the R2 bucket
// of encrypted attachments exists for every environment the rendered
// wrangler.jsonc binds one in, creating it with the run's brokered Cloudflare
// credentials.
//
// THE FALLBACK. When a bucket cannot be listed or created (R2 not enabled on
// the account, or a token without R2 scope), the binding line for that
// environment is removed from the rendered config, so the deploy still
// succeeds and messaging keeps working; the attachment routes then answer
// 503 `attachments_unavailable` until a later deploy finds R2 available.
// The line is in wrangler.template.jsonc, one binding per line.
//
//   node tooling/deploy/r2-attachments.mjs --config wrangler.jsonc [--dry-run]
//
// Prints bucket names and outcomes only; never a credential.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const config = arg("--config", "wrangler.jsonc");
const dryRun = args.includes("--dry-run");

const LINE_RE = /^\s*"r2_buckets": \[\{ "binding": "ATTACHMENTS", "bucket_name": "([a-z0-9-]+)" \}\],\s*$/;

function wrangler(...rest) {
  return execFileSync("pnpm", ["exec", "wrangler", ...rest], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function ensureBucket(name) {
  try {
    const listed = wrangler("r2", "bucket", "list");
    if (new RegExp(`(^|\\s)name:\\s+${name}\\s*$`, "m").test(listed) || listed.includes(`"${name}"`)) {
      console.log(`r2-attachments: ${name} exists`);
      return true;
    }
    wrangler("r2", "bucket", "create", name);
    console.log(`r2-attachments: created ${name}`);
    return true;
  } catch (error) {
    const detail = String(error?.stderr ?? error?.message ?? "").split("\n").find((l) => /error|✘/i.test(l)) ?? "unknown error";
    console.log(`r2-attachments: ${name} unavailable (${detail.trim().slice(0, 200)})`);
    return false;
  }
}

const lines = readFileSync(config, "utf8").split("\n");
const kept = [];
let removed = 0;
for (const line of lines) {
  const m = line.match(LINE_RE);
  if (!m) {
    kept.push(line);
    continue;
  }
  if (dryRun || ensureBucket(m[1])) {
    kept.push(line);
  } else {
    removed++;
    console.log(`r2-attachments: deploying without ATTACHMENTS for ${m[1]}; attachments answer 503 there`);
  }
}
if (removed > 0) writeFileSync(config, kept.join("\n"));
