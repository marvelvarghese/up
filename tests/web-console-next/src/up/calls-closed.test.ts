import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CALL_INTENT_MS, followCallIntent, followWebCallActions } from "@web-console-next/lib/up/calls/intent";
import { bindNativeCalls, nativeEndOf, type NativeCallsPlugin } from "@web-console-next/lib/up/calls/native";
import { nativeVoipSource } from "@web-console-next/lib/up/calls/voip-token";
import { startNativePush } from "@web-console-next/lib/up/native-push";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, stopAll } from "./chat-harness";
import { phaseIs, phone, stopCalls, until, type Phone } from "./calls-harness";

// up-calls CL-4: calls that ring when Up is closed. The page's part: the hint
// that makes the server send a call push, what the person already pressed on
// the system's call screen or the browser's notification, and the bridge to
// the native apps' call integration. The native halves themselves are in
// apps/mobile and have not run on a phone.

function server(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
  ]);
}

afterEach(() => {
  stopCalls();
  stopAll();
});

async function pair(s: FakeUpServer): Promise<{ asha: Phone; ben: Phone; conversationId: string }> {
  const asha = phone(s, await addDevice(s, ASHA));
  const ben = phone(s, await addDevice(s, BEN));
  const conversationId = (await asha.device.messenger.openDirect(BEN)).id;
  return { asha, ben, conversationId };
}

/** The `UpCalls` plugin, played in memory: what the page told it, and a way to press its buttons. */
function fakePlugin(options: { pending?: "answer" | "decline" | null; voip?: string | null } = {}) {
  const told: string[] = [];
  const listeners = new Map<string, Set<(state: never) => void>>();
  let voip = options.voip ?? null;
  const plugin: NativeCallsPlugin = {
    voipToken: async () => ({ token: voip }),
    reportIncoming: async ({ callId, name, video }) => void told.push(`incoming ${callId} ${name} ${video ? "video" : "voice"}`),
    reportOutgoing: async ({ callId, name, video }) => void told.push(`outgoing ${callId} ${name} ${video ? "video" : "voice"}`),
    reportConnected: async ({ callId }) => void told.push(`connected ${callId}`),
    reportEnded: async ({ callId, reason }) => void told.push(`ended ${callId} ${reason}`),
    pending: async () => ({ action: options.pending ?? null }),
    clearPending: async () => void told.push("clearPending"),
    setSpeaker: async ({ on }) => void told.push(`speaker ${on}`),
    addListener: (async (event: string, listener: (state: never) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener);
      return { remove: async () => void listeners.get(event)!.delete(listener) };
    }) as NativeCallsPlugin["addListener"],
  };
  return {
    plugin,
    told,
    press: (event: "answer" | "end" | "mute" | "voipToken", state?: unknown) => {
      if (event === "voipToken") voip = (state as { token: string }).token;
      for (const listener of listeners.get(event) ?? []) listener(state as never);
    },
    listening: (event: string) => listeners.get(event)?.size ?? 0,
  };
}

describe("CL-4: the offer is what rings a closed phone", () => {
  it("marks the send that carries the offer as a call, and no other send of the call", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const before = s.sends.length;
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    ben.calls.accept(call.callId);
    await until(phaseIs(asha, "connected"), "the call to connect");
    asha.calls.hangup(call.callId);
    await until(phaseIs(ben, "ended"), "the hang-up");
    const sends = s.sends.slice(before).filter((send) => send.body.envelopes.length > 0);
    const marked = sends.filter((send) => (send.body as { call?: boolean }).call === true);
    expect(sends.length).toBeGreaterThan(4);
    // One send: the first stored one from the caller.
    expect(marked).toHaveLength(1);
    expect(marked[0]!.userId).toBe(ASHA);
    expect((marked[0]!.body as { ephemeral?: boolean }).ephemeral).toBeUndefined();
    expect(sends.indexOf(marked[0]!)).toBe(0);
    // The hint is the whole of what the server is told: one boolean beside the envelopes.
    expect(Object.keys(marked[0]!.body).sort()).toEqual(["call", "envelopes", "senderDeviceId"]);
  });
});

