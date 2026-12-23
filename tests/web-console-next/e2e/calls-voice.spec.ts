// up-calls CL-2 in real browsers: a member calls another from the chat's
// header; the other browser rings; they talk (real WebRTC between the two
// pages, with a fake microphone); mute, the sound output, hang up; and what
// the thread keeps of a call. The real crypto module on both sides, and the
// in-process fake server, which only ever holds ciphertext.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e calls-voice
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { bubble, enter, member, newChat, row, say, type Member } from "./actions-helpers";
import { callAudioAttached, canCarryMedia, giveMicrophone, heardLevel } from "./calls-helpers";

const screen = (page: Page) => page.getByTestId("call-screen");

async function two(browser: Browser, browserName: string): Promise<{ network: FakeUpNetwork; asha: Member; ben: Member }> {
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  await giveMicrophone(asha.context, browserName);
  await giveMicrophone(ben.context, browserName);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);
  // A chat first, so both sides have the conversation and a Signal session.
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Calling you in a second");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Calling you in a second", { timeout: 15_000 });
  return { network, asha, ben };
}

/** No call's set-up may be readable in anything the server was sent. */
function expectNoSetUpReadable(network: FakeUpNetwork): void {
  const secrets = ["a=fingerprint", "sha-256", "candidate:", "m=audio", "ice-ufrag", '"kind":"call"', '"signal"', "offerFingerprint"];
  for (const send of network.server.sends) {
    for (const envelope of send.body.envelopes) {
      const bytes = Buffer.from(envelope.ciphertext, "base64").toString("latin1");
      for (const secret of secrets) expect(bytes).not.toContain(secret);
    }
    const rest = JSON.stringify({ ...send.body, envelopes: send.body.envelopes.map((envelope) => ({ ...envelope, ciphertext: "" })) });
    for (const secret of secrets) expect(rest).not.toContain(secret);
  }
}

