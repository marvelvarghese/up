/**
 * The wire kinds the message actions add (up-actions; design:
 * specs/epics/up-actions/design.md). Each travels inside the ciphertext like
 * any other payload (../wire.ts), so the server learns nothing new, and a
 * client that does not know a kind acks and ignores it.
 *
 *   { v: 1, kind: "edit",   id, conversationId, sentAt, targetId, body }   (AC-1)
 *   { v: 1, kind: "delete", id, conversationId, sentAt, targetId }         (AC-2)
 *
 * This file imports only types from ../wire.ts, which calls `decodeAction`
 * for the kinds it does not know itself.
 */
import type { TextPayload } from "../wire";

type Base = Pick<TextPayload, "v" | "id" | "conversationId" | "sentAt">;

/** The same cap as a text message's body (../wire.ts `MAX_TEXT_LENGTH`). */
const MAX_BODY_LENGTH = 16_000;
const ID = /^[0-9a-f]{32}$/;

/** The sender corrects the text of a message they sent (AC-1). */
export interface EditPayload extends Base {
  kind: "edit";
  /** The client message id of the message being corrected. */
  targetId: string;
  /** The whole new text. */
  body: string;
}

/** Take a message back from every device: its sender, or an admin of the group (AC-2). */
export interface DeletePayload extends Base {
  kind: "delete";
  /** The client message id of the message being deleted. */
  targetId: string;
}

export type ActionPayload = EditPayload | DeletePayload;

const ACTION_KINDS: ReadonlySet<string> = new Set<ActionPayload["kind"]>(["edit", "delete"]);

export function isActionKind(kind: string): kind is ActionPayload["kind"] {
  return ACTION_KINDS.has(kind);
}

export function isActionPayload(payload: { kind: string }): payload is ActionPayload {
  return isActionKind(payload.kind);
}

/**
 * Read one of this file's kinds from a decoded envelope. Returns null for a
 * kind that is not one of them; calls `fail` (which throws ../wire.ts's
 * `WireError`) for one that is but is malformed.
 */
export function decodeAction(r: Record<string, unknown>, base: Base, fail: (message: string) => never): ActionPayload | null {
  if (r.kind === "edit") {
    if (typeof r.targetId !== "string" || !ID.test(r.targetId)) fail("bad edit targetId");
    if (typeof r.body !== "string" || r.body.length === 0 || r.body.length > MAX_BODY_LENGTH) fail("bad edit body");
    return { ...base, kind: "edit", targetId: r.targetId as string, body: r.body as string };
  }
  if (r.kind === "delete") {
    if (typeof r.targetId !== "string" || !ID.test(r.targetId)) fail("bad delete targetId");
    return { ...base, kind: "delete", targetId: r.targetId as string };
  }
  return null;
}