describe("CL-4: an answer given before the page knew of the call", () => {
  it("is used on the call that then rings, once", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const intent = followCallIntent(ben.calls);
    intent.want("accept");
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "connected"), "the call to be answered and connect");
    expect(ben.calls.current()).toMatchObject({ callId: call.callId, direction: "incoming" });
    asha.calls.hangup(call.callId);
    await until(() => ben.calls.current() === null, "the hang-up");

    // The answer was for that call: the next one just rings.
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the next call to ring");
    expect(ben.calls.current()!.phase).toBe("incoming");
    intent.stop();
  });

  it("declines the call that then rings", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const intent = followCallIntent(ben.calls);
    intent.want("decline");
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "ended"), "the decline to reach the caller");
    expect(asha.view()!.end).toBe("declined");
    expect(ben.media.sessions).toHaveLength(0);
    intent.stop();
  });

  it("acts at once on a call that is already ringing, and not at all once it is too old to still be ringing", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    let now = 1_000_000;
    const intent = followCallIntent(ben.calls, () => now);
    intent.want("accept");
    now += CALL_INTENT_MS + 1;
    const first = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    expect(ben.calls.current()!.phase).toBe("incoming");
    // Pressed while it rings: answered now.
    intent.want("accept");
    await until(phaseIs(asha, "connected"), "the call to connect");
    asha.calls.hangup(first.callId);
    intent.stop();
  });

  it("reads the browser notification's answer from the address the worker opened, and from a message to an open page", () => {
    const wants: string[] = [];
    const intent = { want: (action: string) => void wants.push(action), clear: () => undefined, stop: () => undefined };
    const messages = new Set<(event: MessageEvent) => void>();
    const replaced: string[] = [];
    const scope = {
      location: { href: "https://up.example/w/harbour?call=accept&x=1#top" },
      history: { state: null, replaceState: (_state: unknown, _title: string, url: string) => void replaced.push(url) },
      navigator: {
        serviceWorker: {
          addEventListener: (_type: string, listener: (event: MessageEvent) => void) => void messages.add(listener),
          removeEventListener: (_type: string, listener: (event: MessageEvent) => void) => void messages.delete(listener),
        },
      },
    } as unknown as Window;
    const stop = followWebCallActions(intent, scope);
    expect(wants).toEqual(["accept"]);
    // The address is cleaned, so a reload does not answer the next call.
    expect(replaced).toEqual(["/w/harbour?x=1#top"]);
    for (const listener of messages) {
      listener({ data: { type: "up-call", action: "decline" } } as MessageEvent);
      listener({ data: { type: "up-call", action: "explode" } } as MessageEvent);
      listener({ data: { type: "something-else", action: "accept" } } as MessageEvent);
      listener({ data: null } as MessageEvent);
    }
    expect(wants).toEqual(["accept", "decline"]);
    stop();
    expect(messages.size).toBe(0);

    // Nothing asked: nothing wanted, nothing rewritten.
    const quiet: string[] = [];
    followWebCallActions({ ...intent, want: (action: string) => void quiet.push(action) }, { ...scope, location: { href: "https://up.example/?call=nonsense" } } as unknown as Window);
    expect(quiet).toEqual([]);
    expect(replaced).toHaveLength(1);
  });
});

