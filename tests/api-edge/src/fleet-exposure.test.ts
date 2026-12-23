/**
 * Which Workers are on the public internet (up-messenger UP-6, risk UP-M).
 *
 * Every bounded-context Worker takes the acting identity from headers its
 * caller sets (`x-actor-subject-id`, `x-internal-caller`). That is sound only
 * while the sole callers are the fleet's own Workers, over service bindings.
 * identity-worker shipped without `workers_dev: false` and answered on
 * workers.dev, where anyone could set those headers.
 *
 * This test is the guard: in stage and prod ONLY `api-edge` and the two
 * sites (`web-console-next`, and `bot-studio` since up-bots BT-5) may be
 * public. The sites are static pages that call `api-edge` like any browser:
 * they read no actor header and hold no service binding (checked below). It reads the committed templates, the
 * files a deploy renders, so it fails on the pull request that would expose a
 * Worker rather than after the deploy that did.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const APPS = path.join(REPO_ROOT, "apps");

/** The only Workers that may answer a request from the internet. */
const PUBLIC_WORKERS = ["api-edge", "bot-studio", "web-console-next"];
/** The public Workers that are sites: pages and assets, with no way into the fleet. */
const PUBLIC_SITES = ["bot-studio"];
const DEPLOYED_ENVIRONMENTS = ["stage", "prod"] as const;

type Service = { binding: string; service: string };
type EnvBlock = {
  workers_dev?: boolean;
  preview_urls?: boolean;
  routes?: unknown;
  route?: unknown;
  vars?: Record<string, string>;
  services?: Service[];
};
type Wrangler = { name: string; workers_dev?: boolean; preview_urls?: boolean; routes?: unknown; route?: unknown; env?: Record<string, EnvBlock> };

