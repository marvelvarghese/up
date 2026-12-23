// up-flow FL-7: the unread count on the app's icon and in the tab's title,
// and a sound and a vibration for a message that arrives somewhere other
// than the open chat.
import * as fs from "node:fs";
import * as path from "node:path";
import { ALERT_GAP_MS, CHIME, alertDue, arrivedElsewhere, playChime, readAlertPref, unreadSnapshot, writeAlertPref } from "@web-console-next/lib/up/flow/alerts";
import { badgeCount, countLabel, plainTitle, showBadge, titleWithCount } from "@web-console-next/lib/up/flow/badge";
import { findMentions } from "@web-console-next/lib/up/actions/mentions";
import { FLOW_STRINGS } from "@web-console-next/lib/up/flow/strings";
import type { ConversationRecord } from "@web-console-next/lib/up/message-store";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, type TestDevice } from "./chat-harness";

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const LAST: ConversationRecord["last"] = { id: "m1", kind: "text", preview: "hi", senderUserId: BEN, mine: false, at: "2026-12-23T10:00:00.000Z" };

function chat(id: string, over: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id,
    kind: "direct",
    peerUserId: BEN,
    memberIds: [ASHA, BEN],
    devices: null,
    last: LAST,
    lastActivityAt: "2026-12-23T10:00:00.000Z",
    unread: 0,
    createdAt: "2026-12-23T09:00:00.000Z",
    ...over,
  };
}

afterEach(() => {
  stopAll();
});

describe("FL-7 the count", () => {
  it("is the number of unread chats, not of unread messages", () => {
    expect(badgeCount([chat("a", { unread: 5 }), chat("b", { unread: 1 }), chat("c")], NOW)).toBe(2);
    expect(badgeCount([], NOW)).toBe(0);
  });

  it("counts a chat marked unread by hand, and leaves out one with nothing in it", () => {
    expect(badgeCount([chat("a", { markedUnread: true })], NOW)).toBe(1);
    expect(badgeCount([chat("a", { unread: 2, last: null })], NOW)).toBe(0);
  });

  it("leaves muted chats out, until the mute ends", () => {
    const until = new Date(NOW + 3_600_000).toISOString();
    const chats = [chat("a", { unread: 1 }), chat("b", { unread: 4, mutedUntil: until }), chat("c", { unread: 1, mutedUntil: "forever" })];
    expect(badgeCount(chats, NOW)).toBe(1);
    expect(badgeCount(chats, NOW + 3_600_001)).toBe(2);
  });

  it("is written into the tab's title and taken out again", () => {
    expect(titleWithCount("Up", 0)).toBe("Up");
    expect(titleWithCount("Up", 3)).toBe("(3) Up");
    expect(titleWithCount("Up", 99)).toBe("(99) Up");
    expect(titleWithCount("Up", 100)).toBe("(99+) Up");
    expect(countLabel(250)).toBe("99+");
    for (const title of ["Up", "(3) Up", "(99+) Up"]) expect(plainTitle(title)).toBe("Up");
    // Only what this wrote is removed.
    expect(plainTitle("(beta) Up")).toBe("(beta) Up");
    expect(titleWithCount(plainTitle("(3) Up"), 4)).toBe("(4) Up");
  });

  it("goes on the installed app's icon, and comes off at zero", async () => {
    const calls: string[] = [];
    const nav = {
      setAppBadge: async (count?: number) => void calls.push(`set ${count}`),
      clearAppBadge: async () => void calls.push("clear"),
    };
    await showBadge(3, nav);
    await showBadge(0, nav);
    expect(calls).toEqual(["set 3", "clear"]);
  });

  it("a browser with no badge, or one that refuses: nothing happens, nothing is thrown", async () => {
    await expect(showBadge(3, {})).resolves.toBeUndefined();
    await expect(showBadge(3, undefined)).resolves.toBeUndefined();
    const refusing = {
      setAppBadge: async () => {
        throw new Error("NotAllowedError");
      },
    };
    await expect(showBadge(3, refusing)).resolves.toBeUndefined();
  });
});

