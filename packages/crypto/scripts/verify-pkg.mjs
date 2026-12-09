#!/usr/bin/env node
// Is one build of the module byte-for-byte another?
//
//   node scripts/verify-pkg.mjs                 pkg/ matches its own SHA256SUMS
//   node scripts/verify-pkg.mjs <fresh-dir>     ...and <fresh-dir> (a build made
//                                               just now, from source) is identical
//
// CI runs the second form: the committed module must be exactly what the
// pinned toolchain produces from the pinned libsignal tag, or the job fails.
// Node only; no dependencies.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const committed = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "pkg");
const fresh = process.argv[2] ? path.resolve(process.argv[2]) : undefined;

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");

function sums(dir) {
  return new Map(
    readFileSync(path.join(dir, "SHA256SUMS"), "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const [digest, name] = line.trim().split(/\s+/);
        return [name, digest];
      }),
  );
}

let failed = false;
const fail = (message) => {
  console.error(`✕ ${message}`);
  failed = true;
};

const recorded = sums(committed);
for (const [name, digest] of recorded) {
  const actual = sha256(path.join(committed, name));
  if (actual !== digest) fail(`pkg/${name} is ${actual}, but pkg/SHA256SUMS records ${digest}`);
}

if (fresh) {
  const built = sums(fresh);
  for (const name of new Set([...recorded.keys(), ...built.keys()])) {
    const want = recorded.get(name);
    const got = built.has(name) ? sha256(path.join(fresh, name)) : undefined;
    if (want === got) console.log(`✓ ${name}  ${got}`);
    else fail(`${name}: committed ${want ?? "(absent)"}, built from source ${got ?? "(absent)"}`);
  }
}

if (failed) {
  console.error(
    fresh
      ? "\nThe committed pkg/ is not what the source builds. Rebuild it (pnpm --filter @saas/crypto build:wasm) or take the artifact this job uploaded, and commit it."
      : "\npkg/ does not match its SHA256SUMS: it was edited by hand or half-committed.",
  );
  process.exit(1);
}
console.log(fresh ? "✓ the committed module is the one the source builds" : "✓ pkg/ matches its SHA256SUMS");