test("a voice call: the header's button rings the other browser; they connect and hear each other; mute, sound output, hang up; both threads keep the call", async ({ browser, browserName }) => {
  test.setTimeout(240_000);
  const { network, asha, ben } = await two(browser, browserName);
  const carries = await canCarryMedia(asha.page);
  // Chromium is the engine this must never be skipped on.
  if (browserName === "chromium") expect(carries).toEqual({ ok: true, why: "" });
  test.skip(!carries.ok, `this engine's test build cannot connect WebRTC media between two connections: ${carries.why}`);
  const sendsBefore = network.server.sends.length;

  // Ben is elsewhere in Up (his chat list); the call finds him there.
  await expect(asha.page.getByTestId("call-voice")).toBeVisible();
  await expect(asha.page.getByTestId("call-voice")).toHaveAccessibleName("Voice call with Ben Okafor");
  await asha.page.getByTestId("call-voice").click();
  await expect(screen(asha.page)).toHaveAttribute("data-phase", "outgoing");
  await expect(asha.page.getByTestId("call-name")).toHaveText("Ben Okafor");

  await expect(screen(ben.page)).toHaveAttribute("data-phase", "incoming", { timeout: 20_000 });
  await expect(ben.page.getByTestId("call-name")).toHaveText("Asha Rao");
  await expect(ben.page.getByTestId("call-status")).toHaveText("Incoming voice call");
  await expect(asha.page.getByTestId("call-status")).toHaveText("Ringing…", { timeout: 10_000 });
  // Nothing of Asha can be heard on Ben's side before he answers and the check has passed.
  expect(await callAudioAttached(ben.page)).toBe(false);
  // The button is not offered twice while a call is on.
  await expect(asha.page.getByTestId("call-voice")).toBeDisabled();

  await ben.page.getByTestId("call-accept").click();
  await expect(screen(asha.page)).toHaveAttribute("data-phase", "connected", { timeout: 40_000 });
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "connected", { timeout: 40_000 });
  await expect(asha.page.getByTestId("call-encrypted")).toHaveText("End-to-end encrypted");
  // How each side checked the other's certificate against the encrypted session. Chromium can read the
  // certificate that was presented; an engine that cannot rests on its own check against the description.
  const verified = [await screen(asha.page).getAttribute("data-verified"), await screen(ben.page).getAttribute("data-verified")];
  test.info().annotations.push({ type: "verified-by", description: `${browserName}: ${verified.join(", ")}` });
  console.warn(`[calls] ${test.info().project.name}: fingerprint verified by ${verified.join(", ")}`);
  for (const how of verified) expect(["certificate", "description"]).toContain(how);
  if (browserName === "chromium") expect(verified).toEqual(["certificate", "certificate"]);

  // They hear each other: the fake microphone's sound arrives on each side.
  await expect.poll(() => heardLevel(ben.page), { timeout: 20_000 }).toBeGreaterThan(0.01);
  await expect.poll(() => heardLevel(asha.page), { timeout: 20_000 }).toBeGreaterThan(0.01);
  await expect(asha.page.getByTestId("call-status")).toHaveText(/^\d+:\d\d$/);

  // Asha mutes: Ben hears silence, the call goes on. Unmuted, he hears her again.
  await asha.page.getByTestId("call-mute").click();
  await expect(screen(asha.page)).toHaveAttribute("data-muted", "true");
  await expect(asha.page.getByTestId("call-mute")).toHaveAccessibleName("Unmute");
  await expect.poll(() => heardLevel(ben.page), { timeout: 20_000 }).toBeLessThan(0.001);
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "connected");
  await asha.page.getByTestId("call-mute").click();
  await expect(screen(asha.page)).toHaveAttribute("data-muted", "false");
  await expect.poll(() => heardLevel(ben.page), { timeout: 20_000 }).toBeGreaterThan(0.01);

  // Where the browser lets a page choose the sound output, the call offers the list.
  const speaker = ben.page.getByTestId("call-speaker");
  if (await speaker.isVisible()) {
    await speaker.click();
    const outputs = ben.page.getByTestId("call-output");
    await expect(outputs.first()).toBeVisible();
    expect(await outputs.count()).toBeGreaterThan(1);
    await outputs.last().click();
    await expect.poll(() => ben.page.evaluate(() => (document.querySelector('[data-testid="call-audio"]') as HTMLAudioElement & { sinkId?: string }).sinkId ?? "")).not.toBe("");
    await expect(screen(ben.page)).toHaveAttribute("data-phase", "connected");
  } else {
    test.info().annotations.push({ type: "sound-output", description: `${browserName}: the engine does not let a page choose an output` });
  }

  // Ben hangs up. Both screens say so and go; both threads keep the call, with its length.
  await ben.page.getByTestId("call-hangup").click();
  await expect(screen(asha.page)).toHaveAttribute("data-end", "ended", { timeout: 20_000 });
  await expect(asha.page.getByTestId("call-status")).toHaveText("Call ended");
  await expect(screen(asha.page)).toHaveCount(0, { timeout: 10_000 });
  await expect(screen(ben.page)).toHaveCount(0, { timeout: 10_000 });
  expect(await callAudioAttached(asha.page)).toBe(false);

  await expect(asha.page.getByTestId("call-notice")).toHaveText(/^Voice call, \d+:\d\d$/);
  await expect(asha.page.getByTestId("call-notice")).toHaveAttribute("data-direction", "outgoing");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText(/^Voice call, \d+:\d\d$/);
  await row(ben.page, "Asha Rao").click();
  await expect(ben.page.getByTestId("call-notice")).toHaveText(/^Voice call, \d+:\d\d$/);
  await expect(ben.page.getByTestId("call-notice")).toHaveAttribute("data-direction", "incoming");
  // A call is not a message: the one bubble is still the only one.
  await expect(ben.page.getByTestId("bubble")).toHaveCount(1);
  await expect(asha.page.getByTestId("call-voice")).toBeEnabled();

  // The set-up went as sends like any other, some stored and some not, and none of it is readable.
  const sends = network.server.sends.slice(sendsBefore).filter((send) => send.body.envelopes.length > 0);
  expect(sends.filter((send) => (send.body as { ephemeral?: boolean }).ephemeral).length).toBeGreaterThanOrEqual(2);
  expect(sends.filter((send) => !(send.body as { ephemeral?: boolean }).ephemeral).length).toBeGreaterThanOrEqual(3);
  expectNoSetUpReadable(network);
  expect([...network.server.relayRequests].sort()).toEqual([ASHA.userId, BEN.userId].sort());
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("a call that is cancelled or declined: the other side stops ringing, and each thread says what happened", async ({ browser, browserName }) => {
  test.setTimeout(240_000);
  const { network, asha, ben } = await two(browser, browserName);
  const able = await asha.page.evaluate(() => typeof RTCPeerConnection === "function" && Boolean(navigator.mediaDevices?.getUserMedia));
  test.skip(!able, "this engine's test build has no RTCPeerConnection or getUserMedia: Up offers no call button there");

  // Asha calls and gives up before Ben answers: a missed call for Ben, unread in his list.
  await asha.page.getByTestId("call-voice").click();
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "incoming", { timeout: 20_000 });
  await expect(asha.page.getByTestId("call-hangup")).toHaveAccessibleName("Cancel call");
  await asha.page.getByTestId("call-hangup").click();
  await expect(screen(ben.page)).toHaveAttribute("data-end", "missed", { timeout: 20_000 });
  await expect(ben.page.getByTestId("call-status")).toHaveText("Missed call");
  await expect(screen(ben.page)).toHaveCount(0, { timeout: 10_000 });
  await expect(screen(asha.page)).toHaveCount(0, { timeout: 10_000 });
  await expect(asha.page.getByTestId("call-notice")).toHaveText("Cancelled voice call");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Missed voice call");
  // The message and the missed call: two things Ben has not seen.
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-unread")).toHaveText("2");
  // Ben never answered: his microphone was never opened and nothing of the call was attached.
  expect(await callAudioAttached(ben.page)).toBe(false);

  // Ben opens the chat and calls back; Asha declines.
  await row(ben.page, "Asha Rao").click();
  await expect(bubble(ben.page, "Calling you in a second")).toBeVisible();
  await expect(ben.page.getByTestId("call-notice")).toHaveText("Missed voice call");
  await expect(ben.page.getByTestId("call-notice")).toHaveAttribute("data-outcome", "missed");
  await ben.page.getByTestId("call-voice").click();
  await expect(screen(asha.page)).toHaveAttribute("data-phase", "incoming", { timeout: 20_000 });
  await asha.page.getByTestId("call-decline").click();
  await expect(screen(ben.page)).toHaveAttribute("data-end", "declined", { timeout: 20_000 });
  await expect(ben.page.getByTestId("call-status")).toHaveText("Declined");
  await expect(screen(ben.page)).toHaveCount(0, { timeout: 10_000 });
  await expect(ben.page.getByTestId("call-notice")).toHaveText(["Missed voice call", "Voice call, declined"]);
  // Asha is looking at the chat: the call she declined is there, and it is not unread.
  await expect(asha.page.getByTestId("call-notice")).toHaveText(["Cancelled voice call", "Declined voice call"]);

  // The notices are kept: they are there after a reload.
  await ben.page.reload();
  await expect(ben.page.getByTestId("call-notice")).toHaveText(["Missed voice call", "Voice call, declined"], { timeout: 30_000 });

  expectNoSetUpReadable(network);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("Settings offers \"Always relay calls\", and says so when this server has no relay", async ({ browser, browserName }) => {
  test.setTimeout(180_000);
  const { asha, ben } = await two(browser, browserName);
  const able = await asha.page.evaluate(() => typeof RTCPeerConnection === "function" && Boolean(navigator.mediaDevices?.getUserMedia));
  test.skip(!able, "this engine's test build has no RTCPeerConnection or getUserMedia: Up offers no call settings there");

  await asha.page.goto("/w/harbour-street/settings/notifications");
  const panel = asha.page.getByTestId("call-relay-panel");
  await expect(panel).toBeVisible({ timeout: 30_000 });
  await expect(panel).toContainText("Off");
  await expect(asha.page.getByTestId("call-relay-none")).toHaveCount(0);
  await asha.page.getByTestId("call-relay-toggle").click();
  await expect(panel).toContainText("On");
  await expect(asha.page.getByTestId("call-relay-none")).toContainText("This server has no relay for calls");
  // Kept on this device, and the page asks again whether there is a relay.
  await asha.page.reload();
  await expect(asha.page.getByTestId("call-relay-panel")).toContainText("On", { timeout: 30_000 });
  await expect(asha.page.getByTestId("call-relay-none")).toBeVisible();
  // Turned off, the warning goes.
  await asha.page.getByTestId("call-relay-toggle").click();
  await expect(asha.page.getByTestId("call-relay-none")).toHaveCount(0);
  await asha.page.getByTestId("call-relay-toggle").click();
  expect(await asha.page.evaluate((id) => window.localStorage.getItem(`up:prefs:calls-relay-only:${id}`), ASHA.userId)).toBe("on");
  await asha.context.close();
  await ben.context.close();
});
