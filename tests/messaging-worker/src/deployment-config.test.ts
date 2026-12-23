/**
 * Deployment-config tests for the messaging worker, and for the product
 * profile UP2 turns on: workspaces with members and invitations (SOLO_MODE
 * off in every Worker that reads it, and in the console's build default).
 *
 * They read the committed templates and render them from the offline wiring
 * fixture themselves, so they are hermetic on a fresh checkout.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { REPO_ROOT } from "./helpers";

function parseJsonc(raw: string): Record<string, unknown> {
  return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;
}

function read(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf-8");
}

function renderFromFixture(appDir: string): Record<string, unknown> {
  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "wire-render-")), "wrangler.jsonc");
  const result = spawnSync(
    process.execPath,
    [
      path.join(REPO_ROOT, "tooling", "wire", "render.mjs"),
      "--template",
      path.join(REPO_ROOT, appDir, "wrangler.template.jsonc"),
      "--out",
      outFile,
      "--map",
      path.join(REPO_ROOT, appDir, "wiring.fixture.json"),
    ],
    { encoding: "utf-8" },
  );
  if (result.status !== 0) throw new Error(`wire render failed for ${appDir}: ${result.stderr}`);
  return parseJsonc(fs.readFileSync(outFile, "utf-8"));
}

type Service = { binding: string; service: string };
type D1 = { binding: string; database_name?: string; database_id: string };
type DurableObjects = { bindings: Array<{ name: string; class_name: string; script_name?: string }> };
type Migration = { tag: string; new_sqlite_classes?: string[]; new_classes?: string[] };
type EnvBlock = {
  vars?: Record<string, string>;
  services?: Service[];
  d1_databases?: D1[];
  workers_dev?: boolean;
  durable_objects?: DurableObjects;
  migrations?: Migration[];
};
type Wrangler = {
  name: string;
  vars?: Record<string, string>;
  durable_objects?: DurableObjects;
  migrations?: Migration[];
  env: Record<string, EnvBlock>;
};

const D1_ID_RE = /^[0-9a-f]{32}$|^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe("messaging-worker deployment config", () => {
  const template = parseJsonc(read("apps/messaging-worker/wrangler.template.jsonc")) as unknown as Wrangler;
  const rendered = renderFromFixture("apps/messaging-worker") as unknown as Wrangler;

  it("keeps Workers Logs on, unsampled, in every environment (HD-4: the delivery-health queries read them)", () => {
    const config = rendered as unknown as { observability?: { enabled?: boolean; head_sampling_rate?: number }; env: Record<string, { observability?: unknown }> };
    expect(config.observability).toEqual({ enabled: true, head_sampling_rate: 1 });
    for (const env of ["stage", "prod"]) expect(config.env[env]!.observability).toBeUndefined();
  });

  it("is named for the fleet's worker prefix", () => {
    expect(template.name).toBe("up-messaging-worker");
  });

  it.each(["stage", "prod"])("binds the %s platform database by wiring token, never a literal id", (env) => {
    const db = template.env[env]!.d1_databases!.find((b) => b.binding === "PLATFORM_DB")!;
    expect(db.database_id).toBe(`@@wiring(cloudflare-d1/${env}:d1_database_id)@@`);
    expect(db.database_name).toBe(`up-${env}`);
    const renderedDb = rendered.env[env]!.d1_databases!.find((b) => b.binding === "PLATFORM_DB")!;
    expect(renderedDb.database_id).toMatch(D1_ID_RE);
  });

  it("renders different databases for stage and prod", () => {
    const id = (env: string) => rendered.env[env]!.d1_databases![0]!.database_id;
    expect(id("stage")).not.toBe(id("prod"));
  });

  it.each(["stage", "prod"])("binds membership and policy in %s, each to its own environment", (env) => {
    expect(template.env[env]!.services).toEqual([
      { binding: "MEMBERSHIP_WORKER", service: `up-membership-worker-${env}` },
      { binding: "POLICY_WORKER", service: `up-policy-worker-${env}` },
    ]);
  });

  it.each(["stage", "prod"])("binds the %s attachments bucket on one line the pre-deploy can drop (UP5)", (env) => {
    const raw = read("apps/messaging-worker/wrangler.template.jsonc");
    const line = `"r2_buckets": [{ "binding": "ATTACHMENTS", "bucket_name": "up-attachments-${env}" }],`;
    expect(raw.split("\n").filter((l) => l.trim() === line)).toHaveLength(1);
    expect((rendered.env[env] as unknown as { r2_buckets: unknown }).r2_buckets).toEqual([
      { binding: "ATTACHMENTS", bucket_name: `up-attachments-${env}` },
    ]);
    expect(read("apps/messaging-worker/component.yaml")).toContain("tooling/deploy/r2-attachments.mjs");
    // The deploy token has no R2 permission; the bucket-scoped r2-data token checks the bucket.
    expect(read("apps/messaging-worker/component.yaml")).toContain(
      'CLOUDFLARE_R2_TOKEN: "secret://ws_T1HM788Z/up/{{ .environment }}/CLOUDFLARE_R2_TOKEN"',
    );
    expect(read("tooling/deploy/r2-attachments.mjs")).toContain('"r2", "bucket", "info"');
  });

  it("generates the mesh signing key at deploy when the environment has none (up-mesh MS-4)", () => {
    const component = read("apps/messaging-worker/component.yaml");
    expect(component).toContain("tooling/deploy/mesh-signing-key.mjs --config wrangler.jsonc");
    // The key is a secret, never a var in the committed template.
    expect(read("apps/messaging-worker/wrangler.template.jsonc")).not.toContain("MESH_SIGNING_KEY");
  });

  it("generates the key that seals reports at deploy when the environment has none (up-safety SF-2)", () => {
    const component = read("apps/messaging-worker/component.yaml");
    expect(component).toContain("tooling/deploy/reports-key.mjs --config wrangler.jsonc");
    expect(read("apps/messaging-worker/wrangler.template.jsonc")).not.toContain("REPORTS_KEY");
    // The script names the secret and never prints a value.
    const script = read("tooling/deploy/reports-key.mjs");
    expect(script).toContain('const NAME = "REPORTS_KEY"');
    expect(script).not.toMatch(/console\.log\([^)]*newSigningKey/);
  });

  it("a lane sets only its own environment's secrets: no key script is told an environment by the command", () => {
    // Until 2026-12-23 each command said `--env prod`, the stage lane ran it as
    // written, and every new key went to the prod Worker; stage never got one.
    for (const file of ["apps/messaging-worker/component.yaml", "apps/bots-worker/component.yaml"]) {
      const line = read(file).split("\n").find((l) => l.trimStart().startsWith("preDeployCommand:"))!;
      expect(line).toMatch(/-key\.mjs/);
      expect(line).not.toMatch(/-key\.mjs[^&]*--env/);
    }
    const run = (script: string, args: string[], lane: string | undefined) => {
      const env: NodeJS.ProcessEnv = { ...process.env };
      delete env.ORUN_ENVIRONMENT;
      if (lane !== undefined) env.ORUN_ENVIRONMENT = lane;
      return spawnSync("node", [path.join(REPO_ROOT, "tooling/deploy", script), "--dry-run", ...args], { encoding: "utf8", env });
    };
    for (const script of ["reports-key.mjs", "mesh-signing-key.mjs", "bot-secrets-key.mjs"]) {
      // In a lane: that lane's environment.
      expect(run(script, [], "stage").stdout).toMatch(/would ensure \w+ exists on stage/);
      expect(run(script, [], "prod").stdout).toMatch(/would ensure \w+ exists on prod/);
      // The stage lane cannot be pointed at prod, nor prod at stage.
      const crossed = run(script, ["--env", "prod"], "stage");
      expect(crossed.status).toBe(1);
      expect(crossed.stderr).toContain("refused");
      expect(run(script, ["--env", "stage"], "prod").status).toBe(1);
      // No lane and no environment, or a lane with no Worker of its own: nothing is touched.
      expect(run(script, [], undefined).stdout).toContain("left alone");
      expect(run(script, [], "dev").stdout).toContain("left alone");
      // By hand, outside a lane, the environment has to be named.
      expect(run(script, ["--env", "stage"], undefined).stdout).toMatch(/exists on stage/);
      expect(run(script, ["--env", "production"], undefined).status).toBe(1);
    }
  });

  it.each(["stage", "prod"])("is not publicly routable in %s", (env) => {
    expect(template.env[env]!.workers_dev).toBe(false);
  });

  it("declares no secrets and no vars beyond the environment name", () => {
    for (const env of ["dev", "stage", "prod"]) {
      expect(Object.keys(template.env[env]!.vars ?? {})).toEqual(["ENVIRONMENT"]);
    }
    expect(read("apps/messaging-worker/component.yaml")).not.toContain("runtimeSecrets");
  });

  it("is registered as a component the way its neighbours are", () => {
    const component = read("apps/messaging-worker/component.yaml");
    expect(component).toContain("name: messaging-worker");
    expect(component).toContain("type: cloudflare-worker-turbo");
    expect(component).toContain("path: apps/messaging-worker");
    expect(component).toContain('turboFilter: "@saas/messaging-worker"');
    // Deploys on a merge to main, verifies on a pull request.
    expect(component).toContain("triggerRef: github-push-main");
    for (const dependency of ["membership-worker", "policy-worker", "cloudflare-d1", "db-migrate"]) {
      expect(component).toContain(`- component: ${dependency}`);
    }
    for (const page of ["overview", "architecture", "runbook"]) {
      expect(fs.existsSync(path.join(REPO_ROOT, "apps/messaging-worker/docs", `${page}.md`))).toBe(true);
    }
  });

  it("keeps its rendered wrangler.jsonc out of git", () => {
    expect(read(".gitignore")).toContain("apps/messaging-worker/wrangler.jsonc");
  });
  // ── The Mailbox Durable Object (UP3) ──────────────────────

  describe("the Mailbox Durable Object", () => {
    const blocks: Array<[string, { durable_objects?: DurableObjects; migrations?: Migration[] }]> = [
      ["top level", template],
      ["dev", template.env.dev!],
      ["stage", template.env.stage!],
      ["prod", template.env.prod!],
    ];

    it.each(blocks)("is bound as MAILBOX in %s, to the class in this Worker's own script", (_name, block) => {
      // wrangler inherits neither key into an environment: each must say it.
      expect(block.durable_objects).toEqual({ bindings: [{ name: "MAILBOX", class_name: "Mailbox" }] });
    });

    it.each(blocks)("is a SQLite-backed class in %s, the only kind the Workers Free plan allows", (_name, block) => {
      expect(block.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["Mailbox"] }]);
      // `new_classes` would create a key-value-backed class, which the free plan refuses.
      expect(JSON.stringify(block.migrations)).not.toContain("new_classes");
    });

    it("exports the class from the Worker's entry module, where the runtime looks for it", () => {
      expect(read("apps/messaging-worker/src/index.ts")).toMatch(/export \{ Mailbox \} from "\.\/mailbox\.js";/);
    });

    it("survives rendering: the deployable config carries the binding and the migration", () => {
      for (const env of ["stage", "prod"]) {
        expect(rendered.env[env]!.durable_objects!.bindings).toEqual([{ name: "MAILBOX", class_name: "Mailbox" }]);
        expect(rendered.env[env]!.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["Mailbox"] }]);
      }
    });

    it("needs no placeholder: it is not a service binding, so the fleet's stub step has nothing to create for it", () => {
      for (const env of ["stage", "prod"]) {
        const result = spawnSync(
          process.execPath,
          [path.join(REPO_ROOT, "tooling/deploy/fleet-stubs.mjs"), "--root", REPO_ROOT, "--env", env, "--list"],
          { encoding: "utf-8" },
        );
        expect(result.status).toBe(0);
        expect(result.stdout).not.toMatch(/mailbox/i);
        // And this change adds no service binding to the Worker: the two it had are the two it has.
        expect(template.env[env]!.services!.map((s) => s.binding)).toEqual(["MEMBERSHIP_WORKER", "POLICY_WORKER"]);
      }
    });

    it("never logs from the Mailbox, and never logs an envelope anywhere in the Worker", () => {
      expect(read("apps/messaging-worker/src/mailbox.ts")).not.toMatch(/console\.\w+\(/);
      const dir = path.join(REPO_ROOT, "apps/messaging-worker/src");
      const files = [
        ...fs.readdirSync(dir).map((f) => path.join(dir, f)),
        ...fs.readdirSync(path.join(dir, "handlers")).map((f) => path.join(dir, "handlers", f)),
      ].filter((f) => f.endsWith(".ts"));
      for (const file of files) {
        const source = fs.readFileSync(file, "utf-8");
        for (const call of source.match(/console\.\w+\([^;]*;/g) ?? []) {
          expect([path.basename(file), /ciphertext|envelope|body|publicKey|identityKey|ticket\b/.test(call)]).toEqual([
            path.basename(file),
            false,
          ]);
        }
      }
    });
  });

  describe("the Status sweep (UP7)", () => {
    const withTriggers = template as unknown as { triggers?: { crons?: string[] } };
    const renderedTriggers = rendered as unknown as { triggers?: { crons?: string[] }; env: Record<string, { triggers?: unknown }> };

    it("runs every ten minutes, inherited by every environment, and survives rendering", () => {
      expect(withTriggers.triggers).toEqual({ crons: ["*/10 * * * *"] });
      expect(renderedTriggers.triggers).toEqual({ crons: ["*/10 * * * *"] });
      // No environment overrides it (wrangler inherits `triggers`).
      for (const env of ["dev", "stage", "prod"]) expect(renderedTriggers.env[env]!.triggers).toBeUndefined();
    });

    it("has a scheduled handler on the Worker's entry module", () => {
      expect(read("apps/messaging-worker/src/index.ts")).toMatch(/async scheduled\(/);
    });
  });
});

