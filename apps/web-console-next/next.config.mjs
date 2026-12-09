import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * The commit this build is made from, for Settings → About (up-messenger
 * design §3: the running build links to its own source, which the AGPL asks
 * of a network service).
 *
 * 1. NEXT_PUBLIC_BUILD_COMMIT, when whoever builds sets it;
 * 2. GITHUB_SHA: on the deploy run (a push to main) it is the commit being
 *    deployed. turbo.json lists it in the build task's `env`, so turbo passes
 *    it through and a build cached for another commit is never reused;
 * 3. `git rev-parse HEAD`, but only from a clean checkout: a tree with local
 *    changes is not the commit it sits on.
 *
 * Anything else is "" and About says the commit is unknown and links to the
 * repository. A value is never made up.
 */
function buildCommit() {
  const isCommit = (value) => /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
  for (const name of ["NEXT_PUBLIC_BUILD_COMMIT", "GITHUB_SHA"]) {
    const value = (process.env[name] ?? "").trim().toLowerCase();
    if (isCommit(value)) return value;
  }
  try {
    const git = (args) =>
      execFileSync("git", args, { cwd: __dirname, stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 })
        .toString()
        .trim();
    const head = git(["rev-parse", "HEAD"]).toLowerCase();
    if (isCommit(head) && git(["status", "--porcelain", "--untracked-files=no"]) === "") return head;
  } catch {
    // No git, or not a checkout (a source tarball): unknown.
  }
  return "";
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // `@saas/sdk` is a workspace-source package: its `package.json` exports
  // point at `./src/index.ts` and the file uses TS NodeNext-style `./*.js`
  // import specifiers that resolve to the sibling `.ts` source. Next's
  // webpack pipeline does not perform that pairing for source-mode workspace
  // deps, so register an extension alias and run the package through SWC.
  // `@saas/crypto` is the same kind of package, and is where the crypto Web
  // Worker and the WebAssembly module come from: webpack compiles the worker
  // entry it finds in `new Worker(new URL("./worker.ts", import.meta.url))`
  // and emits the `.wasm` as a hashed static asset.
  transpilePackages: ["@saas/sdk", "@saas/crypto"],
  webpack(config) {
    config.resolve = config.resolve || {};
    config.resolve.extensionAlias = {
      ...(config.resolve.extensionAlias || {}),
      ".js": [".ts", ".tsx", ".js"],
    };
    return config;
  },
  // `output: "standalone"` is required by the @opennextjs/cloudflare adapter,
  // which reads `.next/standalone/**` to bundle the server function before
  // emitting Pages-compatible assets into `.open-next/assets/**`.
  output: "standalone",
  // Trace from the monorepo root so the standalone build pulls in workspace
  // dependencies (e.g. @saas/contracts) instead of trying to resolve them
  // from the per-app node_modules.
  outputFileTracingRoot: path.join(__dirname, "../.."),
  typescript: {
    ignoreBuildErrors: false,
  },
  eslint: {
    // Lint runs separately via `pnpm lint`. Skip during `next build` to keep
    // the build deterministic across Node/ESLint flat-config quirks.
    ignoreDuringBuilds: true,
  },
  env: {
    NEXT_PUBLIC_DEPLOY_ENV: process.env.NEXT_PUBLIC_DEPLOY_ENV ?? "",
    // The M0 / Solo profile is OFF (up-messenger UP2): the API serves members
    // and invitations again, which the messenger's workspaces need. Build with
    // NEXT_PUBLIC_SOLO_MODE=true to hide them again. Must match SOLO_MODE in
    // api-edge, identity-worker and membership-worker.
    NEXT_PUBLIC_SOLO_MODE: process.env.NEXT_PUBLIC_SOLO_MODE ?? "false",
    NEXT_PUBLIC_BUILD_COMMIT: buildCommit(),
  },
};

export default nextConfig;
