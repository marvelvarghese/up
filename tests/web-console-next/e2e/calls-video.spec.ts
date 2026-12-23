// up-calls CL-3 in real browsers: a video call. The other side's picture
// fills the call screen with one's own in a corner; a call can start with
// video or have it added; the camera can be turned off and switched. Real
// WebRTC between two pages with a fake camera and microphone, the real crypto
// module, and the in-process fake server.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e calls-video
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { DESKTOP, enter, newChat, row, say, watch, type Member } from "./actions-helpers";
import { canCarryMedia, giveMicrophone, heardLevel, videoPlaying } from "./calls-helpers";
import type { FakePerson } from "./fake-up-server";

const screen = (page: Page) => page.getByTestId("call-screen");

/** A member in a browser with a touch screen (so the call offers "Switch camera", as on a phone). */
async function memberWithTouch(browser: Browser, browserName: string, network: FakeUpNetwork, person: FakePerson): Promise<Member> {
  const context = await browser.newContext({ viewport: DESKTOP, hasTouch: true });
  await network.install(context, person);
  await giveMicrophone(context, browserName);
  const page = await context.newPage();
  return { context, page, problems: watch(page) };
}

async function two(browser: Browser, browserName: string): Promise<{ network: FakeUpNetwork; asha: Member; ben: Member }> {
  const network = new FakeUpNetwork();
  const asha = await memberWithTouch(browser, browserName, network, ASHA);
  const ben = await memberWithTouch(browser, browserName, network, BEN);
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);
  await newChat(asha.page, "Ben Okafor");
  await say(asha.page, "Video in a second");
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText("Video in a second", { timeout: 15_000 });
  return { network, asha, ben };
}

async function mayConnect(page: Page, browserName: string): Promise<void> {
  const carries = await canCarryMedia(page);
  if (browserName === "chromium") expect(carries).toEqual({ ok: true, why: "" });
  test.skip(!carries.ok, `this engine's test build cannot connect WebRTC media between two connections: ${carries.why}`);
}

test("the pages allow the camera to Up itself and to nothing else", async ({ request }) => {
  const response = await request.get("/login");
  const directives = (response.headers()["permissions-policy"] ?? "").split(",").map((directive) => directive.trim());
  expect(directives).toContain("camera=(self)");
  expect(directives).toContain("microphone=(self)");
  // Whatever else the policy names (other tasks own those lines), nothing is allowed to anyone but Up itself.
  for (const directive of directives) expect(directive).toMatch(/^[a-z-]+=\((self)?\)$/);
});

test("a video call: each side sees the other's picture filling the call screen and its own in a corner; the camera turns off and on; the thread keeps a video call", async ({ browser, browserName }) => {
  test.setTimeout(240_000);
  const { asha, ben } = await two(browser, browserName);
  await mayConnect(asha.page, browserName);

  await expect(asha.page.getByTestId("call-video")).toHaveAccessibleName("Video call with Ben Okafor");
  await asha.page.getByTestId("call-video").click();
  await expect(screen(asha.page)).toHaveAttribute("data-phase", "outgoing");
  // Asha sees herself while it rings, mirrored as in a mirror.
  await expect(asha.page.getByTestId("call-local-video")).toBeVisible({ timeout: 20_000 });
  await expect(asha.page.getByTestId("call-local-video")).toHaveClass(/-scale-x-100/);
  await expect.poll(() => videoPlaying(asha.page, "call-local-video"), { timeout: 20_000 }).toBe(true);

  await expect(screen(ben.page)).toHaveAttribute("data-phase", "incoming", { timeout: 20_000 });
  await expect(ben.page.getByTestId("call-status")).toHaveText("Incoming video call");
  await expect(ben.page.getByTestId("call-accept-voice")).toHaveAccessibleName("Answer without video");
  // Ringing shows nothing of the caller and opens no camera on Ben's side.
  await expect(ben.page.getByTestId("call-remote-video")).toHaveCount(0);
  await expect(ben.page.getByTestId("call-local-video")).toHaveCount(0);

  await ben.page.getByTestId("call-accept").click();
  await expect(screen(asha.page)).toHaveAttribute("data-phase", "connected", { timeout: 40_000 });
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "connected", { timeout: 40_000 });
  for (const page of [asha.page, ben.page]) {
    await expect(screen(page)).toHaveAttribute("data-remote-video", "true", { timeout: 15_000 });
    await expect(screen(page)).toHaveAttribute("data-local-video", "true");
    await expect.poll(() => videoPlaying(page, "call-remote-video"), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => videoPlaying(page, "call-local-video"), { timeout: 20_000 }).toBe(true);
    // The other side's picture fills the call screen; one's own sits small in its corner.
    const remote = (await page.getByTestId("call-remote-video").boundingBox())!;
    const local = (await page.getByTestId("call-local-video").boundingBox())!;
    expect(remote.width).toBeGreaterThan(500);
    expect(local.width).toBeLessThan(remote.width / 3);
    expect(local.x).toBeGreaterThan(remote.x + remote.width / 2);
    expect(local.y).toBeGreaterThan(remote.y + remote.height / 2);
    expect(local.x + local.width).toBeLessThanOrEqual(remote.x + remote.width + 1);
    expect(local.y + local.height).toBeLessThanOrEqual(remote.y + remote.height + 1);
    await expect(page.getByTestId("call-encrypted")).toBeVisible();
  }
  // A video call still has sound.
  await expect.poll(() => heardLevel(ben.page), { timeout: 20_000 }).toBeGreaterThan(0.01);

  // Asha turns her camera off: her own picture goes, and Ben sees her name and avatar again. The call goes on.
  await expect(asha.page.getByTestId("call-camera")).toHaveAccessibleName("Turn camera off");
  await asha.page.getByTestId("call-camera").click();
  await expect(asha.page.getByTestId("call-local-video")).toHaveCount(0);
  await expect(screen(ben.page)).toHaveAttribute("data-remote-video", "false", { timeout: 15_000 });
  await expect(ben.page.getByTestId("call-remote-video")).toHaveCount(0);
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "connected");
  await expect(asha.page.getByTestId("call-camera")).toHaveAccessibleName("Turn camera on");
  // And on again.
  await asha.page.getByTestId("call-camera").click();
  await expect(screen(ben.page)).toHaveAttribute("data-remote-video", "true", { timeout: 15_000 });
  await expect.poll(() => videoPlaying(ben.page, "call-remote-video"), { timeout: 30_000 }).toBe(true);

  await asha.page.getByTestId("call-hangup").click();
  await expect(screen(ben.page)).toHaveCount(0, { timeout: 15_000 });
  await expect(asha.page.getByTestId("call-notice")).toHaveText(/^Video call, \d+:\d\d$/);
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toHaveText(/^Video call, \d+:\d\d$/);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});

