#!/usr/bin/env node
// Pre-deploy for messaging-worker (up-messenger UP5): make sure the R2 bucket
// of encrypted attachments exists for every environment the rendered
// wrangler.jsonc binds one in, creating it with the run's brokered Cloudflare
// credentials.
//
// THE R2 TOKEN. The deploy token (Orunbase's `workers-deploy` template)
// carries no R2 permission: it can deploy a Worker that binds a bucket, but
// cannot see one. CLOUDFLARE_R2_TOKEN, brokered from the `r2-data` template
// and limited to the up-attachments buckets, is what this script checks a
// bucket with (`wrangler r2 bucket info`). Without it, the deploy token is
// tried as before.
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

/** Wrangler under the bucket-scoped R2 token, never printed. */
function wranglerR2(...rest) {
  const env = { ...process.env, CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_R2_TOKEN };
  return execFileSync("pnpm", ["exec", "wrangler", ...rest], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env });
}

const ANSI_RE = /\u001b\[[0-9;]*m/g;

/**
 * Why wrangler failed, in its own words: every non-empty line of its error
 * output without colour codes, the Cloudflare API code included (for example
 * 10042, R2 not enabled on the account, or 10000, a token without R2
 * permission). Wrangler prints the account id only as part of an API path,
 * and CI masks it as a secret.
 */
function reason(error) {
  const text = `${error?.stderr ?? ""}\n${error?.stdout ?? ""}`.replace(ANSI_RE, "");
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !/^(🪵|Logs were written|If you think this is a bug|⛅️|─+$)/.test(l));
  return lines.length > 0 ? lines.slice(0, 12).map((l) => l.slice(0, 300)) : [String(error?.message ?? "unknown error").slice(0, 300)];
}

function ensureBucket(name) {
  if (process.env.CLOUDFLARE_R2_TOKEN) {
    try {
      wranglerR2("r2", "bucket", "info", name);
      console.log(`r2-attachments: ${name} exists (checked with the R2 token)`);
      return true;
    } catch (error) {
      console.log(`r2-attachments: ${name} not reachable with the R2 token`);
      for (const line of reason(error)) console.log(`r2-attachments:   ${line}`);
      return false;
    }
  }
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
    console.log(`r2-attachments: ${name} unavailable`);
    for (const line of reason(error)) console.log(`r2-attachments:   ${line}`);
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