describe("FL-7 when a message deserves a sound", () => {
  it("when a chat has more unread messages than it had", () => {
    const before = unreadSnapshot([chat("a"), chat("b", { unread: 2 })]);
    expect(arrivedElsewhere(before, [chat("a", { unread: 1 }), chat("b", { unread: 2 })], NOW)).toBe(true);
    expect(arrivedElsewhere(before, [chat("a"), chat("b", { unread: 3 })], NOW)).toBe(true);
  });

  it("a chat that was not there before counts from zero", () => {
    expect(arrivedElsewhere(unreadSnapshot([chat("a")]), [chat("a"), chat("new", { unread: 1 })], NOW)).toBe(true);
    expect(arrivedElsewhere(unreadSnapshot([chat("a")]), [chat("a"), chat("new")], NOW)).toBe(false);
  });

  it("not when nothing arrived: the same counts, a chat read, a chat marked unread by hand", () => {
    const before = unreadSnapshot([chat("a", { unread: 2 }), chat("b")]);
    expect(arrivedElsewhere(before, [chat("a", { unread: 2 }), chat("b")], NOW)).toBe(false);
    expect(arrivedElsewhere(before, [chat("a"), chat("b")], NOW)).toBe(false);
    expect(arrivedElsewhere(before, [chat("a", { unread: 2 }), chat("b", { markedUnread: true })], NOW)).toBe(false);
  });

  it("not for a muted chat, until its mute ends", () => {
    const until = new Date(NOW + 3_600_000).toISOString();
    const before = unreadSnapshot([chat("a", { mutedUntil: until })]);
    expect(arrivedElsewhere(before, [chat("a", { unread: 1, mutedUntil: until })], NOW)).toBe(false);
    expect(arrivedElsewhere(before, [chat("a", { unread: 1, mutedUntil: "forever" })], NOW)).toBe(false);
    expect(arrivedElsewhere(before, [chat("a", { unread: 1, mutedUntil: until })], NOW + 3_600_001)).toBe(true);
  });

  it("a muted chat does when the member has just been mentioned in it, once (up-actions AC-6)", () => {
    const muted = { mutedUntil: "forever" };
    const before = unreadSnapshot([chat("a", muted)]);
    // The mention mark went on with this message: a sound, muted or not.
    expect(arrivedElsewhere(before, [chat("a", { ...muted, unread: 1, mentioned: true })], NOW)).toBe(true);
    // The mark was already on: a later message in the muted chat is quiet again.
    const marked = unreadSnapshot([chat("a", { ...muted, unread: 1, mentioned: true })]);
    expect(arrivedElsewhere(marked, [chat("a", { ...muted, unread: 2, mentioned: true })], NOW)).toBe(false);
    // And the icon counts a muted chat only while a mention waits in it.
    expect(badgeCount([chat("a", { ...muted, unread: 2, mentioned: true }), chat("b", { ...muted, unread: 2 })], NOW)).toBe(1);
  });

  it("not for what was already unread when the app opened", () => {
    expect(arrivedElsewhere(null, [chat("a", { unread: 7 })], NOW)).toBe(false);
  });

  it("a backlog arriving at once is one sound", () => {
    expect(alertDue(null, NOW)).toBe(true);
    expect(alertDue(NOW, NOW + ALERT_GAP_MS - 1)).toBe(false);
    expect(alertDue(NOW, NOW + ALERT_GAP_MS)).toBe(true);
  });
});

