import { deleteForEveryone } from "@web-console-next/lib/up/actions/delete";
import { canEdit } from "@web-console-next/lib/up/actions/edit";
import { canForward } from "@web-console-next/lib/up/actions/forward";
import { draftPoll, pollBody, pollTally, sendPoll, votePoll } from "@web-console-next/lib/up/actions/polls";
import type { Poll, PollVotePayload } from "@web-console-next/lib/up/actions/wire";
import { toBase64 } from "@web-console-next/lib/up/base64";
import { WireError, decodePayload, encodePayload, newMessageId, type TextPayload } from "@web-console-next/lib/up/wire";
import { FakeUpServer } from "../../e2e/fake-up-server";
import { ASHA, BEN, CHIARA, addDevice, connect, settle, stopAll, tick, type TestDevice } from "./chat-harness";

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

const poll: Poll = { question: "When do we sail?", options: ["Dawn", "Noon", "Dusk"], multiple: false };

/** Hand a device a vote as if `from` had sent it in an ordinary envelope. */
async function deliverVote(to: TestDevice, from: TestDevice, payload: PollVotePayload, envelopeId: string): Promise<void> {
  const encrypted = await from.crypto.encrypt({ name: to.userId, deviceId: to.deviceNumber }, encodePayload(payload));
  await to.messenger.receive({
    id: envelopeId,
    conversationId: payload.conversationId,
    senderUserId: from.userId,
    senderDeviceId: from.deviceId,
    senderDeviceNumber: from.deviceNumber,
    type: encrypted.messageType,
    ciphertext: toBase64(encrypted.body),
    receivedAt: new Date(tick()).toISOString(),
  });
}

describe("AC-7 wire: a poll on a text, and a vote", () => {
  const base = { v: 1 as const, id: "0123456789abcdef0123456789abcdef", conversationId: "cnv_0123456789abcdef0123456789abcdef", sentAt: "2026-12-23T00:00:00.000Z" };
  const text: TextPayload = { ...base, kind: "text", body: pollBody(poll), poll };

  it("a poll round-trips, and its body says the same in plain text for a client that does not know polls", () => {
    expect(decodePayload(encodePayload(text))).toEqual(text);
    expect(text.body).toBe("📊 When do we sail?\n• Dawn\n• Noon\n• Dusk");
  });

  it("refuses a poll with fewer than 2 or more than 12 options, repeated or empty options, or no question", () => {
    const bad = (patch: Partial<Poll> | null) => () => decodePayload(encodePayload({ ...text, poll: patch === null ? ("yes" as unknown as Poll) : { ...poll, ...patch } }));
    expect(bad({ options: ["Only one"] })).toThrow(WireError);
    expect(bad({ options: Array.from({ length: 13 }, (_, i) => `Option ${i}`) })).toThrow(WireError);
    expect(bad({ options: ["Same", "same "] })).toThrow(WireError);
    expect(bad({ options: ["A", " "] })).toThrow(WireError);
    expect(bad({ question: "  " })).toThrow(WireError);
    expect(bad({ multiple: "no" as unknown as boolean })).toThrow(WireError);
    expect(bad(null)).toThrow(WireError);
    // Twelve is allowed.
    const twelve = { ...text, poll: { ...poll, options: Array.from({ length: 12 }, (_, i) => `Option ${i}`) } };
    expect(decodePayload(encodePayload(twelve))).toEqual(twelve);
  });

  it("a vote round-trips; an empty one withdraws; a malformed one is refused", () => {
    const vote: PollVotePayload = { ...base, kind: "poll-vote", pollId: "fedcba9876543210fedcba9876543210", options: [0, 2] };
    expect(decodePayload(encodePayload(vote))).toEqual(vote);
    expect(decodePayload(encodePayload({ ...vote, options: [] }))).toEqual({ ...vote, options: [] });
    const bad = (patch: Record<string, unknown>) => () => decodePayload(encodePayload({ ...vote, ...patch } as PollVotePayload));
    expect(bad({ pollId: "x" })).toThrow(WireError);
    expect(bad({ options: [1, 1] })).toThrow(WireError);
    expect(bad({ options: [12] })).toThrow(WireError);
    expect(bad({ options: [-1] })).toThrow(WireError);
    expect(bad({ options: "0" })).toThrow(WireError);
  });

  it("a drafted poll is trimmed, drops empty rows, and is refused until it is sendable", () => {
    expect(draftPoll("  Lunch? ", [" Soup ", "", "Bread", "  "], true)).toEqual({ question: "Lunch?", options: ["Soup", "Bread"], multiple: true });
    expect(draftPoll("Lunch?", ["Soup", ""], false)).toBeNull();
    expect(draftPoll("", ["Soup", "Bread"], false)).toBeNull();
    expect(draftPoll("Lunch?", ["Soup", "soup"], false)).toBeNull();
  });
});

