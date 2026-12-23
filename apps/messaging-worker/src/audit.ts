import type { SqlExecutor } from "@saas/db/d1";
import { createEventsRepository } from "@saas/db/events";
import type { ActorContext } from "./router.js";
import { conversationPublicId, devicePublicId } from "./ids.js";

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let hex = "";
  for (let i = 0; i < buf.length; i++) {
    hex += buf[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export interface DeviceAuditInput {
  type: "device.registered" | "device.revoked" | "mesh.credential_issued";
  orgId: string;
  actor: ActorContext;
  deviceId: string;
  /** Null when the caller does not have it at hand (a device revoked in bulk). */
  deviceName: string | null;
  requestId: string;
  occurredAt: Date;
  description: string;
  /** Facts about the change. NEVER key material: ids, counts and flags only. */
  payload: Record<string, string | number | boolean | string[]>;
}

/**
 * Append a device event and its audit entry through the baseline's events
 * tables (one atomic batch for the pair).
 *
 * Best-effort, on purpose: the device write has already committed and D1
 * cannot join the two in one transaction. Failing the request here would tell
 * a browser its registration failed when it succeeded, and its retry would
 * register a second device. A lost audit entry is logged (ids only) instead.
 */
export async function recordDeviceEvent(executor: SqlExecutor, input: DeviceAuditInput): Promise<void> {
  try {
    const result = await createEventsRepository(executor).appendEventWithAudit({
      event: {
        id: randomHex(16),
        type: input.type,
        version: 1,
        source: "messaging-worker",
        occurredAt: input.occurredAt,
        actorType: input.actor.subjectType,
        actorId: input.actor.subjectId,
        orgId: input.orgId,
        subjectKind: "device",
        subjectId: input.deviceId,
        subjectName: input.deviceName,
        requestId: input.requestId,
        payload: { deviceId: devicePublicId(input.deviceId), ...input.payload },
      },
      audit: {
        id: randomHex(16),
        category: "messaging",
        description: input.description,
      },
    });
    if (!result.ok) throw new Error(result.error.kind);
  } catch {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "messaging.audit_append_failed",
        type: input.type,
        requestId: input.requestId,
        deviceId: devicePublicId(input.deviceId),
      }),
    );
  }
}

export interface ConversationAuditInput {
  type: "conversation.created" | "conversation.member_added" | "conversation.member_removed" | "conversation.roles_changed" | "conversation.invite_changed";
  orgId: string;
  actor: ActorContext;
  conversationId: string;
  requestId: string;
  occurredAt: Date;
  description: string;
  /** Facts about the change: ids, kinds and counts. A conversation has no name here to leak. */
  payload: Record<string, string | number | boolean | string[]>;
}

/**
 * Append a conversation event and its audit entry. Best-effort for the same
 * reason as `recordDeviceEvent`: the membership write has committed.
 *
 * NEVER A MESSAGE. Sending, receiving and acknowledging leave no audit entry
 * at all: who wrote to whom, and when, is not something this trail records.
 */
export async function recordConversationEvent(executor: SqlExecutor, input: ConversationAuditInput): Promise<void> {
  const publicId = conversationPublicId(input.conversationId);
  try {
    const result = await createEventsRepository(executor).appendEventWithAudit({
      event: {
        id: randomHex(16),
        type: input.type,
        version: 1,
        source: "messaging-worker",
        occurredAt: input.occurredAt,
        actorType: input.actor.subjectType,
        actorId: input.actor.subjectId,
        orgId: input.orgId,
        subjectKind: "conversation",
        subjectId: input.conversationId,
        subjectName: null,
        requestId: input.requestId,
        payload: { conversationId: publicId, ...input.payload },
      },
      audit: {
        id: randomHex(16),
        category: "messaging",
        description: input.description,
      },
    });
    if (!result.ok) throw new Error(result.error.kind);
  } catch {
    console.warn(
      JSON.stringify({
        level: "warn",
        msg: "messaging.audit_append_failed",
        type: input.type,
        requestId: input.requestId,
        conversationId: publicId,
      }),
    );
  }
}

export interface MeshPackAuditInput {
  orgId: string;
  actor: ActorContext;
  requestId: string;
  occurredAt: Date;
  /** Counts only. */
  payload: Record<string, number>;
}

/**
 * Who fetched the workspace's offline pack (up-mesh MS-4): the public keys
 * of every device. Best-effort, like the device events.
 */
/** A bridge handed envelopes another phone carried to the server (up-mesh MS-10): counts only. */
export async function recordMeshBridgeEvent(executor: SqlExecutor, input: MeshPackAuditInput): Promise<void> {
  try {
    const result = await createEventsRepository(executor).appendEventWithAudit({
      event: {
        id: randomHex(16),
        type: "mesh.bridged",
        version: 1,
        source: "messaging-worker",
        occurredAt: input.occurredAt,
        actorType: input.actor.subjectType,
        actorId: input.actor.subjectId,
        orgId: input.orgId,
        subjectKind: "workspace",
        subjectId: input.orgId,
        subjectName: null,
        requestId: input.requestId,
        payload: input.payload,
      },
      audit: {
        id: randomHex(16),
        category: "messaging",
        description: "Mesh envelopes bridged to the server",
      },
    });
    if (!result.ok) throw new Error(result.error.kind);
  } catch {
    console.warn(JSON.stringify({ level: "warn", msg: "messaging.audit_append_failed", type: "mesh.bridged", requestId: input.requestId }));
  }
}

export async function recordMeshPackEvent(executor: SqlExecutor, input: MeshPackAuditInput): Promise<void> {
  try {
    const result = await createEventsRepository(executor).appendEventWithAudit({
      event: {
        id: randomHex(16),
        type: "mesh.pack_fetched",
        version: 1,
        source: "messaging-worker",
        occurredAt: input.occurredAt,
        actorType: input.actor.subjectType,
        actorId: input.actor.subjectId,
        orgId: input.orgId,
        subjectKind: "workspace",
        subjectId: input.orgId,
        subjectName: null,
        requestId: input.requestId,
        payload: input.payload,
      },
      audit: {
        id: randomHex(16),
        category: "messaging",
        description: "Mesh offline pack fetched",
      },
    });
    if (!result.ok) throw new Error(result.error.kind);
  } catch {
    console.warn(JSON.stringify({ level: "warn", msg: "messaging.audit_append_failed", type: "mesh.pack_fetched", requestId: input.requestId }));
  }
}