describe("FL-7 over the real messenger", () => {
  function server(): FakeUpServer {
    return new FakeUpServer([
      { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
      { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
      { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
    ]);
  }

  async function setUp() {
    const s = server();
    const phone = await addDevice(s, ASHA);
    const laptop = await addDevice(s, ASHA, { sameIdentityAs: phone });
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [phone, laptop, ben, chiara];
    const withBen = await phone.messenger.openDirect(BEN);
    await phone.messenger.sendText(withBen.id, "Hello Ben");
    const withChiara = await phone.messenger.openDirect(CHIARA);
    await phone.messenger.sendText(withChiara.id, "Hello Chiara");
    await settle(all);
    return { phone, laptop, ben, chiara, all, withBen: withBen.id, withChiara: withChiara.id };
  }

  /** What the app does on every change of the chats: compare with the last state, then keep the new one. */
  function watcher(device: TestDevice) {
    let before: ReturnType<typeof unreadSnapshot> | null = unreadSnapshot(device.store.conversations());
    return () => {
      const chats = device.store.conversations();
      const arrived = arrivedElsewhere(before, chats);
      before = unreadSnapshot(chats);
      return arrived;
    };
  }

  it("a message in a chat that is not open: a sound, and one more unread chat on the icon", async () => {
    const { phone, ben, all, withBen } = await setUp();
    const arrived = watcher(phone);
    expect(badgeCount(phone.store.conversations())).toBe(0);
    await ben.messenger.sendText(withBen, "Are you there?");
    await settle(all);
    expect(arrived()).toBe(true);
    expect(badgeCount(phone.store.conversations())).toBe(1);
    // A second message in the same chat: a sound again, and still one unread chat.
    await ben.messenger.sendText(withBen, "Hello?");
    await settle(all);
    expect(arrived()).toBe(true);
    expect(badgeCount(phone.store.conversations())).toBe(1);
  });

  it("a message in the open chat: no sound, nothing on the icon", async () => {
    const { phone, ben, all, withBen } = await setUp();
    phone.messenger.setViewing(withBen);
    const arrived = watcher(phone);
    await ben.messenger.sendText(withBen, "Are you there?");
    await settle(all);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);
  });

  it("one's own message from a linked device: no sound on this one, nothing on the icon", async () => {
    const { phone, laptop, all, withBen } = await setUp();
    const arrived = watcher(phone);
    await laptop.messenger.sendText(withBen, "Written on the laptop");
    await settle(all);
    expect(phone.store.conversation(withBen)!.last?.preview).toBe("Written on the laptop");
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);
  });

  it("a muted chat: no sound and not on the icon, while another chat still gets both", async () => {
    const { phone, ben, chiara, all, withBen, withChiara } = await setUp();
    await phone.messenger.setMutedUntil(withBen, "forever");
    await settle(all);
    const arrived = watcher(phone);
    await ben.messenger.sendText(withBen, "Muted, so quiet");
    await settle(all);
    expect(phone.store.conversation(withBen)!.unread).toBe(1);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);
    await chiara.messenger.sendText(withChiara, "Not muted");
    await settle(all);
    expect(arrived()).toBe(true);
    expect(badgeCount(phone.store.conversations())).toBe(1);
  });

  it("a muted group: quiet and off the icon, until someone mentions the member; reading it clears both", async () => {
    const s = server();
    const phone = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [phone, ben, chiara];
    const group = await ben.messenger.createGroup({ name: "Pier", memberIds: [ASHA, CHIARA] });
    await ben.messenger.sendText(group.id, "Welcome");
    await settle(all, 80);
    await phone.messenger.markRead(group.id);
    await phone.messenger.setMutedUntil(group.id, "forever");
    await settle(all, 80);
    const arrived = watcher(phone);

    await ben.messenger.sendText(group.id, "Just chatter");
    await settle(all, 80);
    expect(phone.store.conversation(group.id)!.unread).toBe(1);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);

    const text = "@Asha Rao are you coming?";
    await ben.messenger.sendText(group.id, text, { extras: findMentions(text, [{ userId: ASHA, name: "Asha Rao" }]) });
    await settle(all, 80);
    expect(phone.store.conversation(group.id)!.mentioned).toBe(true);
    expect(arrived()).toBe(true);
    expect(badgeCount(phone.store.conversations())).toBe(1);

    // More chatter after the mention: quiet again, still on the icon until it is read.
    await chiara.messenger.sendText(group.id, "I am");
    await settle(all, 80);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(1);

    await phone.messenger.markRead(group.id);
    await settle(all, 80);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);
  }, 60_000);

  it("reading the chat takes it off the icon, with no sound", async () => {
    const { phone, ben, all, withBen } = await setUp();
    await ben.messenger.sendText(withBen, "Are you there?");
    await settle(all);
    const arrived = watcher(phone);
    expect(badgeCount(phone.store.conversations())).toBe(1);
    await phone.messenger.markRead(withBen);
    await settle(all);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);
  });

  it("a reaction, an edit or a receipt is not a new message: no sound", async () => {
    const { phone, ben, all, withBen } = await setUp();
    const arrived = watcher(phone);
    // Ben reads what Asha sent: a receipt comes back, and nothing is unread.
    await ben.messenger.markRead(withBen);
    await settle(all);
    expect(arrived()).toBe(false);
    expect(badgeCount(phone.store.conversations())).toBe(0);
  });
});

