import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deleteForEveryone } from "@web-console-next/lib/up/actions/delete";
import { canEdit } from "@web-console-next/lib/up/actions/edit";
import { forwardMessages } from "@web-console-next/lib/up/actions/forward";
import { contactBody, formatCoordinates, locationBody, locationErrorText, mapsLink, sendContact, sendLocation } from "@web-console-next/lib/up/actions/share";
import type { SharedContact, SharedLocation } from "@web-console-next/lib/up/actions/wire";
import { sendPoll, votePoll } from "@web-console-next/lib/up/actions/polls";
import { setGroupSettings } from "@web-console-next/lib/up/groups/settings";
import { SECURITY_HEADERS } from "@web-console-next/lib/csp";
import { WireError, decodePayload, encodePayload, newMessageId, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread, tick } from "./chat-harness";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../../..");

function server(): FakeUpServer {
  const s = new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "viewer" },
  ]);
  s.now = () => new Date(tick());
  return s;
}

afterEach(() => {
  stopAll();
});

const quay: SharedLocation = { latitude: 51.50735, longitude: -0.12776, accuracyMeters: 12, label: "The north quay" };
const card: SharedContact = { userId: CHIARA, name: "Chiara Bianchi" };
const base = { v: 1 as const, id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z" };

describe("AC-8 wire: a location and a contact on a text", () => {
  it("a location round-trips, with a body an older client can read", () => {
    const text: TextPayload = { ...base, kind: "text", body: locationBody(quay), location: quay };
    expect(decodePayload(encodePayload(text))).toEqual(text);
    expect(text.body).toBe("📍 The north quay (51.50735, -0.12776)");
    expect(locationBody({ latitude: -33.86882, longitude: 151.20929 })).toBe("📍 -33.86882, 151.20929");
    // A bare point is enough.
    const bare: TextPayload = { ...base, kind: "text", body: "📍", location: { latitude: 0, longitude: 0 } };
    expect(decodePayload(encodePayload(bare))).toEqual(bare);
  });

  it("refuses a point off the globe, a non-number, or a label that is too long", () => {
    const bad = (location: unknown) => () => decodePayload(encodePayload({ ...base, kind: "text", body: "📍", location } as unknown as TextPayload));
    expect(bad({ latitude: 91, longitude: 0 })).toThrow(WireError);
    expect(bad({ latitude: 0, longitude: -181 })).toThrow(WireError);
    expect(bad({ latitude: "51.5", longitude: 0 })).toThrow(WireError);
    expect(bad({ latitude: null, longitude: 0 })).toThrow(WireError);
    expect(bad({ latitude: 0, longitude: 0, accuracyMeters: -1 })).toThrow(WireError);
    expect(bad({ latitude: 0, longitude: 0, label: "x".repeat(101) })).toThrow(WireError);
    expect(bad("here")).toThrow(WireError);
  });

  it("a contact round-trips; one without an id or a name is refused", () => {
    const text: TextPayload = { ...base, kind: "text", body: contactBody(card), contact: card };
    expect(decodePayload(encodePayload(text))).toEqual(text);
    expect(text.body).toBe("👤 Chiara Bianchi");
    const bad = (contact: unknown) => () => decodePayload(encodePayload({ ...base, kind: "text", body: "👤", contact } as unknown as TextPayload));
    expect(bad({ userId: "", name: "X" })).toThrow(WireError);
    expect(bad({ userId: CHIARA, name: "  " })).toThrow(WireError);
    expect(bad({ userId: CHIARA })).toThrow(WireError);
  });
});

describe("AC-8: sending a place and a contact", () => {
  it("the place arrives as it was sent, to five decimal places and no finer; it cannot be edited; deleting it for everyone removes the point", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);

    const sent = await sendLocation(asha.messenger, conv.id, { latitude: 51.5073509123, longitude: -0.1277583456, accuracyMeters: 11.6, label: "  The north quay " });
    await settle([asha, ben]);
    for (const device of [asha, ben]) {
      const stored = (await device.store.message(sent.id))!;
      expect(stored.location).toEqual({ latitude: 51.50735, longitude: -0.12776, accuracyMeters: 12, label: "The north quay" });
      expect(stored.body).toBe("📍 The north quay (51.50735, -0.12776)");
      expect(device.store.conversation(conv.id)?.last?.preview).toContain("The north quay");
    }
    expect(canEdit((await asha.store.message(sent.id))!, Date.parse(sent.sentAt))).toBe(false);
    await expect(sendLocation(asha.messenger, conv.id, { latitude: 200, longitude: 0 })).rejects.toThrow(/not a place/);

    await deleteForEveryone(asha.messenger.actions, conv.id, sent.id);
    await settle([asha, ben]);
    for (const device of [asha, ben]) {
      const gone = (await device.store.message(sent.id))!;
      expect(gone.location).toBeUndefined();
      expect(JSON.stringify(gone)).not.toContain("51.5");
    }
  });

  it("a contact card names a member by id; forwarded, a place and a card stay what they are", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const conv = await asha.messenger.openDirect(BEN);
    await ben.messenger.openDirect(ASHA);

    const contact = await sendContact(asha.messenger, conv.id, card);
    const place = await sendLocation(asha.messenger, conv.id, quay);
    await settle(all);
    expect((await ben.store.message(contact.id))?.contact).toEqual(card);
    await expect(sendContact(asha.messenger, conv.id, { userId: "", name: "Nobody" })).rejects.toThrow(/cannot be sent/);

    // Ben passes both on to Chiara.
    const originals = (await thread(ben, conv.id)).filter((m) => m.kind === "text");
    await forwardMessages(ben.messenger, originals, [{ userId: CHIARA }]);
    await settle(all);
    const direct = chiara.store.directConversationWith(BEN)!;
    const got = (await thread(chiara, direct.id)).filter((m) => m.kind === "text");
    expect(got.map((m) => [Boolean(m.forwarded), m.contact ?? null, m.location ?? null])).toEqual([
      [true, card, null],
      [true, null, (await ben.store.message(place.id))!.location],
    ]);
  });
});

