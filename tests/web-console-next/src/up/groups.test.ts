import {
  MAX_GROUP_NAME_LENGTH,
  MAX_GROUP_PHOTO_BYTES,
  SENDER_KEY_MESSAGE_TYPE,
  WireError,
  decodePayload,
  encodePayload,
  type GroupStatePayload,
  type SenderKeyPayload,
} from "@web-console-next/lib/up/wire";
import { toBase64, fromBase64 } from "@web-console-next/lib/up/base64";
import { visibleConversations } from "@web-console-next/lib/up/thread-layout";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, settle, stopAll, thread } from "./chat-harness";

const DAVE = "usr_000000000000000000000000000000d3";

function threePeopleServer(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
    { userId: CHIARA, displayName: "Chiara Bianchi", email: "chiara@example.com", role: "admin" },
    { userId: DAVE, displayName: "Dave Patel", email: "dave@example.com", role: "viewer" },
  ]);
}

afterEach(() => {
  stopAll();
});

describe("UP4 wire payloads: sender-key and group-state", () => {
  const base = {
    v: 1 as const,
    id: "0123456789abcdef0123456789abcdef",
    conversationId: "cnv_0123456789abcdef0123456789abcdef",
    sentAt: "2026-12-11T00:00:00.000Z",
  };

  it("round-trips sender-key payloads with and without piggybacked ciphertext", () => {
    const withCt: SenderKeyPayload = {
      ...base,
      kind: "sender-key",
      distribution: toBase64(new Uint8Array([1, 2, 3, 4])),
      ciphertext: toBase64(new Uint8Array([5, 6, 7, 8])),
    };
    expect(decodePayload(encodePayload(withCt))).toEqual(withCt);

    const withoutCt: SenderKeyPayload = {
      ...base,
      kind: "sender-key",
      distribution: toBase64(new Uint8Array([9, 10])),
    };
    expect(decodePayload(encodePayload(withoutCt))).toEqual(withoutCt);
  });

  it("round-trips group-state payloads and validates name and photo limits", () => {
    const state: GroupStatePayload = {
      ...base,
      kind: "group-state",
      revision: 2,
      name: "Harbour Crew",
      photo: { contentType: "image/webp", data: toBase64(new Uint8Array([1, 2, 3])) },
      event: { type: "renamed", name: "Harbour Crew" },
    };
    expect(decodePayload(encodePayload(state))).toEqual(state);

    const tooLongName: GroupStatePayload = { ...state, name: "a".repeat(MAX_GROUP_NAME_LENGTH + 1) };
    expect(() => decodePayload(encodePayload(tooLongName))).toThrow(WireError);

    const tooBigPhoto: GroupStatePayload = {
      ...state,
      photo: { contentType: "image/webp", data: toBase64(new Uint8Array(MAX_GROUP_PHOTO_BYTES + 128)) },
    };
    expect(() => decodePayload(encodePayload(tooBigPhoto))).toThrow(WireError);
  });
});