// JSONC → JSON: drop comments outside strings, then trailing commas.
function parseJsonc(text: string): Wrangler {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      out += c;
      if (c === "\\") out += text[++i] ?? "";
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (c === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += c;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")) as Wrangler;
}

/** The committed deploy config of an app: its template if it has one, else its wrangler.jsonc. */
function shippedConfig(app: string): Wrangler | null {
  for (const file of ["wrangler.template.jsonc", "wrangler.jsonc"]) {
    const full = path.join(APPS, app, file);
    if (file === "wrangler.jsonc" && fs.existsSync(path.join(APPS, app, "wrangler.template.jsonc"))) continue;
    if (fs.existsSync(full)) return parseJsonc(fs.readFileSync(full, "utf-8"));
  }
  return null;
}

// Apps that are not Workers: the native shell (up-mesh MS-3) is a Capacitor
// project that ships to the app stores and serves nothing.
const NATIVE_APPS = ["mobile"];
const apps = fs
  .readdirSync(APPS)
  .filter((app) => fs.statSync(path.join(APPS, app)).isDirectory() && !NATIVE_APPS.includes(app))
  .sort();
const privateWorkers = apps.filter((app) => !PUBLIC_WORKERS.includes(app));

describe("only api-edge and the web app are public", () => {
  it("the native app is not a Worker and deploys nothing", () => {
    for (const app of NATIVE_APPS) {
      expect(fs.existsSync(path.join(APPS, app, "capacitor.config.ts"))).toBe(true);
      expect(shippedConfig(app)).toBeNull();
    }
  });

  it("every app is a Worker this test can read", () => {
    for (const app of apps) expect([app, shippedConfig(app) !== null]).toEqual([app, true]);
    expect(apps).toEqual(expect.arrayContaining(PUBLIC_WORKERS));
    // The fleet as it stands. A new Worker lands in `privateWorkers` by
    // default and must then pass every check below.
    expect(privateWorkers).toEqual([
      "admin-worker",
      "billing-worker",
      "bots-worker",
      "config-worker",
      "events-worker",
      "identity-worker",
      "integrations-worker",
      "membership-worker",
      "messaging-worker",
      "metering-worker",
      "notifications-worker",
      "policy-worker",
      "projects-worker",
      "webhooks-worker",
    ]);
  });

  describe.each(DEPLOYED_ENVIRONMENTS)("in %s", (env) => {
    it.each(privateWorkers)("%s is off workers.dev", (app) => {
      const config = shippedConfig(app)!;
      // An environment does not inherit a top-level `workers_dev: false` by
      // accident here: it must say so itself.
      expect([app, env, config.env?.[env]?.workers_dev]).toEqual([app, env, false]);
    });

    it.each(privateWorkers)("%s has no preview URL, route or custom domain", (app) => {
      const config = shippedConfig(app)!;
      const block = config.env?.[env] ?? {};
      // Preview URLs follow `workers_dev` unless set; `true` would reopen the door.
      expect([app, env, block.preview_urls === true || config.preview_urls === true]).toEqual([app, env, false]);
      expect([app, env, block.routes ?? block.route ?? config.routes ?? config.route]).toEqual([app, env, undefined]);
    });

    it("the public Workers are the ones that are meant to be", () => {
      for (const app of PUBLIC_WORKERS) {
        const config = shippedConfig(app)!;
        // Public means: not switched off. (Wrangler's default is on.)
        expect([app, env, config.env?.[env]?.workers_dev ?? config.workers_dev ?? true]).toEqual([app, env, true]);
      }
    });
  });

  it("a public site holds no service binding and no database: it reaches the fleet only through api-edge", () => {
    for (const app of PUBLIC_SITES) {
      const text = fs.readFileSync(path.join(APPS, app, "wrangler.jsonc"), "utf-8");
      const config = shippedConfig(app)! as Wrangler & Record<string, unknown>;
      for (const key of ["services", "d1_databases", "kv_namespaces", "r2_buckets", "durable_objects", "queues"]) {
        expect([app, key, config[key]]).toEqual([app, key, undefined]);
        expect([app, key, text.includes(`"${key}"`)]).toEqual([app, key, false]);
      }
    }
  });

  it("identity-worker, the one that was public, says so explicitly for previews too", () => {
    const config = shippedConfig("identity-worker")!;
    for (const env of DEPLOYED_ENVIRONMENTS) {
      expect(config.env![env]!.workers_dev).toBe(false);
      expect(config.env![env]!.preview_urls).toBe(false);
    }
  });
});

describe("nothing depends on identity-worker having a public address", () => {
  const identity = shippedConfig("identity-worker")!;

  it.each(DEPLOYED_ENVIRONMENTS)("OAuth callbacks in %s are built on the edge's origin", (env) => {
    expect(identity.env![env]!.vars!.OAUTH_REDIRECT_BASE_URL).toBe(`https://up-api-edge-${env}.cookpool.workers.dev`);
  });

  it.each(DEPLOYED_ENVIRONMENTS)("the edge reaches it in %s by service binding, by name", (env) => {
    const edge = shippedConfig("api-edge")!;
    expect(edge.env![env]!.services).toContainEqual({ binding: "IDENTITY_WORKER", service: `up-identity-worker-${env}` });
  });

  it("no committed file names its workers.dev address", () => {
    const offenders: string[] = [];
    const skip = new Set(["node_modules", ".git", ".next", ".open-next", "dist", ".turbo", ".wrangler", "pkg", "target", "build", ".gradle", "out-mobile"]);
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs|js|json|jsonc|ya?ml|md)$/.test(entry.name) && fs.statSync(full).size < 2_000_000) {
          if (/identity-worker[a-z0-9-]*\.[a-z0-9-]+\.workers\.dev/i.test(fs.readFileSync(full, "utf-8"))) {
            offenders.push(path.relative(REPO_ROOT, full));
          }
        }
      }
    };
    for (const top of ["apps", "packages", "tooling", "infra", "ai", ".github", "intent.yaml", "README.md", "AGENTS.md"]) {
      const full = path.join(REPO_ROOT, top);
      if (!fs.existsSync(full)) continue;
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/identity-worker[a-z0-9-]*\.[a-z0-9-]+\.workers\.dev/i.test(fs.readFileSync(full, "utf-8"))) offenders.push(top);
    }
    expect(offenders).toEqual([]);
  });
});

describe("membership-worker's new wiring (the directory)", () => {
  const membership = shippedConfig("membership-worker")!;

  it.each(DEPLOYED_ENVIRONMENTS)("binds identity-worker in %s, each to its own environment", (env) => {
    expect(membership.env![env]!.services).toContainEqual({
      binding: "IDENTITY_WORKER",
      service: `up-identity-worker-${env}`,
    });
  });

  it.each(DEPLOYED_ENVIRONMENTS)("builds join links in %s on that environment's web app, the origin the edge allows", (env) => {
    const origin = membership.env![env]!.vars!.CONSOLE_ORIGIN!;
    expect(origin).toBe(`https://up-web-console-next-${env}.cookpool.workers.dev`);
    const identity = shippedConfig("identity-worker")!;
    expect(identity.env![env]!.vars!.OAUTH_ALLOWED_CONSOLE_ORIGINS!.split(",")).toContain(origin);
  });

  it("declares the dependency", () => {
    expect(fs.readFileSync(path.join(APPS, "membership-worker/component.yaml"), "utf-8")).toContain(
      "- component: identity-worker",
    );
  });
});