describe("api-edge reaches the messaging worker", () => {
  const edge = parseJsonc(read("apps/api-edge/wrangler.template.jsonc")) as unknown as Wrangler;

  it.each(["stage", "prod"])("binds MESSAGING_WORKER in %s to that environment's worker", (env) => {
    const binding = edge.env[env]!.services!.find((s) => s.binding === "MESSAGING_WORKER");
    expect(binding).toEqual({ binding: "MESSAGING_WORKER", service: `up-messaging-worker-${env}` });
  });

  it("declares the dependency, so the catalog and the plan know the edge", () => {
    expect(read("apps/api-edge/component.yaml")).toContain("- component: messaging-worker");
  });

  it.each(["stage", "prod"])(
    "is a binding target the fleet's placeholder step knows in %s (so the edge's first deploy cannot fail on it)",
    (env) => {
      const result = spawnSync(
        process.execPath,
        [path.join(REPO_ROOT, "tooling/deploy/fleet-stubs.mjs"), "--root", REPO_ROOT, "--env", env, "--list"],
        { encoding: "utf-8" },
      );
      expect(result.status).toBe(0);
      expect(result.stdout.split("\n")).toContain(`up-messaging-worker-${env}`);
    },
  );
});

describe("the product profile: workspaces with members and invitations", () => {
  const SOLO_WORKERS = ["apps/api-edge", "apps/identity-worker", "apps/membership-worker"];

  it.each(SOLO_WORKERS)("%s ships SOLO_MODE off in every environment", (app) => {
    const template = parseJsonc(read(`${app}/wrangler.template.jsonc`)) as unknown as Wrangler;
    expect(template.vars?.SOLO_MODE).toBe("false");
    for (const env of ["dev", "stage", "prod"]) {
      expect([app, env, template.env[env]!.vars?.SOLO_MODE]).toEqual([app, env, "false"]);
    }
  });

  it("no worker template anywhere still turns the solo profile on", () => {
    const apps = fs.readdirSync(path.join(REPO_ROOT, "apps"));
    for (const app of apps) {
      const file = path.join(REPO_ROOT, "apps", app, "wrangler.template.jsonc");
      if (!fs.existsSync(file)) continue;
      expect([app, /"SOLO_MODE"\s*:\s*"true"/.test(fs.readFileSync(file, "utf-8"))]).toEqual([app, false]);
    }
  });

  it("the console builds with the solo profile off unless told otherwise", () => {
    expect(read("apps/web-console-next/next.config.mjs")).toContain(
      'NEXT_PUBLIC_SOLO_MODE: process.env.NEXT_PUBLIC_SOLO_MODE ?? "false"',
    );
  });
});
