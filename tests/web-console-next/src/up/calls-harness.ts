/**
 * Calls for the messaging tests (up-calls): the real CallManager over the
 * real Messenger and the in-process fake server (chat-harness.ts), with a
 * media layer that has no media (e2e/fake-call-media.ts). Signals travel the
 * same road as in the app: encrypted per device, posted, delivered down each
 * device's socket.
 */
import type { CallRelayCredentialsResponse } from "@saas/contracts/messaging";
import { fromBase64 } from "@web-console-next/lib/up/base64";
import { CallManager, type CallEvent, type CallLogEntry, type CallTimings, type CallView } from "@web-console-next/lib/up/calls/call-manager";
import type { CallHost } from "@web-console-next/lib/up/calls/host";
import type { CallMediaLayer } from "@web-console-next/lib/up/calls/media";
import { RelaySource } from "@web-console-next/lib/up/calls/relay";
import { keepCallNotices } from "@web-console-next/lib/up/calls/runtime";
import type { CallPayload } from "@web-console-next/lib/up/calls/wire";
import { decodePayload } from "@web-console-next/lib/up/wire";
import { fakeCallMedia, type FakeCallMedia, type FakeCallSession } from "../../e2e/fake-call-media";
import type { FakeUpServer } from "../../e2e/fake-up-server";
import type { TestDevice } from "./chat-harness";

/** For tests that are not about a timeout: long enough that a busy machine never trips one. */
export const STEADY: CallTimings = {
  ringMs: 20_000,
  ringGraceMs: 500,
  connectMs: 20_000,
  reconnectMs: 20_000,
  settleMs: 150,
  clockWaitMs: 2_000,
  relayRenewLeadMs: 600_000,
  relayRenewFloorMs: 30_000,
};
/** For tests that wait a timeout out. */
export const QUICK: CallTimings = { ...STEADY, ringMs: 600, ringGraceMs: 100, connectMs: 600, reconnectMs: 200, settleMs: 80, clockWaitMs: 300 };

export interface Phone {
  device: TestDevice;
  host: CallHost;
  calls: CallManager;
  media: FakeCallMedia;
  relay: RelaySource;
  /** Every state the call screen would have drawn, with whether the other side could be heard at that moment. */
  views: (CallView & { admitted: boolean })[];
  logs: CallLogEntry[];
  events: CallEvent[];
  /** The newest media session. */
  session(): FakeCallSession | undefined;
  /** The newest state of the newest call. */
  view(): CallView | undefined;
}

const phones: Phone[] = [];

export function stopCalls(): void {
  for (const phone of phones.splice(0)) phone.calls.stop();
}

/** The host a device's messenger hands to calls, on the wall clock (the chat harness's clock jumps a second a reading). */
export function hostOf(device: TestDevice): CallHost {
  return { ...device.messenger.calls, now: () => Date.now() };
}

export function phone(server: FakeUpServer, device: TestDevice, timings: Partial<CallTimings> = {}, options: { relayOnly?: () => boolean } = {}): Phone {
  const media = fakeCallMedia();
  const host = hostOf(device);
  const relay = new RelaySource({
    now: () => Date.now(),
    fetch: async () => {
      const result = server.route(device.userId, "POST", "/calls/relay-credentials", new URLSearchParams(), undefined, null);
      if (!result || result === "network" || "error" in result) throw new Error("relay route failed");
      return result.data as CallRelayCredentialsResponse;
    },
  });
  const calls = new CallManager({ host, media: media as unknown as CallMediaLayer, relay, timings: { ...STEADY, ...timings }, ...options });
  // As in the app: every call this device hears the end of leaves a notice in its thread.
  keepCallNotices(calls, host);
  const made: Phone = {
    device,
    host,
    calls,
    media,
    relay,
    views: [],
    logs: [],
    events: [],
    session: () => media.sessions[media.sessions.length - 1],
    view: () => made.views[made.views.length - 1],
  };
  calls.subscribe((event) => {
    made.events.push(event);
    if (event.type === "call") made.views.push({ ...event.call, admitted: media.sessions.some((session) => session.callId === event.call.callId && session.admitted) });
    else made.logs.push(event.entry);
  });
  phones.push(made);
  return made;
}

/** Wait until something is true (signals take a few turns of the loop to cross). */
export async function until(check: () => boolean, what: string, ms = 3_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
}

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export const phaseIs = (who: Phone, phase: CallView["phase"]) => () => who.view()?.phase === phase;

/** One send the fake server received, opened the way the chat harness's stand-in crypto allows: what kind of payload it was. */
export interface SeenSend {
  userId: string;
  ephemeral: boolean;
  envelopes: number;
  call: CallPayload | null;
  kind: string;
}

export function seenSends(server: FakeUpServer): SeenSend[] {
  return server.sends
    .filter((send) => send.body.envelopes.length > 0)
    .map((send) => {
      const outer = JSON.parse(Buffer.from(send.body.envelopes[0]!.ciphertext, "base64").toString("utf8")) as { pt: string };
      const payload = decodePayload(fromBase64(outer.pt));
      return {
        userId: send.userId,
        ephemeral: Boolean((send.body as { ephemeral?: boolean }).ephemeral),
        envelopes: send.body.envelopes.length,
        call: payload.kind === "call" ? payload : null,
        kind: payload.kind,
      };
    });
}

export const signalsSeen = (server: FakeUpServer, from?: string): string[] =>
  seenSends(server)
    .filter((send) => send.call && (!from || send.userId === from))
    .map((send) => `${send.call!.signal.type}${send.call!.signal.type === "hangup" ? `:${send.call!.signal.reason}` : ""}`);