describe("AC-8: the card's link, and the words for a refusal", () => {
  it("opens Apple Maps on Apple devices and the geo: scheme elsewhere, with the point to five places and the label", () => {
    expect(mapsLink(quay, "ios")).toBe("https://maps.apple.com/?ll=51.50735%2C-0.12776&q=The+north+quay");
    expect(mapsLink(quay, "android")).toBe("geo:51.50735,-0.12776?q=51.50735%2C-0.12776(The%20north%20quay)");
    expect(mapsLink({ latitude: 1, longitude: 2 }, "other")).toBe("geo:1.00000,2.00000?q=1.00000%2C2.00000");
    expect(formatCoordinates({ latitude: 1, longitude: -2.5 })).toBe("1.00000, -2.50000");
  });

  it("says what to do when the device refuses, takes too long, or cannot tell", () => {
    expect(locationErrorText(1)).toMatch(/not allowed/);
    expect(locationErrorText(3)).toMatch(/too long/);
    expect(locationErrorText(2)).toMatch(/could not find/);
    expect(locationErrorText(undefined)).toMatch(/could not find/);
  });
});

describe("AC-8: who may ask where the device is", () => {
  it("Permissions-Policy lets this origin ask for the location, and nobody else; the camera stays off", () => {
    const policy = SECURITY_HEADERS["Permissions-Policy"]!;
    expect(policy).toContain("geolocation=(self)");
    expect(policy).not.toContain("geolocation=*");
    expect(policy).not.toMatch(/geolocation=\([^)]*https?:/);
    // The camera is this origin's too since HD-10 (photos to send, the linking code); no other origin's.
    expect(policy).toContain("camera=(self)");
  });

  it("the native apps declare the location permission, with wording that says when and why", () => {
    const manifest = readFileSync(path.join(repo, "apps/mobile/android/app/src/main/AndroidManifest.xml"), "utf8");
    expect(manifest).toMatch(/<uses-permission android:name="android\.permission\.ACCESS_COARSE_LOCATION" \/>/);
    expect(manifest).toMatch(/<uses-permission android:name="android\.permission\.ACCESS_FINE_LOCATION" \/>/);
    // Nothing that would let the app read the location while it is closed.
    expect(manifest).not.toContain("ACCESS_BACKGROUND_LOCATION");
    // The mesh's Bluetooth scan still promises not to be used for location.
    expect(manifest).toContain('android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation"');

    const plist = readFileSync(path.join(repo, "apps/mobile/ios/App/App/Info.plist"), "utf8");
    const wording = /<key>NSLocationWhenInUseUsageDescription<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? "";
    expect(wording).toMatch(/only when you choose to send it/);
    expect(wording).toMatch(/once/);
    expect(wording).toMatch(/does not track/);
    expect(plist).not.toContain("NSLocationAlwaysAndWhenInUseUsageDescription");
    expect(plist).not.toContain("NSLocationAlwaysUsageDescription");
  });
});

describe("AC-7/AC-8 in a group where only admins send (up-groups GR-2)", () => {
  it("a poll, a location and a contact card are posts: refused from anyone else, and dropped if a modified client sends one; a vote, like a reaction, is not", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Harbour Crew", memberIds: [BEN, CHIARA] });
    await settle(all);
    await setGroupSettings(asha.messenger.groups, group.id, { send: "admins" });
    await settle(all);

    // Ben is not an admin: his own client sends none of them.
    await expect(sendPoll(ben.messenger, group.id, { question: "Where?", options: ["Quay", "Pier"], multiple: false })).rejects.toThrow(/Only admins/);
    await expect(sendLocation(ben.messenger, group.id, quay)).rejects.toThrow(/Only admins/);
    await expect(sendContact(ben.messenger, group.id, card)).rejects.toThrow(/Only admins/);

    // A modified client sends a location card anyway: nobody stores or shows it.
    const forged: TextPayload = { v: 1, kind: "text", id: newMessageId(), conversationId: group.id, sentAt: new Date(tick()).toISOString(), body: locationBody(quay), location: quay };
    await ben.store.commit({ outbox: [{ id: forged.id, conversationId: group.id, createdAt: forged.sentAt, payload: forged, attempt: null, tries: 0 }] });
    ben.messenger.pump();
    await settle(all);
    for (const device of [asha, chiara]) expect(await device.store.message(forged.id)).toBeFalsy();

    // The admin's poll arrives, and Ben may answer it: a vote is an answer, as a reaction is, not a post.
    const poll = await sendPoll(asha.messenger, group.id, { question: "Where?", options: ["Quay", "Pier"], multiple: false });
    await settle(all);
    await votePoll(ben.messenger.actions, group.id, poll.id, [1]);
    await settle(all);
    for (const device of all) expect(Object.keys((await device.store.message(poll.id))!.pollVotes ?? {})).toEqual([BEN]);
  });
});