describe("CL-4: the native apps' call screen follows the call", () => {
  it("an incoming call is shown by the system with the caller's name; answering there accepts it; the end is reported", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const native = fakePlugin();
    const binding = bindNativeCalls({ calls: ben.calls, plugin: native.plugin, nameOf: (id) => (id === ASHA ? "Asha Rao" : "Someone") });
    await until(() => native.listening("answer") === 1 && native.listening("end") === 1, "the plugin to be listened to");
    const call = await asha.calls.start(conversationId, "video");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    expect(native.told).toEqual([`incoming ${call.callId} Asha Rao video`]);

    native.press("answer");
    await until(phaseIs(asha, "connected"), "the call to connect");
    await until(() => native.told.includes(`connected ${call.callId}`), "the system to be told it connected");
    // The system's mute button mutes the call.
    native.press("mute", { muted: true });
    expect(ben.view()!.muted).toBe(true);
    expect(ben.session()!.microphone).toBe(false);
    // The system's end button hangs up.
    native.press("end");
    await until(phaseIs(asha, "ended"), "the hang-up to reach the caller");
    expect(native.told).toEqual([`incoming ${call.callId} Asha Rao video`, `connected ${call.callId}`, `ended ${call.callId} ended`]);
    binding.stop();
    expect(native.listening("answer") + native.listening("end") + native.listening("mute")).toBe(0);
  });

  it("an outgoing call is reported too, so the system knows the phone is in a call; a cancelled one ends as missed for the other side", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const mine = fakePlugin();
    const theirs = fakePlugin();
    bindNativeCalls({ calls: asha.calls, plugin: mine.plugin, nameOf: () => "Ben Okafor" });
    bindNativeCalls({ calls: ben.calls, plugin: theirs.plugin, nameOf: () => "Asha Rao" });
    const call = await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    asha.calls.hangup(call.callId);
    await until(phaseIs(ben, "ended"), "the cancel");
    expect(mine.told).toEqual([`outgoing ${call.callId} Ben Okafor voice`, `ended ${call.callId} missed`]);
    expect(theirs.told).toEqual([`incoming ${call.callId} Asha Rao voice`, `ended ${call.callId} missed`]);
  });

  it("answered on the system's call screen before the page was running: the call is accepted the moment its offer arrives", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const native = fakePlugin({ pending: "answer" });
    bindNativeCalls({ calls: ben.calls, plugin: native.plugin, nameOf: () => "Asha Rao" });
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "connected"), "the call to connect without another press");
    await until(phaseIs(ben, "connected"), "the answering side to connect");
  });

  it("declined on the system's call screen before the page was running: the caller hears a decline", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const native = fakePlugin();
    bindNativeCalls({ calls: ben.calls, plugin: native.plugin, nameOf: () => "Asha Rao" });
    await until(() => native.listening("end") === 1, "the plugin to be listened to");
    native.press("end");
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(asha, "ended"), "the decline");
    expect(asha.view()!.end).toBe("declined");
  });

  it("woken for a call that is no longer ringing: once the page has caught up, the system's call screen is taken down", async () => {
    const s = server();
    const { ben } = await pair(s);
    const native = fakePlugin({ pending: "answer" });
    const binding = bindNativeCalls({ calls: ben.calls, plugin: native.plugin, nameOf: () => "Asha Rao" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    binding.settled();
    expect(native.told).toEqual(["clearPending"]);
    // And the stale answer is forgotten: the next call rings, it is not picked up by itself.
    binding.settled();
    expect(native.told).toEqual(["clearPending", "clearPending"]);
  });

  it("does not take the call screen down while a call is ringing or running", async () => {
    const s = server();
    const { asha, ben, conversationId } = await pair(s);
    const native = fakePlugin();
    const binding = bindNativeCalls({ calls: ben.calls, plugin: native.plugin, nameOf: () => "Asha Rao" });
    await asha.calls.start(conversationId, "audio");
    await until(phaseIs(ben, "incoming"), "the call to ring");
    binding.settled();
    expect(native.told.filter((line) => line === "clearPending")).toEqual([]);
  });

  it("words each ending for the system", () => {
    expect(nativeEndOf("ended")).toBe("ended");
    expect(nativeEndOf("missed")).toBe("missed");
    expect(nativeEndOf("no-answer")).toBe("missed");
    expect(nativeEndOf("declined")).toBe("declined");
    expect(nativeEndOf("busy")).toBe("declined");
    expect(nativeEndOf("answered-elsewhere")).toBe("elsewhere");
    expect(nativeEndOf("failed")).toBe("failed");
    expect(nativeEndOf("unverified")).toBe("failed");
    expect(nativeEndOf(null)).toBe("ended");
  });
});

describe("CL-4: an iPhone's call push token", () => {
  function pushPlugin() {
    const listeners = new Map<string, (state: never) => void>();
    return {
      plugin: {
        checkPermissions: async () => ({ receive: "granted" }),
        requestPermissions: async () => ({ receive: "granted" }),
        register: async () => undefined,
        addListener: async (event: string, listener: (state: never) => void) => {
          listeners.set(event, listener);
          return { remove: async () => void listeners.delete(event) };
        },
      },
      gives: (token: string) => listeners.get("registration")!({ value: token } as never),
    };
  }

  it("is sent with the notification token, and again when PushKit gives it later; Android sends none", async () => {
    const registered: unknown[] = [];
    const native = fakePlugin({ voip: null });
    const voip = await nativeVoipSource(async () => native.plugin);
    const push = pushPlugin();
    const stop = await startNativePush({ register: async (body) => void registered.push(body), ...voip }, async () => ({ plugin: push.plugin as never, platform: "ios" }));
    push.gives("alert-token");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(registered).toEqual([{ platform: "apns", token: "alert-token" }]);
    native.press("voipToken", { token: "voip-token" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(registered[1]).toEqual({ platform: "apns", token: "alert-token", voipToken: "voip-token" });
    stop();

    const android: unknown[] = [];
    const androidPush = pushPlugin();
    await startNativePush({ register: async (body) => void android.push(body), ...voip }, async () => ({ plugin: androidPush.plugin as never, platform: "android" }));
    androidPush.gives("fcm-token");
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(android).toEqual([{ platform: "fcm", token: "fcm-token" }]);
  });

  it("where there is no plugin (the web, an older app) nothing is added", async () => {
    expect(await nativeVoipSource(async () => null)).toEqual({});
  });
});

// -- the service worker's part, run in a stand-in for the worker's scope -----------------------

interface Shown {
  title: string;
  options: { body: string; tag: string; actions?: { action: string; title: string }[]; data: { url: string; call?: boolean }; requireInteraction?: boolean };
  closed: boolean;
}

function worker(clients: { focused: boolean; visibilityState: string; messages: unknown[]; focusedBy: number }[] = []) {
  const handlers = new Map<string, (event: never) => void>();
  const shown: Shown[] = [];
  const opened: string[] = [];
  const self = {
    addEventListener: (type: string, handler: (event: never) => void) => void handlers.set(type, handler),
    skipWaiting: () => undefined,
    // The worker reads where it is served from as it loads (FL-6: it keeps nothing in the native apps).
    location: { protocol: "https:", origin: "https://up.test" },
    clients: {
      claim: async () => undefined,
      matchAll: async () =>
        clients.map((client) => ({
          focused: client.focused,
          visibilityState: client.visibilityState,
          postMessage: (message: unknown) => void client.messages.push(message),
          focus: async () => void client.focusedBy++,
        })),
      openWindow: async (url: string) => void opened.push(url),
    },
    registration: {
      showNotification: async (title: string, options: Shown["options"]) => void shown.push({ title, options, closed: false }),
      getNotifications: async ({ tag }: { tag: string }) =>
        shown.filter((entry) => !entry.closed && entry.options.tag === tag).map((entry) => ({ close: () => void (entry.closed = true) })),
    },
  };
  const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../../../../apps/web-console-next/public/sw.js"), "utf8");
  new Function("self", source)(self);
  const run = async (type: string, event: Record<string, unknown>): Promise<void> => {
    let work: Promise<unknown> = Promise.resolve();
    handlers.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) } as never);
    await work;
  };
  return {
    shown,
    opened,
    push: (payload?: unknown) => run("push", { data: payload === undefined ? null : { json: () => payload } }),
    brokenPush: () => run("push", { data: { json: () => { throw new SyntaxError("not JSON"); } } }),
    click: (entry: Shown, action = "") => run("notificationclick", { action, notification: { data: entry.options.data, close: () => void (entry.closed = true) } }),
  };
}