describe("UP4 group messaging with sender keys", () => {
  it("creates a group of three, delivers encrypted name/photo, and sends one sender-key ciphertext per recipient device", async () => {
    const server = threePeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const chiara = await addDevice(server, CHIARA);
    await settle([asha, ben, chiara]);

    const groupPhoto = { contentType: "image/webp" as const, data: toBase64(new Uint8Array([0x52, 0x49, 0x46, 0x46])) };
    const group = await asha.messenger.createGroup({
      name: "Weekend Plan",
      memberIds: [BEN, CHIARA],
      photo: groupPhoto,
    });
    await settle([asha, ben, chiara]);

    // The server stores no group title or photo.
    const serverConv = server.conversations.get(group.id)!;
    expect(serverConv.kind).toBe("group");
    expect(JSON.stringify(serverConv)).not.toContain("Weekend Plan");

    // Ben and Chiara received the encrypted group state.
    expect(ben.store.conversation(group.id)?.groupName).toBe("Weekend Plan");
    expect(ben.store.conversation(group.id)?.groupPhoto).toEqual(groupPhoto);
    expect(chiara.store.conversation(group.id)?.groupName).toBe("Weekend Plan");

    // Now Asha sends two text messages. Because Ben & Chiara already received Asha's sender key
    // during group creation, BOTH text messages go out as ONE groupEncrypt (type 7) with identical ciphertext!
    const encryptBefore = asha.crypto.groupEncryptCalls;
    const sendsBefore = server.sends.length;
    await asha.messenger.sendText(group.id, "First group message");
    await settle([asha, ben, chiara]);

    expect(asha.crypto.groupEncryptCalls).toBe(encryptBefore + 1);
    const textSend = server.sends.slice(sendsBefore).find((s) => s.userId === ASHA && s.body.envelopes.length === 2)!;
    expect(textSend).toBeDefined();
    expect(textSend.body.envelopes.map((e) => e.type)).toEqual([SENDER_KEY_MESSAGE_TYPE, SENDER_KEY_MESSAGE_TYPE]);
    // Identical sender-key ciphertext shared across both recipient devices!
    expect(textSend.body.envelopes[0]!.ciphertext).toBe(textSend.body.envelopes[1]!.ciphertext);

    // Ben and Chiara both decrypted the message and can reply.
    expect((await thread(ben, group.id)).some((m) => m.kind === "text" && m.body === "First group message")).toBe(true);
    expect((await thread(chiara, group.id)).some((m) => m.kind === "text" && m.body === "First group message")).toBe(true);

    await ben.messenger.sendText(group.id, "Hello from Ben");
    await chiara.messenger.sendText(group.id, "Hello from Chiara");
    await settle([asha, ben, chiara]);

    expect((await thread(asha, group.id)).some((m) => m.body === "Hello from Ben")).toBe(true);
    expect((await thread(asha, group.id)).some((m) => m.body === "Hello from Chiara")).toBe(true);

    // The Groups chip filter lists only groups.
    const groupsOnly = visibleConversations(ben.store.conversations(), {
      filter: "groups",
      query: "",
      activeId: null,
      nameOf: (c) => c.groupName ?? "",
    });
    expect(groupsOnly.map((c) => c.id)).toEqual([group.id]);
  });

  it("rotates sender keys on member removal so the removed member cannot decrypt later messages", async () => {
    const server = threePeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const chiara = await addDevice(server, CHIARA);
    await settle([asha, ben, chiara]);

    const group = await asha.messenger.createGroup({ name: "Core Team", memberIds: [BEN, CHIARA] });
    await settle([asha, ben, chiara]);

    await asha.messenger.sendText(group.id, "Before removal");
    await settle([asha, ben, chiara]);
    expect((await thread(chiara, group.id)).some((m) => m.body === "Before removal")).toBe(true);

    const keyBeforeRemoval = asha.store.conversation(group.id)?.senderKeyId;
    expect(keyBeforeRemoval).toBeTruthy();

    // Admin removes Chiara.
    await asha.messenger.removeGroupMember(group.id, CHIARA);
    await settle([asha, ben, chiara]);

    const keyAfterRemoval = asha.store.conversation(group.id)?.senderKeyId;
    expect(keyAfterRemoval).toBeTruthy();
    expect(keyAfterRemoval).not.toBe(keyBeforeRemoval);

    // Asha sends a secret message after Chiara was removed.
    const sendsBefore = server.sends.length;
    await asha.messenger.sendText(group.id, "Secret after removal");
    await settle([asha, ben, chiara]);

    // Ben got it; Chiara did not.
    expect((await thread(ben, group.id)).some((m) => m.body === "Secret after removal")).toBe(true);
    expect((await thread(chiara, group.id)).some((m) => m.body === "Secret after removal")).toBe(false);

    // Even if the post-removal sender-key ciphertext is handed directly to Chiara's crypto store,
    // decryption fails with `no_sender_key` because Chiara never received the rotated sender key!
    const postSend = server.sends
      .slice(sendsBefore)
      .find((s) => s.userId === ASHA && s.body.envelopes.length === 1 && s.body.envelopes[0]!.type === SENDER_KEY_MESSAGE_TYPE)!;
    expect(postSend).toBeDefined();
    await expect(
      chiara.crypto.groupDecrypt({ name: ASHA, deviceId: asha.deviceNumber }, fromBase64(postSend.body.envelopes[0]!.ciphertext)),
    ).rejects.toMatchObject({ code: "no_sender_key" });

    // Ben also rotates his sender key automatically when he sends next!
    const benSendsBefore = server.sends.length;
    await ben.messenger.sendText(group.id, "Ben secret after removal");
    await settle([asha, ben, chiara]);
    expect((await thread(asha, group.id)).some((m) => m.body === "Ben secret after removal")).toBe(true);
    // Ben's second message is a pure type-7 ciphertext under Ben's rotated key.
    const benSendsBefore2 = server.sends.length;
    await ben.messenger.sendText(group.id, "Ben second secret");
    await settle([asha, ben, chiara]);
    const benPostSend = server.sends
      .slice(benSendsBefore2)
      .find((s) => s.userId === BEN && s.body.envelopes.length === 1 && s.body.envelopes[0]!.type === SENDER_KEY_MESSAGE_TYPE)!;
    expect(benPostSend).toBeDefined();
    expect(benSendsBefore).toBeLessThan(benSendsBefore2);
    await expect(
      chiara.crypto.groupDecrypt({ name: BEN, deviceId: ben.deviceNumber }, fromBase64(benPostSend.body.envelopes[0]!.ciphertext)),
    ).rejects.toMatchObject({ code: "no_sender_key" });
  });

  it("lets admins rename, change photo, add members, and lets non-admins leave", async () => {
    const server = threePeopleServer();
    const asha = await addDevice(server, ASHA);
    const ben = await addDevice(server, BEN);
    const chiara = await addDevice(server, CHIARA);
    const dave = await addDevice(server, DAVE);
    await settle([asha, ben, chiara, dave]);

    const group = await asha.messenger.createGroup({ name: "Initial Name", memberIds: [BEN, CHIARA] });
    await settle([asha, ben, chiara, dave]);

    // Non-admin cannot rename.
    await expect(ben.messenger.updateGroupInfo(group.id, { name: "Hijack" })).rejects.toThrow(/admin/i);

    // Admin renames and updates photo.
    const photo = { contentType: "image/jpeg" as const, data: toBase64(new Uint8Array([0xff, 0xd8, 0xff])) };
    await asha.messenger.updateGroupInfo(group.id, { name: "Renamed Crew" });
    await asha.messenger.updateGroupInfo(group.id, { photo });
    await settle([asha, ben, chiara]);

    expect(ben.store.conversation(group.id)?.groupName).toBe("Renamed Crew");
    expect(ben.store.conversation(group.id)?.groupPhoto).toEqual(photo);

    // Admin adds Dave: Dave immediately gets the group name and photo.
    await asha.messenger.addGroupMembers(group.id, [DAVE]);
    await settle([asha, ben, chiara, dave]);
    expect(dave.store.conversation(group.id)?.groupName).toBe("Renamed Crew");
    expect(dave.store.conversation(group.id)?.groupPhoto).toEqual(photo);

    // Ben leaves the group.
    await ben.messenger.leaveGroup(group.id);
    expect(ben.store.conversation(group.id)?.left).toBe(true);

    // Asha can still send to Chiara and Dave after Ben leaves (409 triggers rotation & retry).
    await asha.messenger.sendText(group.id, "After Ben left");
    await settle([asha, ben, chiara, dave]);
    expect((await thread(chiara, group.id)).some((m) => m.body === "After Ben left")).toBe(true);
    expect((await thread(dave, group.id)).some((m) => m.body === "After Ben left")).toBe(true);
    expect((await thread(ben, group.id)).some((m) => m.body === "After Ben left")).toBe(false);
  });
});
