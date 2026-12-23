/**
 * up-safety SF-3: app lock's rules. When Up locks, how a passcode is kept
 * and checked, how wrong tries slow down, and what is kept on the device.
 */
import {
  FREE_TRIES,
  LOCK_DELAYS,
  LOCK_OFF,
  MAX_WAIT_MS,
  NO_TRIES,
  afterWrongTry,
  checkPasscode,
  lockAwayKey,
  lockDelayLabel,
  lockHeldKey,
  lockSettingsKey,
  lockTriesKey,
  makeVerifier,
  noteAway,
  passcodeProblem,
  readAwaySince,
  readHeld,
  readLockSettings,
  readTries,
  shouldLock,
  waitLeftMs,
  writeHeld,
  writeLockSettings,
  writeTries,
  type LockSettings,
  type LockStorage,
} from "@web-console-next/lib/up/safety/app-lock";

const USER = "usr_000000000000000000000000000000aa";
const MIN = 60_000;
// Few iterations: these tests are about the rules, not the cost.
const FAST = 1000;

function memory(): LockStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
    removeItem: (key) => void data.delete(key),
  };
}

describe("when Up locks", () => {
  const on = (delayMinutes: LockSettings["delayMinutes"]): LockSettings => ({ enabled: true, delayMinutes });
  const now = 1_800_000_000_000;

  it("never, when the lock is off", () => {
    expect(shouldLock(LOCK_OFF, null, now)).toBe(false);
    expect(shouldLock(LOCK_OFF, now - 90 * MIN, now)).toBe(false);
  });

  it("at once: whenever it has been away at all, and at every start", () => {
    expect(shouldLock(on(0), now - 1, now)).toBe(true);
    expect(shouldLock(on(0), now, now)).toBe(true);
    expect(shouldLock(on(0), null, now)).toBe(true);
  });

  it("after 1, 5 or 30 minutes away, and not a moment before", () => {
    for (const minutes of [1, 5, 30] as const) {
      expect(shouldLock(on(minutes), now - minutes * MIN + 1, now)).toBe(false);
      expect(shouldLock(on(minutes), now - minutes * MIN, now)).toBe(true);
      expect(shouldLock(on(minutes), now - 24 * 60 * MIN, now)).toBe(true);
    }
    expect(LOCK_DELAYS).toEqual([0, 1, 5, 30]);
    expect(LOCK_DELAYS.map(lockDelayLabel)).toEqual(["At once", "After 1 minute", "After 5 minutes", "After 30 minutes"]);
  });

  it("not knowing when it was left is locked, and so is a clock that went backwards", () => {
    expect(shouldLock(on(30), null, now)).toBe(true);
    expect(shouldLock(on(30), now + 10 * MIN, now)).toBe(true);
  });
});

describe("the web's passcode", () => {
  it("is six digits or more, digits only, and not an obvious one", () => {
    expect(passcodeProblem("482913")).toBeNull();
    expect(passcodeProblem("4829130057")).toBeNull();
    for (const bad of ["", "12345", "48291a", "482 913", "111111", "000000000", "123456", "234567", "987654", "0".repeat(33)]) {
      expect([bad, passcodeProblem(bad) === null]).toEqual([bad, false]);
    }
  });

  it("is kept as a salted verifier, never as itself, and only the right passcode checks", async () => {
    const verifier = await makeVerifier("482913", FAST);
    expect(JSON.stringify(verifier)).not.toContain("482913");
    expect(Buffer.from(verifier.salt, "base64")).toHaveLength(16);
    expect(Buffer.from(verifier.hash, "base64")).toHaveLength(32);
    expect(await checkPasscode("482913", verifier)).toBe(true);
    for (const wrong of ["482914", "48291", "4829130", ""]) expect(await checkPasscode(wrong, verifier)).toBe(false);
    // The same passcode twice gives two different verifiers (its own salt each time).
    const again = await makeVerifier("482913", FAST);
    expect(again.hash).not.toBe(verifier.hash);
    expect(await checkPasscode("482913", again)).toBe(true);
    // A damaged verifier checks nothing.
    expect(await checkPasscode("482913", { ...verifier, hash: "not base64 !" })).toBe(false);
  });

  it("wrong tries: four are free, then each wait doubles from 30 seconds up to five minutes", () => {
    const now = 1_800_000_000_000;
    let state = NO_TRIES;
    for (let i = 1; i < FREE_TRIES; i += 1) {
      state = afterWrongTry(state, now);
      expect(waitLeftMs(state, now)).toBe(0);
    }
    const waits: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      state = afterWrongTry(state, now);
      waits.push(waitLeftMs(state, now));
    }
    expect(waits).toEqual([30_000, 60_000, 120_000, 240_000, MAX_WAIT_MS, MAX_WAIT_MS]);
    expect(waitLeftMs(state, now + MAX_WAIT_MS)).toBe(0);
  });
});

