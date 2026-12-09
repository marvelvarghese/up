import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
    // and invitations again, so the console shows the multi-tenant baseline
    // (organizations, members, invitations). Build with
    // NEXT_PUBLIC_SOLO_MODE=true to hide them again. Must match SOLO_MODE in
    // api-edge, identity-worker and membership-worker.
    NEXT_PUBLIC_SOLO_MODE: process.env.NEXT_PUBLIC_SOLO_MODE ?? "false",
  },
};

export default nextConfig;
