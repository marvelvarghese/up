/**
 * up-safety SF-2: what a report can carry from this device.
 *
 * A report discloses only what the reporter ticks, and only the reported
 * person's own text. These tests are that rule: which messages are offered,
 * and what the request body holds for a given choice.
 */
import { REPORT_LIMITS } from "@saas/contracts/messaging";
import type { StoredMessage } from "@web-console-next/lib/up/message-store";
import {
  RECENT_OFFERED,
  REPORT_REASON_CHOICES,
  asReportedMessage,
  buildReport,
  offeredMessages,
  reportReasonLabel,
} from "@web-console-next/lib/up/safety/reports";

const ME = "usr_000000000000000000000000000000aa";
const BEN = "usr_000000000000000000000000000000b1";
const CHIARA = "usr_000000000000000000000000000000c2";
const CNV = "cnv_00000000000000000000000000000001";

let n = 0;
function msg(sender: string, body: string, extra: Partial<StoredMessage> = {}): StoredMessage {
  n += 1;
  const at = new Date(Date.UTC(2026, 11, 20, 10, 0, n)).toISOString();
  return { id: `m${n}`, conversationId: CNV, sortAt: at, sentAt: at, kind: "text", senderUserId: sender, mine: sender === ME, body, ...extra } as StoredMessage;
}

beforeEach(() => {
  n = 0;
});

describe("which messages a report offers", () => {
  it("from contact info: the person's latest five text messages, oldest first, and nobody else's", () => {
    const thread = [
      msg(BEN, "one"),
      msg(ME, "my own words"),
      msg(BEN, "two"),
      msg(CHIARA, "someone else"),
      msg(BEN, "three"),
      msg(BEN, "four"),
      msg(BEN, "five"),
      msg(BEN, "six"),
    ];
    const offered = offeredMessages([...thread].reverse(), BEN, null);
    expect(offered.map((m) => m.body)).toEqual(["two", "three", "four", "five", "six"]);
    expect(offered).toHaveLength(RECENT_OFFERED);
  });

  it("from a message: that message and up to nine before it from the same person, never one after it", () => {
    const thread = Array.from({ length: 14 }, (_, i) => msg(BEN, `b${i}`));
    thread.splice(5, 0, msg(ME, "mine"), msg(CHIARA, "hers"));
    const anchor = thread.find((m) => m.body === "b11")!;
    const offered = offeredMessages(thread, BEN, anchor.id);
    expect(offered.map((m) => m.body)).toEqual(["b2", "b3", "b4", "b5", "b6", "b7", "b8", "b9", "b10", "b11"]);
    expect(offered).toHaveLength(REPORT_LIMITS.evidenceMax);
  });

  it("offers nothing that is not their readable text: notices, empty bodies, an unknown anchor", () => {
    const thread = [
      msg(BEN, "", {}),
      msg(BEN, "   "),
      msg(BEN, "Group updated", { kind: "group_event" }),
      msg(BEN, "code changed", { kind: "identity_changed" }),
      msg(BEN, "real"),
    ];
    expect(offeredMessages(thread, BEN, null).map((m) => m.body)).toEqual(["real"]);
    expect(offeredMessages(thread, BEN, "not-a-message")).toEqual([]);
    // Opened from someone else's message, about Ben: nothing of theirs is offered.
    const hers = msg(CHIARA, "hers");
    expect(offeredMessages([...thread, hers], BEN, hers.id)).toEqual([]);
  });
});

describe("what counts as something a person wrote", () => {
  it("a poll is offered as its question and options; notices and deleted messages are not", () => {
    const poll = msg(BEN, "Lunch?\n1. Noon\n2. One", { poll: { question: "Lunch?", options: ["Noon", "One"], multiple: false } } as Partial<StoredMessage>);
    const thread = [
      poll,
      msg(BEN, "", { kind: "call" }),
      msg(BEN, "Ben made the group admins-only", { kind: "group_event" }),
      msg(BEN, "Disappearing messages on", { kind: "disappearing_event" }),
      msg(BEN, "", { kind: "undecryptable" }),
      msg(BEN, "was here", { deletedBy: BEN } as Partial<StoredMessage>),
    ];
    expect(offeredMessages(thread, BEN, null).map((m) => m.id)).toEqual([poll.id]);
    expect(asReportedMessage(poll).text).toBe("Lunch?\n1. Noon\n2. One");
    // A report cannot be opened from a notice either: nothing is offered for one.
    for (const notice of thread.slice(1)) expect(offeredMessages(thread, BEN, notice.id)).toEqual([]);
  });
});