describe("what is kept on the device", () => {
  it("settings round-trip; turning the lock off removes everything it kept", async () => {
    const store = memory();
    expect(readLockSettings(store, USER)).toEqual(LOCK_OFF);
    const settings: LockSettings = { enabled: true, delayMinutes: 5, verifier: await makeVerifier("482913", FAST) };
    writeLockSettings(store, USER, settings);
    expect(readLockSettings(store, USER)).toEqual(settings);
    noteAway(store, USER, 123);
    writeTries(store, USER, { failed: 2, waitUntil: 0 });
    expect(readAwaySince(store, USER)).toBe(123);
    expect(readTries(store, USER)).toEqual({ failed: 2, waitUntil: 0 });
    // Kept under the member's own keys, so another account in this browser has its own lock.
    expect([...store.data.keys()].sort()).toEqual([lockAwayKey(USER), lockTriesKey(USER), lockSettingsKey(USER)].sort());
    expect(readLockSettings(store, "usr_someone_else")).toEqual(LOCK_OFF);

    writeLockSettings(store, USER, LOCK_OFF);
    expect(store.data.size).toBe(0);
  });

  it("a locked screen is remembered, so a reload stays locked; nothing is written once the lock is off or wiped", async () => {
    const store = memory();
    // Nothing to note for a lock that is off.
    noteAway(store, USER, 5);
    writeHeld(store, USER, true);
    expect(store.data.size).toBe(0);
    expect(readHeld(store, USER)).toBe(false);

    writeLockSettings(store, USER, { enabled: true, delayMinutes: 30, verifier: await makeVerifier("482913", FAST) });
    writeHeld(store, USER, true);
    expect(readHeld(store, USER)).toBe(true);
    expect(store.getItem(lockHeldKey(USER))).toBe("1");
    writeHeld(store, USER, false);
    expect(readHeld(store, USER)).toBe(false);

    // After a wipe (storage cleared), the page leaving writes nothing back.
    writeHeld(store, USER, true);
    store.data.clear();
    noteAway(store, USER, 9);
    writeHeld(store, USER, true);
    expect(store.data.size).toBe(0);
  });

  it("reads damaged or strange values as the safe thing", () => {
    const store = memory();
    store.setItem(lockSettingsKey(USER), "{not json");
    expect(readLockSettings(store, USER)).toEqual(LOCK_OFF);
    store.setItem(lockSettingsKey(USER), JSON.stringify({ enabled: true, delayMinutes: 7, verifier: { salt: 1 } }));
    // An unknown delay is "at once"; a broken verifier is dropped.
    expect(readLockSettings(store, USER)).toEqual({ enabled: true, delayMinutes: 0 });
    store.setItem(lockAwayKey(USER), "soon");
    expect(readAwaySince(store, USER)).toBeNull();
    store.setItem(lockTriesKey(USER), "[]");
    expect(readTries(store, USER)).toEqual(NO_TRIES);
    writeTries(store, USER, NO_TRIES);
    expect(store.getItem(lockTriesKey(USER))).toBeNull();
  });

  it("a storage that refuses does not throw", () => {
    const refusing: LockStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readLockSettings(refusing, USER)).toEqual(LOCK_OFF);
    expect(readAwaySince(refusing, USER)).toBeNull();
    expect(readTries(refusing, USER)).toEqual(NO_TRIES);
    expect(() => writeLockSettings(refusing, USER, { enabled: true, delayMinutes: 0 })).not.toThrow();
    expect(() => noteAway(refusing, USER, 1)).not.toThrow();
    expect(() => writeTries(refusing, USER, { failed: 1, waitUntil: 0 })).not.toThrow();
  });
});
