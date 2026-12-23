/**
 * Who sees a member's Status (GR-5, design §7).
 *
 * ONE FUNCTION DECIDES: `statusAudience`. The Status provider calls it when
 * an item is posted, and the safety lane's block list (SF-1) goes through
 * its `blocked` argument: a blocked person is never in the audience,
 * whatever the member chose.
 *
 * The members in the audience get the item's key (`status-key`). Every other
 * member gets a `status-skip` for the same item, the same length, through
 * the same direct conversations, so the server, which sees an envelope go to
 * every member either way, cannot tell who was chosen. A device that gets a
 * skip holds no key for the item and does not show it.
 */
import type { MessageStore, StatusRecord } from "../message-store";
import type { StatusKeyPayload } from "../wire";

export type StatusAudienceSetting =
  | { mode: "everyone" }
  /** Everyone in the workspace except these people. */
  | { mode: "except"; userIds: string[] }
  /** Only these people. */
  | { mode: "only"; userIds: string[] };

export const DEFAULT_STATUS_AUDIENCE: StatusAudienceSetting = { mode: "everyone" };

/**
 * The members who get the key of a Status posted now: `members` (the
 * workspace's people) less the poster, less whoever the setting leaves out,
 * less anyone blocked. Someone named in the setting who has left the
 * workspace is simply not there to send to.
 */
export function statusAudience(input: {
  members: readonly string[];
  selfId: string;
  setting: StatusAudienceSetting;
  /** People this member has blocked (SF-1). */
  blocked?: readonly string[];
}): string[] {
  const { setting } = input;
  const blocked = new Set(input.blocked ?? []);
  const named = new Set(setting.mode === "everyone" ? [] : setting.userIds);
  return [...new Set(input.members)].filter((userId) => {
    if (userId === input.selfId || blocked.has(userId)) return false;
    if (setting.mode === "except") return !named.has(userId);
    if (setting.mode === "only") return named.has(userId);
    return true;
  });
}

/**
 * The members who get a `status-skip` instead: everyone else but the poster
 * and the people they blocked, who are sent nothing at all (SF-1; the server
 * knows of a block already, so there is nothing to hide from it there).
 */
export function statusSkipped(members: readonly string[], selfId: string, audience: readonly string[], blocked: readonly string[] = []): string[] {
  const chosen = new Set(audience);
  const out = new Set(blocked);
  return [...new Set(members)].filter((userId) => userId !== selfId && !chosen.has(userId) && !out.has(userId));
}

// -- The choice, remembered on this device -------------------------------------------

/** The name the choice is stored under (./own-sync.ts sets it from another device's note). */
export const STATUS_AUDIENCE_SETTING = "status-audience";
const SETTING = STATUS_AUDIENCE_SETTING;

function isIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 1000 && value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64);
}

/** Read a stored or received setting; anything malformed is "everyone". */
export function parseStatusAudience(value: unknown): StatusAudienceSetting {
  if (!value || typeof value !== "object") return DEFAULT_STATUS_AUDIENCE;
  const v = value as { mode?: unknown; userIds?: unknown };
  if ((v.mode === "except" || v.mode === "only") && isIds(v.userIds)) return { mode: v.mode, userIds: [...new Set(v.userIds)] };
  return DEFAULT_STATUS_AUDIENCE;
}

export function readStatusAudience(store: Pick<MessageStore, "setting">): StatusAudienceSetting {
  return parseStatusAudience(store.setting(SETTING));
}

/** Remember the choice, sealed like everything else in the device's store. "Except nobody" is "everyone". */
export async function saveStatusAudience(
  store: Pick<MessageStore, "commit">,
  setting: StatusAudienceSetting,
  at: string = new Date().toISOString(),
): Promise<StatusAudienceSetting> {
  const clean = parseStatusAudience(setting);
  const stored = clean.mode === "except" && clean.userIds.length === 0 ? DEFAULT_STATUS_AUDIENCE : clean;
  // When it was set: a linked device keeps whichever choice is newer (./own-sync.ts).
  await store.commit({ settings: { [SETTING]: stored, [`${SETTING}:at`]: at } });
  return stored;
}

// -- The skip ----------------------------------------------------------------------

/** Sent in place of a `status-key` to a member who is not in the audience. */
export interface StatusSkipPayload {
  v: 1;
  kind: "status-skip";
  id: string;
  conversationId: string;
  sentAt: string;
  /** `sts_<32 hex>`. */
  statusId: string;
  /** Random characters, so the payload is as long as the `status-key` it stands in for. */
  pad: string;
  /** When the item expires: the receiving device forgets the skip then. */
  expiresAt: string;
}

const STATUS_ID = /^sts_[0-9a-f]{32}$/;
const PAD = /^[A-Za-z0-9+/=]{0,64}$/;

export function decodeStatusSkip(
  r: Record<string, unknown>,
  base: Pick<StatusSkipPayload, "v" | "id" | "conversationId" | "sentAt">,
  fail: (message: string) => never,
): StatusSkipPayload | null {
  if (r.kind !== "status-skip") return null;
  if (typeof r.statusId !== "string" || !STATUS_ID.test(r.statusId)) return fail("bad status id");
  if (typeof r.pad !== "string" || !PAD.test(r.pad)) return fail("bad status skip");
  if (typeof r.expiresAt !== "string" || Number.isNaN(Date.parse(r.expiresAt))) return fail("bad expiry");
  return { ...base, kind: "status-skip", statusId: r.statusId, pad: r.pad, expiresAt: r.expiresAt };
}

/**
 * The skip that stands in for `key`: the same fields in the same order with
 * the key's place taken by random characters, one fewer because the kind's
 * name is one longer. Encoded, the two are the same number of bytes.
 */
export function statusSkipFor(
  key: Pick<StatusKeyPayload, "statusId" | "key" | "expiresAt">,
  base: Pick<StatusSkipPayload, "id" | "conversationId" | "sentAt">,
  random: (bytes: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b),
): StatusSkipPayload {
  const length = key.key.length - ("status-skip".length - "status-key".length);
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const pad = Array.from(random(new Uint8Array(Math.max(0, length))), (byte) => alphabet[byte % 64]).join("");
  return { v: 1, kind: "status-skip", id: base.id, conversationId: base.conversationId, sentAt: base.sentAt, statusId: key.statusId, pad, expiresAt: key.expiresAt };
}

/**
 * What a device keeps of a skip that arrived: a record with no key, so the
 * item is left off the Status tab until it expires. Null if the device
 * already knows the item, or it has expired. The envelope's sender is the
 * author: nobody can hide someone else's Status from a member.
 */
export function skippedStatusRecord(
  known: StatusRecord | null,
  payload: StatusSkipPayload,
  from: { senderUserId: string; receivedAt: string; now: number },
): StatusRecord | null {
  if (known || !(Date.parse(payload.expiresAt) > from.now)) return null;
  return {
    id: payload.statusId,
    authorUserId: from.senderUserId,
    key: "",
    expiresAt: payload.expiresAt,
    receivedAt: from.receivedAt,
    seen: true,
    viewSent: true,
    viewers: [],
    skipped: true,
  };
}

/** Whether a live item is shown to this member: not if its author's device sent a skip for it. */
export function isSkippedStatus(record: StatusRecord | null | undefined, authorUserId: string): boolean {
  return Boolean(record?.skipped && record.authorUserId === authorUserId);
}
