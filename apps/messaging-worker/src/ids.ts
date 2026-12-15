import { hexToUuid, uuidToHex } from "@saas/db/ids";

export function generateRequestId(): string {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return `req_${hex}`;
}

export function parseOrgPublicId(publicId: string): string | null {
  if (!publicId.startsWith("org_")) return null;
  return hexToUuid(publicId.slice(4));
}

/** `dev_<32 hex>` → the device's UUID, or null when it is not a device id. */
export function parseDevicePublicId(publicId: string): string | null {
  if (!publicId.startsWith("dev_")) return null;
  return hexToUuid(publicId.slice(4));
}

/** A device's UUID → its public id, `dev_<32 hex>`. */
export function devicePublicId(uuid: string): string {
  return `dev_${uuidToHex(uuid)}`;
}

/** `cnv_<32 hex>` → the conversation's UUID, or null when it is not a conversation id. */
export function parseConversationPublicId(publicId: string): string | null {
  if (!publicId.startsWith("cnv_")) return null;
  return hexToUuid(publicId.slice(4));
}

/** A conversation's UUID → its public id, `cnv_<32 hex>`. */
export function conversationPublicId(uuid: string): string {
  return `cnv_${uuidToHex(uuid)}`;
}

/** `sts_<32 hex>` → the Status item's UUID, or null when it is not one. */
export function parseStatusPublicId(publicId: string): string | null {
  if (!publicId.startsWith("sts_")) return null;
  return hexToUuid(publicId.slice(4));
}

/** A Status item's UUID → its public id, `sts_<32 hex>`. */
export function statusPublicId(uuid: string): string {
  return `sts_${uuidToHex(uuid)}`;
}

const ATTACHMENT_ID_RE = /^att_[0-9a-f]{32}$/;

/** `att_<32 hex>`: an attachment's id. Random, never derived from its content. */
export function isAttachmentPublicId(value: string): boolean {
  return ATTACHMENT_ID_RE.test(value);
}

/** A fresh attachment id: 128 random bits. */
export function newAttachmentPublicId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return `att_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const ENVELOPE_ID_RE = /^env_[0-9a-f]{32}$/;

/** `env_<32 hex>`: the only spelling of an envelope id (lowercase, so ids sort as text). */
export function isEnvelopePublicId(value: unknown): value is string {
  return typeof value === "string" && ENVELOPE_ID_RE.test(value);
}

/**
 * The id of THE direct conversation between two members of a workspace:
 * SHA-256 over the workspace and the pair in a fixed order, cut to a UUID.
 * Opening a direct conversation inserts this id, so the same pair can never
 * hold two (the second insert meets the first one's primary key), whichever
 * of them asks and however many times at once.
 *
 * The id is not a secret and grants nothing: every route checks membership.
 */
export async function directConversationId(orgId: string, userA: string, userB: string): Promise<string> {
  const [first, second] = userA < userB ? [userA, userB] : [userB, userA];
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`up:direct:v1\n${orgId}\n${first}\n${second}`),
  );
  const bytes = new Uint8Array(digest).slice(0, 16);
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hexToUuid(hex)!;
}

const SUBJECT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * A member is addressed by their subject id (`usr_<32 hex>`), the same value
 * the members list returns as `subjectId`. Only the shape is checked here;
 * whether it names a member of the workspace is membership-worker's answer.
 */
export function isSubjectId(value: string): boolean {
  return SUBJECT_ID_RE.test(value);
}

/** An org's UUID → its public id, `org_<32 hex>`: how mesh credentials name the workspace. */
export function orgPublicId(uuid: string): string {
  return `org_${uuidToHex(uuid)}`;
}
