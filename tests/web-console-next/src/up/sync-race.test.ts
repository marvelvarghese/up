import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, addDevice, connect, settle, stopAll } from "./chat-harness";

// HD-2 (found on WebKit): opening Up with messages waiting, the conversation
// list from the server came back while a message was being stored. The sync
// had read the conversation before that message and wrote its copy back after,
// so the message's unread count (and preview) was lost.

afterEach(() => stopAll());

function twoPeople(): FakeUpServer {
  return new FakeUpServer([
    { userId: ASHA, displayName: "Asha Rao", email: "asha@example.com", role: "owner" },
    { userId: BEN, displayName: "Ben Okafor", email: "ben@example.com", role: "viewer" },
  ]);
}

it("a conversation sync that lands while messages are being stored keeps their unread count and preview", async () => {
  const server = twoPeople();
  const asha = await addDevice(server, ASHA);
  const ben = await addDevice(server, BEN, { connect: false });

  const conversation = await asha.messenger.openDirect(BEN);
  await asha.messenger.sendText(conversation.id, "Are you there?");
  await asha.messenger.sendText(conversation.id, "Call me when you see this");
  await settle([asha]);

  // Hold Ben's first decryption, so storing that message occupies the queue.
  let releaseDecrypt!: () => void;
  const decryptHeld = new Promise<void>((resolve) => (releaseDecrypt = resolve));
  let decryptStarted!: () => void;
  const decrypting = new Promise<void>((resolve) => (decryptStarted = resolve));
  const decrypt = ben.crypto.decrypt.bind(ben.crypto);
  let first = true;
  ben.crypto.decrypt = async (...args: Parameters<typeof decrypt>) => {
    if (first) {
      first = false;
      decryptStarted();
      await decryptHeld;
    }
    return decrypt(...args);
  };

  // The list comes back while that message is mid-way through being stored.
  const list = ben.api.listConversations.bind(ben.api);
  ben.api.listConversations = async (cursor) => {
    connect(server, ben);
    await decrypting;
    return list(cursor);
  };

  const sync = ben.messenger.syncConversations();
  await decrypting;
  await new Promise((resolve) => setTimeout(resolve, 5));
  releaseDecrypt();
  await sync;
  await settle([asha, ben]);

  const stored = ben.store.conversation(conversation.id);
  expect(stored?.unread).toBe(2);
  expect(stored?.last).not.toBeNull();
});
