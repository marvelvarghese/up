// up-calls CL-1 in real browsers: a call's signalling crosses between two
// members' browsers through the real messenger and the real crypto module
// (libsignal as WebAssembly), over the in-process fake server, which only
// ever holds ciphertext. There is no media yet (CL-2): each browser is given
// the media layer with no media (fake-call-media.ts) before its scripts run,
// and because CL-1 ships no call screen, the test places and answers the call
// through the handle the app exposes only when that layer was supplied
// (apps/web-console-next/src/lib/up/calls/runtime.ts).
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e calls-signalling
import { expect, test, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, member, newChat, row, say, type Member } from "./actions-helpers";
import { fakeCallMedia, type FakeCallMedia } from "./fake-call-media";

interface CallView {
  callId: string;
  phase: string;
  direction: string;
  peerUserId: string;
  media: string;
  ringing: boolean;
  end: string | null;
  verified: string | null;
  relay: string | null;
}

/** What the page holds for the test: the call manager, the fake media layer, and every call state it drew. */
interface Hooks {
  __upTestCalls?: {
    start(conversationId: string, media: string): Promise<CallView>;
    accept(callId: string): void;
    hangup(callId: string): void;
    current(): CallView | null;
    subscribe(listener: (event: { type: string; call?: CallView; entry?: unknown }) => void): () => void;
  } | null;
  __upTestCallMedia?: FakeCallMedia;
  __upTestCallEvents?: { type: string; call?: CallView; entry?: { outcome: string; direction: string } }[];
}

async function withFakeMedia(who: Member): Promise<void> {
  await who.context.addInitScript({ content: `globalThis.__upTestCallMedia = (${fakeCallMedia.toString()})();` });
}

/** Wait for calls to be running in the page, and start recording what they report. */
async function watchCalls(page: Page): Promise<void> {
  await page.waitForFunction(() => Boolean((globalThis as Hooks).__upTestCalls), undefined, { timeout: 30_000 });
  await page.evaluate(() => {
    const hooks = globalThis as Hooks;
    hooks.__upTestCallEvents = [];
    hooks.__upTestCalls!.subscribe((event) => hooks.__upTestCallEvents!.push(event as never));
  });
}

const phase = (page: Page) => page.evaluate(() => (globalThis as Hooks).__upTestCallEvents!.filter((event) => event.type === "call").at(-1)?.call?.phase ?? null);
const lastCall = (page: Page) => page.evaluate(() => (globalThis as Hooks).__upTestCallEvents!.filter((event) => event.type === "call").at(-1)!.call!);
const logs = (page: Page) => page.evaluate(() => (globalThis as Hooks).__upTestCallEvents!.filter((event) => event.type === "log").map((event) => `${event.entry!.direction}:${event.entry!.outcome}`));
const session = (page: Page) =>
  page.evaluate(() => {
    const { certificate, presented, admitted, closed, candidatesTaken, iceServers } = (globalThis as Hooks).__upTestCallMedia!.sessions.at(-1)!;
    return { certificate, presented, admitted, closed, candidatesTaken, iceServers };
  });

