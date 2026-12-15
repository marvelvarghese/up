import { KNOWN_DATABASES, onPanicWipe, panicWipe, type WipeTargets } from "@web-console-next/lib/up/panic-wipe";

// up-mesh MS-11: the panic wipe deletes every database, store and cache, after closing what holds them.

function fakes(names: string[] | null) {
  const log: string[] = [];
  const targets: WipeTargets = {
    indexedDB: {
      ...(names ? { databases: async () => names.map((name) => ({ name })) } : {}),
      deleteDatabase: (name: string) => {
        log.push(`delete ${name}`);
        const request = {} as IDBOpenDBRequest;
        setTimeout(() => request.onsuccess?.call(request, new Event("success")), 0);
        return request;
      },
    },
    localStorage: { clear: () => void log.push("localStorage") },
    sessionStorage: { clear: () => void log.push("sessionStorage") },
    caches: { keys: async () => ["up-photos-v1", "shell"], delete: async (k: string) => (log.push(`cache ${k}`), true) },
  };
  return { log, targets };
}

describe("panicWipe", () => {
  it("closes what holds data open, then deletes every database, both storages and every cache", async () => {
    const { log, targets } = fakes(["up-crypto", "up-messages.org.usr", "something-else"]);
    const off = onPanicWipe(async () => void log.push("close store"));
    const result = await panicWipe(targets);
    off();
    expect(log[0]).toBe("close store");
    expect(log).toEqual(
      expect.arrayContaining(["delete up-crypto", "delete up-messages.org.usr", "delete something-else", "localStorage", "sessionStorage", "cache up-photos-v1", "cache shell"]),
    );
    expect(result.databases).toEqual(["up-crypto", "up-messages.org.usr", "something-else"]);
  });

  it("deletes the databases it knows of where the browser cannot list them, and wipes even if a hook fails", async () => {
    const { log, targets } = fakes(null);
    const off = onPanicWipe(() => {
      throw new Error("already closed");
    });
    await panicWipe(targets);
    off();
    for (const name of KNOWN_DATABASES) expect(log).toContain(`delete ${name}`);
    expect(log).toContain("localStorage");
  });
});