describe("CL-4: the browser's notification for a call", () => {
  it("a call push shows \"Incoming call\" with Accept and Decline; a push with no body is still the message one", async () => {
    const w = worker();
    await w.push({ up: "call" });
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]).toMatchObject({ title: "Up", options: { body: "Incoming call", tag: "up-call", requireInteraction: true, data: { call: true } } });
    expect(w.shown[0]!.options.actions).toEqual([{ action: "accept", title: "Accept" }, { action: "decline", title: "Decline" }]);
    // It names nobody: the push did not say, and the worker cannot read the offer.
    expect(JSON.stringify(w.shown[0])).not.toMatch(/usr_|cnv_|Asha|Ben/);

    const plain = worker();
    await plain.push();
    await plain.brokenPush();
    await plain.push({ up: "something-else" });
    expect(plain.shown.map((entry) => entry.options.body)).toEqual(["You may have new messages", "You may have new messages", "You may have new messages"]);
    expect(plain.shown.every((entry) => !entry.options.actions)).toBe(true);
  });

  it("whatever push follows takes the call notification down: the call is no longer ringing", async () => {
    const w = worker();
    await w.push({ up: "call" });
    await w.push();
    expect(w.shown[0]!.closed).toBe(true);
    expect(w.shown[1]!.options.body).toBe("You may have new messages");
  });

  it("an open, visible page rings by itself: no notification", async () => {
    const w = worker([{ focused: true, visibilityState: "visible", messages: [], focusedBy: 0 }]);
    await w.push({ up: "call" });
    expect(w.shown).toEqual([]);
  });

  it("Accept opens Up asking it to answer; with a page already open it is told and brought forward", async () => {
    const closed = worker();
    await closed.push({ up: "call" });
    await closed.click(closed.shown[0]!, "accept");
    expect(closed.opened).toEqual(["/?call=accept"]);
    expect(closed.shown[0]!.closed).toBe(true);

    const client = { focused: false, visibilityState: "hidden", messages: [] as unknown[], focusedBy: 0 };
    const open = worker([client]);
    await open.push({ up: "call" });
    await open.click(open.shown[0]!, "accept");
    expect(client.messages).toEqual([{ type: "up-call", action: "accept" }]);
    expect(client.focusedBy).toBe(1);
    expect(open.opened).toEqual([]);
  });

  it("Decline tells an open page and opens nothing; pressing the notification itself just opens Up, which rings", async () => {
    const client = { focused: false, visibilityState: "hidden", messages: [] as unknown[], focusedBy: 0 };
    const open = worker([client]);
    await open.push({ up: "call" });
    await open.click(open.shown[0]!, "decline");
    expect(client.messages).toEqual([{ type: "up-call", action: "decline" }]);
    expect(client.focusedBy).toBe(0);

    const closed = worker();
    await closed.push({ up: "call" });
    await closed.click(closed.shown[0]!, "decline");
    expect(closed.opened).toEqual([]);
    await closed.push({ up: "call" });
    await closed.click(closed.shown[1]!);
    expect(closed.opened).toEqual(["/"]);

    // The message notification is unchanged: a press opens Up.
    const plain = worker();
    await plain.push();
    await plain.click(plain.shown[0]!, "accept");
    expect(plain.opened).toEqual(["/"]);
  });
});