test("a call's signalling crosses between two browsers end to end encrypted, and the server holds no key material", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await withFakeMedia(asha);
  await withFakeMedia(ben);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);
  await watchCalls(asha.page);
  await watchCalls(ben.page);

  // A chat first, so both sides have the conversation and a Signal session.
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Calling you in a second");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Calling you in a second", { timeout: 15_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "Calling you in a second")).toBeVisible();
  const conversationId = [...network.server.conversations.values()].find((conversation) => conversation.kind === "direct")!.id;
  const sendsBefore = network.server.sends.length;

  // Asha calls. Ben's browser rings; Asha's hears that it does.
  const call = await asha.page.evaluate((id) => (globalThis as Hooks).__upTestCalls!.start(id, "audio"), conversationId);
  expect(call).toMatchObject({ direction: "outgoing", phase: "outgoing", peerUserId: BEN.userId });
  await expect.poll(() => phase(ben.page), { timeout: 20_000 }).toBe("incoming");
  expect(await lastCall(ben.page)).toMatchObject({ callId: call.callId, direction: "incoming", peerUserId: ASHA.userId, media: "audio" });
  await expect.poll(async () => (await lastCall(asha.page)).ringing, { timeout: 10_000 }).toBe(true);

  // Ben answers. Each side connects, having checked the other's certificate against the one named inside the encrypted session.
  await ben.page.evaluate((id) => (globalThis as Hooks).__upTestCalls!.accept(id), call.callId);
  await expect.poll(() => phase(asha.page), { timeout: 20_000 }).toBe("connected");
  await expect.poll(() => phase(ben.page), { timeout: 20_000 }).toBe("connected");
  const [ashaSession, benSession] = [await session(asha.page), await session(ben.page)];
  expect(await lastCall(asha.page)).toMatchObject({ verified: "certificate", relay: "not_configured" });
  expect(await lastCall(ben.page)).toMatchObject({ verified: "certificate", relay: "not_configured" });
  expect(ashaSession.presented).toBe(benSession.certificate);
  expect(benSession.presented).toBe(ashaSession.certificate);
  expect(ashaSession.admitted && benSession.admitted).toBe(true);
  expect(ashaSession.candidatesTaken).toBeGreaterThan(0);
  expect(benSession.candidatesTaken).toBeGreaterThan(0);
  expect(ashaSession.iceServers).toEqual([{ urls: ["stun:stun.cloudflare.com:3478"] }]);

  // Ben hangs up; both sides end, and each knows how the call went.
  await ben.page.evaluate((id) => (globalThis as Hooks).__upTestCalls!.hangup(id), call.callId);
  await expect.poll(() => phase(asha.page), { timeout: 20_000 }).toBe("ended");
  expect(await lastCall(asha.page)).toMatchObject({ end: "ended" });
  expect(await lastCall(ben.page)).toMatchObject({ end: "ended" });
  expect(await logs(asha.page)).toEqual(["outgoing:completed"]);
  expect(await logs(ben.page)).toEqual(["incoming:completed"]);
  expect((await session(asha.page)).closed).toBe(true);

  // The signals were sends like any other: three stored (offer, answer, hang-up), the rest offered to open sockets only.
  const sends = network.server.sends.slice(sendsBefore).filter((send) => send.body.envelopes.length > 0);
  const ephemeral = sends.filter((send) => (send.body as { ephemeral?: boolean }).ephemeral);
  const stored = sends.filter((send) => !(send.body as { ephemeral?: boolean }).ephemeral);
  expect(ephemeral.length).toBeGreaterThanOrEqual(3);
  expect(stored.filter((send) => send.userId === ASHA.userId).length).toBeGreaterThanOrEqual(1);
  expect(stored.filter((send) => send.userId === BEN.userId).length).toBeGreaterThanOrEqual(2);

  // Nothing the server was sent, in this call or before it, lets it read the set-up:
  // not the certificates' fingerprints, not a description, not a candidate, not the call's id.
  const secrets = [
    ashaSession.certificate,
    benSession.certificate,
    ashaSession.certificate.slice(8, 40),
    call.callId,
    "a=fingerprint",
    "sha-256",
    "x-cert",
    "candidate:",
    "m=audio",
    '"kind":"call"',
    '"signal"',
    "offerFingerprint",
  ];
  for (const send of network.server.sends) {
    for (const envelope of send.body.envelopes) {
      const bytes = Buffer.from(envelope.ciphertext, "base64").toString("latin1");
      for (const secret of secrets) expect(bytes).not.toContain(secret);
    }
    const rest = JSON.stringify({ ...send.body, envelopes: send.body.envelopes.map((envelope) => ({ ...envelope, ciphertext: "" })) });
    for (const secret of secrets) expect(rest).not.toContain(secret);
  }
  // The relay route was asked once by each side and told nothing about the call.
  expect([...network.server.relayRequests].sort()).toEqual([ASHA.userId, BEN.userId].sort());

  // A call is not a message: the thread still holds the one bubble, on both sides, and nothing went wrong in either page.
  await expect(asha.page.getByTestId("bubble")).toHaveCount(1);
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  expect(network.unhandled).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("without a media layer a deployed build makes no call manager: a call signal is acked and ignored", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await withFakeMedia(asha); // only Asha's browser can call; Ben's is the build as deployed
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);
  await watchCalls(asha.page);
  expect(await ben.page.evaluate(() => (globalThis as Hooks).__upTestCalls ?? null)).toBeNull();

  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Are you there?");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Are you there?", { timeout: 15_000 });
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "Are you there?")).toBeVisible();
  const conversationId = [...network.server.conversations.values()].find((conversation) => conversation.kind === "direct")!.id;
  const benDevice = [...network.server.devices.values()].find((device) => device.userId === BEN.userId)!.id;

  const sendsBefore = network.server.sends.length;
  const call = await asha.page.evaluate((id) => (globalThis as Hooks).__upTestCalls!.start(id, "audio"), conversationId);
  // The offer reached Ben's mailbox and was acknowledged; his page shows nothing new and asks for no relay.
  const offered = () =>
    network.server.sends
      .slice(sendsBefore)
      .some((send) => send.userId === ASHA.userId && !(send.body as { ephemeral?: boolean }).ephemeral && send.body.envelopes.some((envelope) => envelope.deviceId === benDevice));
  await expect.poll(offered, { timeout: 20_000 }).toBe(true);
  await expect.poll(() => network.server.mailboxes.get(benDevice)!.length, { timeout: 20_000 }).toBe(0);
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  expect(network.server.relayRequests).toEqual([ASHA.userId]);
  // Asha's side never hears "ringing".
  expect((await lastCall(asha.page)).ringing).toBe(false);
  await asha.page.evaluate((id) => (globalThis as Hooks).__upTestCalls!.hangup(id), call.callId);
  await expect.poll(() => phase(asha.page)).toBe("ended");
  expect(ben.problems).toEqual([]);
  expect(asha.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
