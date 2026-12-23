/// <reference types="@cloudflare/workers-types" />
// Shared test harness: a D1 binding and a Durable Object runtime over Node's
// SQLite, with every migration applied.
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { D1ApiAdapter } from "@saas/db/runner";
import type { D1Binding } from "@saas/db/d1";

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_ROOT = resolve(__dirname, "../../..", "packages/db/src/migrations");

export function migrated(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  for (const dir of readdirSync(MIGRATIONS_ROOT).filter((d) => existsSync(join(MIGRATIONS_ROOT, d, "up.sql"))).sort()) {
    for (const statement of D1ApiAdapter.splitStatements(readFileSync(join(MIGRATIONS_ROOT, dir, "up.sql"), "utf8"))) {
      db.exec(statement);
    }
  }
  return db;
}

/** A D1 binding over node:sqlite, with batch() atomic as D1's is. */
export function d1(db: DatabaseSync): D1Binding {
  const prepare = (query: string) => {
    let bound: unknown[] = [];
    const statement = {
      bind(...values: unknown[]) {
        bound = values;
        return statement;
      },
      all<T>() {
        return Promise.resolve({ results: db.prepare(query).all(...(bound as never[])) as T[], success: true });
      },
      _run() {
        return { results: db.prepare(query).all(...(bound as never[])), success: true };
      },
    };
    return statement;
  };
  return {
    prepare,
    async batch(statements: { _run(): unknown }[]) {
      db.exec("BEGIN");
      try {
        const out = statements.map((s) => s._run());
        db.exec("COMMIT");
        return out;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Binding;
}


/**
 * Durable Objects over SQLite: one database per object name. By default one
 * live instance per name, as the runtime keeps an object while it is busy
 * (a held poll is woken by the same instance's append). `evict()` drops the
 * instances, as the runtime may between any two requests: everything must
 * still be there afterwards, because it lives in SQLite.
 */
export class FakeNamespace<T extends { fetch(request: Request): Promise<Response> }> {
  private readonly dbs = new Map<string, DatabaseSync>();
  private readonly live = new Map<string, T>();
  /** The alarm each object last set (ms), or null. */
  readonly alarms = new Map<string, number | null>();
  constructor(
    private readonly make: (state: {
      storage: {
        sql: { exec(q: string, ...b: unknown[]): { toArray(): Record<string, unknown>[] } };
        setAlarm(at: number): void;
        getAlarm(): number | null;
        deleteAlarm(): void;
      };
    }) => T,
  ) {}

  idFromName(name: string): DurableObjectId {
    return { toString: () => name, name } as unknown as DurableObjectId;
  }

  evict(): void {
    this.live.clear();
  }

  /** What every object of this class has stored, read straight from its SQLite (for "is it really gone" checks). */
  stored(query: string): Record<string, unknown>[] {
    return [...this.dbs.values()].flatMap((db) => {
      try {
        return db.prepare(query).all() as Record<string, unknown>[];
      } catch {
        return []; // an object that never made that table
      }
    });
  }

  /** When false, due alarms wait for `runDue`, so a test can look between a request and its alarm. */
  autoAlarms = true;

  /** Run the object's alarm while one is due, as the runtime would straight after the request that set it. */
  async runDue(name: string, force = false): Promise<number> {
    let runs = 0;
    while ((this.autoAlarms || force) && runs < 100) {
      const at = this.alarms.get(name) ?? null;
      const object = this.instance(name) as T & { alarm?: () => Promise<void> };
      if (at === null || at > Date.now() || !object.alarm) break;
      this.alarms.set(name, null);
      await object.alarm();
      runs += 1;
    }
    return runs;
  }

  instance(name: string): T {
    const existing = this.live.get(name);
    if (existing) return existing;
    let db = this.dbs.get(name);
    if (!db) {
      db = new DatabaseSync(":memory:");
      this.dbs.set(name, db);
    }
    const sqlite = db;
    const made = this.make({
      storage: {
        sql: {
          exec: (query: string, ...bindings: unknown[]) => {
            const rows = sqlite.prepare(query).all(...(bindings as never[])) as Record<string, unknown>[];
            return { toArray: () => rows };
          },
        },
        setAlarm: (at: number) => {
          this.alarms.set(name, at);
        },
        getAlarm: () => this.alarms.get(name) ?? null,
        deleteAlarm: () => {
          this.alarms.set(name, null);
        },
      },
    });
    this.live.set(name, made);
    return made;
  }

  get(id: DurableObjectId): DurableObjectStub {
    const name = id.toString();
    return {
      fetch: async (input: string, init?: RequestInit) => {
        const response = await this.instance(name).fetch(new Request(input, init));
        await this.runDue(name);
        return response;
      },
    } as unknown as DurableObjectStub;
  }

  names(): string[] {
    return [...this.dbs.keys()];
  }
}