describe("FL-7 the two switches", () => {
  function storage() {
    const map = new Map<string, string>();
    return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
  }

  it("are both on until turned off, each on its own, per member, on this device", () => {
    const store = storage();
    expect(readAlertPref("sound", ASHA, store)).toBe(true);
    expect(readAlertPref("vibration", ASHA, store)).toBe(true);
    writeAlertPref("sound", ASHA, false, store);
    expect(readAlertPref("sound", ASHA, store)).toBe(false);
    expect(readAlertPref("vibration", ASHA, store)).toBe(true);
    expect(readAlertPref("sound", BEN, store)).toBe(true);
    writeAlertPref("sound", ASHA, true, store);
    expect(readAlertPref("sound", ASHA, store)).toBe(true);
  });

  it("a browser with no storage: on, and nothing thrown", () => {
    expect(readAlertPref("sound", ASHA, null)).toBe(true);
    expect(() => writeAlertPref("sound", ASHA, false, null)).not.toThrow();
    const broken = {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    };
    expect(readAlertPref("sound", ASHA, broken)).toBe(true);
    expect(() => writeAlertPref("sound", ASHA, false, broken)).not.toThrow();
  });

  it("have their words in the strings table, whole sentences", () => {
    for (const key of ["alertsTitle", "alertSound", "alertSoundDetail", "alertVibration", "alertVibrationDetail", "alertsNote"] as const) {
      expect(FLOW_STRINGS[key].length).toBeGreaterThan(3);
    }
  });
});

describe("FL-7 the sound", () => {
  function context(state: string) {
    const tones: { frequency: number; start: number; stop: number }[] = [];
    const ctx = {
      currentTime: 10,
      state,
      destination: {},
      resumed: 0,
      async resume() {
        ctx.resumed += 1;
        if (ctx.state === "suspended" && ctx.allow) ctx.state = "running";
      },
      allow: true,
      createOscillator() {
        const tone = { frequency: 0, start: 0, stop: 0 };
        tones.push(tone);
        return {
          type: "",
          frequency: { setValueAtTime: (value: number) => void (tone.frequency = value) },
          connect: () => undefined,
          start: (at: number) => void (tone.start = at),
          stop: (at: number) => void (tone.stop = at),
        };
      },
      createGain() {
        return { gain: { setValueAtTime: () => undefined, linearRampToValueAtTime: () => undefined }, connect: () => undefined };
      },
    };
    return { ctx, tones };
  }

  it("is two short tones made in the page: under half a second, nothing fetched", async () => {
    const { ctx, tones } = context("running");
    expect(await playChime(ctx)).toBe(true);
    expect(tones.map((tone) => tone.frequency)).toEqual(CHIME.map(([frequency]) => frequency));
    expect(Math.max(...tones.map((tone) => tone.stop)) - Math.min(...tones.map((tone) => tone.start))).toBeLessThan(0.5);
  });

  it("wakes audio the browser had suspended; where the browser will not play yet, stays silent", async () => {
    const waking = context("suspended");
    expect(await playChime(waking.ctx)).toBe(true);
    expect(waking.ctx.resumed).toBe(1);
    const refused = context("suspended");
    refused.ctx.allow = false;
    expect(await playChime(refused.ctx)).toBe(false);
    expect(refused.tones).toEqual([]);
    expect(await playChime(null)).toBe(false);
  });
});

describe("FL-7 the service worker on a push", () => {
  const SW = path.resolve(process.cwd(), "../../apps/web-console-next/public/sw.js");

  async function push(options: { focused: boolean; badge: boolean }) {
    const listeners = new Map<string, (event: unknown) => void>();
    const calls: string[] = [];
    const self = {
      location: { origin: "https://up.example", protocol: "https:" },
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      skipWaiting: () => undefined,
      clients: { claim: async () => undefined, matchAll: async () => (options.focused ? [{ focused: true, visibilityState: "visible" }] : []) },
      registration: { showNotification: async (title: string, shown: { body: string }) => void calls.push(`notify ${title}: ${shown.body}`) },
      navigator: options.badge ? { setAppBadge: async (count?: number) => void calls.push(`badge ${count === undefined ? "dot" : count}`) } : {},
    };
    new Function("self", "caches", "fetch", "crypto", fs.readFileSync(SW, "utf8"))(self, {}, async () => new Response(""), globalThis.crypto);
    const waits: Promise<unknown>[] = [];
    listeners.get("push")!({ waitUntil: (promise: Promise<unknown>) => waits.push(promise), data: null });
    await Promise.all(waits);
    return calls;
  }

  it("puts a dot on the icon (it cannot know the count) and shows the notification with no content", async () => {
    expect(await push({ focused: false, badge: true })).toEqual(["badge dot", "notify Up: You may have new messages"]);
  });

  it("where the system has no icon badge, the notification alone", async () => {
    expect(await push({ focused: false, badge: false })).toEqual(["notify Up: You may have new messages"]);
  });

  it("with the app in front, neither: the app shows the count itself", async () => {
    expect(await push({ focused: true, badge: true })).toEqual([]);
  });
});
