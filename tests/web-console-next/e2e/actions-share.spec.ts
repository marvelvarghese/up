// up-actions AC-8 in real browsers: a member shares where they are (one
// point, asked of the device once, drawn as a card that opens the device's
// maps app) and another member's contact card (which opens their profile).
// Real crypto module on both sides; the in-process fake server holds only
// ciphertext; no map is fetched from anywhere.
//
//   pnpm --filter @saas/web-console-next exec next build
//   pnpm --filter @saas/web-console-next-tests test:e2e actions-share
import { expect, test } from "@playwright/test";
import { ASHA, BEN, FakeUpNetwork } from "./fake-up-routes";
import { enter, expectNoPlaintext, member, newChat, openAttachMenu, row } from "./actions-helpers";

test("a location is shared once from the attach menu and opens the device's maps app; a contact card opens the member's profile", async ({ browser }) => {
  test.setTimeout(180_000);
  const network = new FakeUpNetwork();
  const asha = await member(browser, network, ASHA);
  const ben = await member(browser, network, BEN);
  // Asha's device knows where it is, and she has allowed Up to ask.
  await asha.context.grantPermissions(["geolocation"]);
  await asha.context.setGeolocation({ latitude: 51.5073509, longitude: -0.1277583, accuracy: 12 });
  await enter(asha.page);
  await enter(ben.page);
  await expect.poll(() => network.server.sockets.size).toBe(2);

  // The page's policy lets this origin, and only it, ask for the location.
  const response = await asha.page.request.get("/login");
  expect(response.headers()["permissions-policy"]).toContain("geolocation=(self)");

  await newChat(asha.page, "Ben Okafor");

  // Location: nothing is read until she asks; then the point is shown before it is sent.
  await openAttachMenu(asha.page);
  await asha.page.getByTestId("attach-location").click();
  const dialog = asha.page.getByTestId("location-dialog");
  await expect(dialog).toContainText("once");
  await expect(dialog.getByTestId("location-send")).toHaveCount(0);
  await dialog.getByTestId("location-locate").click();
  await expect(dialog.getByTestId("location-found")).toContainText("51.50735, -0.12776", { timeout: 20_000 });
  await expect(dialog.getByTestId("location-found")).toContainText("within 12 m");
  await dialog.getByTestId("location-label-input").fill("The north quay");
  await dialog.getByTestId("location-send").click();
  await expect(dialog).toHaveCount(0);

  // Ben gets a card: the name, the point, and a link into his device's own maps app. No map image.
  await expect(row(ben.page, "Asha Rao")).toBeVisible({ timeout: 20_000 });
  await expect(row(ben.page, "Asha Rao").getByTestId("chat-row-preview")).toContainText("The north quay");
  await row(ben.page, "Asha Rao").click();
  const card = ben.page.getByTestId("location-card");
  await expect(card.getByTestId("location-label")).toHaveText("The north quay");
  await expect(card.getByTestId("location-coordinates")).toHaveText("51.50735, -0.12776 · within 12 m");
  await expect(card.getByTestId("location-open")).toHaveAttribute("href", /^(geo:51\.50735,-0\.12776\?q=|https:\/\/maps\.apple\.com\/\?ll=51\.50735%2C-0\.12776&q=)/);
  await expect(card.locator("img")).toHaveCount(0);
  await card.getByTestId("location-copy").click();
  await expect(card.getByTestId("location-copy")).toHaveText("Copied");
  // Asha's own bubble shows the same card.
  await expect(asha.page.getByTestId("location-card").getByTestId("location-label")).toHaveText("The north quay");

  // Contact: Asha sends Chiara's card; Ben opens her profile from it.
  await openAttachMenu(asha.page);
  await asha.page.getByTestId("attach-contact").click();
  await asha.page.getByTestId("contact-dialog").getByTestId("contact-option").filter({ hasText: "Chiara Bianchi" }).click();
  await expect(asha.page.getByTestId("contact-dialog")).toHaveCount(0);
  const contact = ben.page.getByTestId("contact-card");
  await expect(contact.getByTestId("contact-card-name")).toHaveText("Chiara Bianchi", { timeout: 20_000 });
  await contact.getByTestId("contact-open").click();
  // Her profile (the contact info pane), not the chat with Asha.
  await expect(ben.page.locator('h3[data-testid="contact-name"]')).toHaveText("Chiara Bianchi", { timeout: 20_000 });

  // The server was sent ciphertext only: not the point, not the label, not the name on the card.
  expectNoPlaintext(network, ["51.50735", "-0.12776", "north quay", "Chiara Bianchi"]);
  // Nothing was fetched from outside: no tiles, no geocoder.
  expect(network.blocked).toEqual([]);
  expect(asha.problems).toEqual([]);
  expect(ben.problems).toEqual([]);
  await asha.context.close();
  await ben.context.close();
});