test("a video call answered without video, video added later, and the camera switched", async ({ browser, browserName }) => {
  test.setTimeout(240_000);
  const { network, asha, ben } = await two(browser, browserName);
  await mayConnect(asha.page, browserName);

  await asha.page.getByTestId("call-video").click();
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "incoming", { timeout: 20_000 });
  await ben.page.getByTestId("call-accept-voice").click();
  await expect(screen(asha.page)).toHaveAttribute("data-phase", "connected", { timeout: 40_000 });
  await expect(screen(ben.page)).toHaveAttribute("data-phase", "connected", { timeout: 40_000 });
  // Ben sees Asha; Asha sees no picture from Ben, only her own.
  await expect.poll(() => videoPlaying(ben.page, "call-remote-video"), { timeout: 30_000 }).toBe(true);
  await expect(ben.page.getByTestId("call-local-video")).toHaveCount(0);
  await expect(screen(asha.page)).toHaveAttribute("data-remote-video", "false");
  await expect(asha.page.getByTestId("call-remote-video")).toHaveCount(0);
  await expect(asha.page.getByTestId("call-local-video")).toBeVisible();

  // Ben adds his video to the call that is already running.
  const sendsBefore = network.server.sends.length;
  await ben.page.getByTestId("call-camera").click();
  await expect(ben.page.getByTestId("call-local-video")).toBeVisible({ timeout: 20_000 });
  await expect(screen(asha.page)).toHaveAttribute("data-remote-video", "true", { timeout: 15_000 });
  await expect.poll(() => videoPlaying(asha.page, "call-remote-video"), { timeout: 30_000 }).toBe(true);
  // One small signal that is never stored told Asha; nothing was negotiated again.
  const since = network.server.sends.slice(sendsBefore).filter((send) => send.body.envelopes.length > 0);
  expect(since.length).toBeGreaterThanOrEqual(1);
  expect(since.every((send) => (send.body as { ephemeral?: boolean }).ephemeral)).toBe(true);
  for (const send of since) for (const envelope of send.body.envelopes) expect(Buffer.from(envelope.ciphertext, "base64").length).toBeLessThan(1_024);

  // Ben switches to his other camera: his own picture is no longer mirrored, and Asha still sees him.
  const switcher = ben.page.getByTestId("call-switch-camera");
  if (browserName === "chromium") await expect(switcher).toBeVisible();
  if (await switcher.isVisible()) {
    await expect(ben.page.getByTestId("call-local-video")).toHaveClass(/-scale-x-100/);
    await switcher.click();
    await expect(ben.page.getByTestId("call-local-video")).not.toHaveClass(/-scale-x-100/, { timeout: 15_000 });
    await expect.poll(() => videoPlaying(ben.page, "call-local-video"), { timeout: 20_000 }).toBe(true);
    await expect.poll(() => videoPlaying(asha.page, "call-remote-video"), { timeout: 30_000 }).toBe(true);
    await expect(screen(asha.page)).toHaveAttribute("data-phase", "connected");
  } else {
    test.info().annotations.push({ type: "switch-camera", description: `${browserName}: the page does not report a touch screen or a second camera` });
  }

  await ben.page.getByTestId("call-hangup").click();
  await expect(screen(asha.page)).toHaveCount(0, { timeout: 15_000 });
  await expect(asha.page.getByTestId("call-notice")).toHaveText(/^Video call, \d+:\d\d$/);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