describe("a place, a contact card and a voice note (AC-8, MD-4)", () => {
  it("each is offered as the plain line its sender put in the body, and the report carries that line and nothing else", () => {
    const place = msg(BEN, "📍 The quay (51.50000, -0.12000)", { location: { latitude: 51.5, longitude: -0.12, label: "The quay" } } as Partial<StoredMessage>);
    const card = msg(BEN, "👤 Chiara Bianchi", { contact: { userId: CHIARA, name: "Chiara Bianchi" } } as Partial<StoredMessage>);
    const voice = msg(BEN, "🎤 Voice message (0:12)", { attachment: { kind: "voice", durationMs: 12_000 } } as unknown as Partial<StoredMessage>);
    const offered = offeredMessages([place, card, voice], BEN, null);
    expect(offered.map((m) => m.id)).toEqual([place.id, card.id, voice.id]);
    const sent = offered.map(asReportedMessage);
    expect(sent.map((m) => m.text)).toEqual(["📍 The quay (51.50000, -0.12000)", "👤 Chiara Bianchi", "🎤 Voice message (0:12)"]);
    // Only who, when and that line: no coordinates field, no member id, no recording or key.
    for (const m of sent) expect(Object.keys(m).sort()).toEqual(["senderUserId", "sentAt", "text"]);
  });
});

describe("what a report sends", () => {
  it("nothing from the chats unless ticked: a reason alone is a whole report", () => {
    const offered = [msg(BEN, "one"), msg(BEN, "two")];
    expect(buildReport({ reportedUserId: BEN, reason: "spam", note: "   ", offered, chosenIds: new Set() })).toEqual({
      reportedUserId: BEN,
      reason: "spam",
    });
  });

  it("the ticked messages only, in the order sent, as sender, time and text", () => {
    const offered = [msg(BEN, "one"), msg(BEN, "two"), msg(BEN, "three")];
    const body = buildReport({
      reportedUserId: BEN,
      reason: "harassment",
      note: "  please look  ",
      offered,
      chosenIds: new Set([offered[2]!.id, offered[0]!.id, "something-not-offered"]),
    });
    expect(body).toEqual({
      reportedUserId: BEN,
      reason: "harassment",
      note: "please look",
      messages: [
        { senderUserId: BEN, sentAt: offered[0]!.sentAt, text: "one" },
        { senderUserId: BEN, sentAt: offered[2]!.sentAt, text: "three" },
      ],
    });
    // Nothing else of the stored message travels: no ids, no reactions, no reply quote.
    expect(Object.keys(body.messages![0]!).sort()).toEqual(["senderUserId", "sentAt", "text"]);
  });

  it("keeps within the server's limits: a long note and a long message are cut, and the cut is marked", () => {
    const long = msg(BEN, "x".repeat(REPORT_LIMITS.evidenceTextMax + 50));
    const sent = asReportedMessage(long);
    expect(sent.text).toHaveLength(REPORT_LIMITS.evidenceTextMax);
    expect(sent.text.endsWith(" […]")).toBe(true);
    const body = buildReport({ reportedUserId: BEN, reason: "other", note: "n".repeat(REPORT_LIMITS.noteMax + 9), offered: [long], chosenIds: new Set([long.id]) });
    expect(body.note).toHaveLength(REPORT_LIMITS.noteMax);
  });

  it("names every reason the server accepts", () => {
    expect(REPORT_REASON_CHOICES.map((choice) => choice.id)).toEqual(["spam", "harassment", "illegal", "other"]);
    expect(reportReasonLabel("illegal")).toBe("Something illegal");
  });
});