describe("AC-7: a poll in a group of three", () => {
  it("everyone votes and every device shows the same result; a vote can be changed and withdrawn", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA);
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);

    const sent = await sendPoll(asha.messenger, group.id, poll);
    await settle(all);
    for (const device of all) {
      const stored = (await device.store.message(sent.id))!;
      expect(stored.poll).toEqual(poll);
      expect(stored.body).toBe(pollBody(poll));
      expect(pollTally(stored, device.userId)).toEqual({ counts: [0, 0, 0], voters: 0, mine: [], voterIds: [[], [], []] });
      // The list previews the question; a poll cannot be edited or forwarded.
      expect(device.store.conversation(group.id)?.last?.preview).toContain("When do we sail?");
      expect(canForward(stored)).toBe(false);
    }
    expect(canEdit((await asha.store.message(sent.id))!, Date.parse(sent.sentAt))).toBe(false);

    // Asha: Dawn. Ben: Noon. Chiara: Dawn.
    await votePoll(asha.messenger.actions, group.id, sent.id, [0]);
    await votePoll(ben.messenger.actions, group.id, sent.id, [1]);
    await votePoll(chiara.messenger.actions, group.id, sent.id, [0]);
    await settle(all);
    for (const device of all) {
      const tally = pollTally((await device.store.message(sent.id))!, device.userId);
      expect(tally.counts).toEqual([2, 1, 0]);
      expect(tally.voters).toBe(3);
      expect(tally.voterIds[0]!.sort()).toEqual([ASHA, CHIARA].sort());
    }
    expect(pollTally((await ben.store.message(sent.id))!, BEN).mine).toEqual([1]);

    // Ben changes his mind: he is counted once, in the new place.
    await votePoll(ben.messenger.actions, group.id, sent.id, [2]);
    await settle(all);
    for (const device of all) expect(pollTally((await device.store.message(sent.id))!, device.userId).counts).toEqual([2, 0, 1]);
    // One answer only: a choice of two is refused, here and by everyone else.
    expect(await votePoll(ben.messenger.actions, group.id, sent.id, [0, 1])).toBeNull();
    expect(await votePoll(ben.messenger.actions, group.id, sent.id, [7])).toBeNull();
    // The same choice again sends nothing.
    const quiet = s.sends.length;
    expect(await votePoll(ben.messenger.actions, group.id, sent.id, [2])).toBeNull();
    await settle(all);
    expect(s.sends.length).toBe(quiet);
    // Chiara withdraws: two people have voted.
    await votePoll(chiara.messenger.actions, group.id, sent.id, []);
    await settle(all);
    for (const device of all) {
      const tally = pollTally((await device.store.message(sent.id))!, device.userId);
      expect(tally.counts).toEqual([1, 0, 1]);
      expect(tally.voters).toBe(2);
    }
    // Votes moved no unread count and no preview.
    expect(ben.store.conversation(group.id)?.last?.id).toBe(sent.id);
    expect(ben.store.conversation(group.id)?.unread).toBe(1);
  });

  it("several answers when the poll allows them; a member who was offline gets the votes in order", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    const chiara = await addDevice(s, CHIARA, { connect: false });
    const all = [asha, ben, chiara];
    await settle(all);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN, CHIARA] });
    await settle(all);
    const sent = await sendPoll(asha.messenger, group.id, { question: "Bring what?", options: ["Nets", "Lamp", "Rope"], multiple: true });
    await settle(all);
    await votePoll(ben.messenger.actions, group.id, sent.id, [0, 2]);
    await votePoll(asha.messenger.actions, group.id, sent.id, [2]);
    await settle(all);
    await votePoll(ben.messenger.actions, group.id, sent.id, [1]);
    await settle(all);

    connect(s, chiara);
    await settle(all);
    for (const device of all) {
      const tally = pollTally((await device.store.message(sent.id))!, device.userId);
      expect(tally.counts).toEqual([0, 1, 1]);
      expect(tally.voters).toBe(2);
    }
  });

  it("a late or repeated vote does not double count, and a vote that does not fit the poll is ignored", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await ben.messenger.openDirect(ASHA);
    const sent = await sendPoll(asha.messenger, conv.id, poll);
    await settle([asha, ben]);

    const vote = (options: number[], sentAt: string): PollVotePayload => ({ v: 1, kind: "poll-vote", id: newMessageId(), conversationId: conv.id, sentAt, pollId: sent.id, options });
    const early = new Date(tick()).toISOString();
    const late = new Date(tick()).toISOString();
    await deliverVote(asha, ben, vote([1], late), `env_${"a".repeat(32)}`);
    expect(pollTally((await asha.store.message(sent.id))!, ASHA).counts).toEqual([0, 1, 0]);
    // The same vote sent again under a new envelope, and an older one arriving after it: nothing changes.
    await deliverVote(asha, ben, vote([1], late), `env_${"b".repeat(32)}`);
    await deliverVote(asha, ben, vote([0], early), `env_${"c".repeat(32)}`);
    const tally = pollTally((await asha.store.message(sent.id))!, ASHA);
    expect(tally.counts).toEqual([0, 1, 0]);
    expect(tally.voters).toBe(1);
    // Two answers in a one-answer poll, and an option the poll does not have: ignored, and acked.
    const later = new Date(tick()).toISOString();
    await deliverVote(asha, ben, vote([0, 1], later), `env_${"d".repeat(32)}`);
    await deliverVote(asha, ben, vote([5], later), `env_${"e".repeat(32)}`);
    expect(pollTally((await asha.store.message(sent.id))!, ASHA).counts).toEqual([0, 1, 0]);
    expect(await asha.store.hasEnvelope(`env_${"e".repeat(32)}`)).toBe(true);
    // A vote for a message that is not a poll changes nothing.
    const plain = await asha.messenger.sendText(conv.id, "Not a poll");
    await settle([asha, ben]);
    await deliverVote(asha, ben, { ...vote([0], later), pollId: plain.id }, `env_${"f".repeat(32)}`);
    expect((await asha.store.message(plain.id))?.pollVotes).toBeUndefined();
  });

  it("a poll deleted for everyone takes its votes with it, and no vote lands on what is left", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    const ben = await addDevice(s, BEN);
    await settle([asha, ben]);
    const conv = await asha.messenger.openDirect(BEN);
    await ben.messenger.openDirect(ASHA);
    const sent = await sendPoll(asha.messenger, conv.id, poll);
    await settle([asha, ben]);
    await votePoll(ben.messenger.actions, conv.id, sent.id, [0]);
    await settle([asha, ben]);

    await deleteForEveryone(asha.messenger.actions, conv.id, sent.id);
    await settle([asha, ben]);
    for (const device of [asha, ben]) {
      const gone = (await device.store.message(sent.id))!;
      expect(gone.poll).toBeUndefined();
      expect(gone.pollVotes).toBeUndefined();
      expect(JSON.stringify(gone)).not.toContain("sail");
    }
    expect(await votePoll(ben.messenger.actions, conv.id, sent.id, [1])).toBeNull();
  });

  it("sendPoll refuses what is not a poll", async () => {
    const s = server();
    const asha = await addDevice(s, ASHA);
    await settle([asha]);
    const group = await asha.messenger.createGroup({ name: "Pier", memberIds: [BEN] });
    await expect(sendPoll(asha.messenger, group.id, { question: "One option?", options: ["Yes"], multiple: false })).rejects.toThrow(/2 to 12/);
  });
});
