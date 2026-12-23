/**
 * The messenger's API with the mesh behind it (up-mesh MS-6). Online, every
 * call goes to the server unchanged. When the server cannot be reached and
 * this phone is in a mesh, the offline pack answers in the server's place:
 *
 * - `createConversation` (direct): the conversation's id, computed exactly as
 *   the server computes it, so a chat started offline is the same chat online.
 * - `fetchPreKeyBundles`: the pack's bundles (no one-time prekey, design §5).
 * - `sendMessage`: checks the envelopes against the pack's device list,
 *   answering `409 device_list_mismatch` as the server would (the messenger
 *   already knows what to do with it), then carries them over the mesh and
 *   answers `mesh_carried`: the messenger shows the message as sent over the
 *   mesh and keeps it in the outbox for the server, which still owes the
 *   devices that were not nearby (one outbox, two roads: design §7).
 *
 * Online, a send the server took is also offered to recipient devices that
 * are nearby right now, which may be offline. A device that gets a message by
 * both roads gets the same ciphertext twice, and libsignal drops the repeat.
 */

import type {
  ConversationResponse,
  PreKeyBundlesResponse,
  SendMessageRequest,
  SendMessageResponse,
} from "@saas/contracts/messaging";
import type { MessageStore } from "../message-store";
import { MESH_CARRIED, type MessengerApi } from "../messenger";
import type { MeshRuntime } from "./mesh-runtime";
import { directConversationId, packBundles, packDeviceList } from "./offline-pack";

export interface MeshAwareOptions {
  mesh: () => MeshRuntime | null;
  store: () => MessageStore | null;
  userId: string;
  deviceId: string;
  now?: () => number;
}

/** No HTTP status at all: the request never reached the server. */
export function unreachable(error: unknown): boolean {
  if (error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number") {
    return (error as { status: number }).status === 0;
  }
  return true;
}

function apiError(status: number, code: string, message: string, details?: unknown): Error {
  return Object.assign(new Error(message), { status, code, ...(details ? { details } : {}) });
}



export function meshAwareApi(api: MessengerApi, o: MeshAwareOptions): MessengerApi {
  const now = o.now ?? Date.now;
  /** Idempotency keys of attempts the mesh already carried: a retry does not flood them again. */
  const carried = new Set<string>();
  const offline = () => {
    const mesh = o.mesh();
    const pack = mesh?.running ? mesh.pack() : null;
    return mesh && pack ? { mesh, pack } : null;
  };

  return {
    ...api,

    async createConversation(body) {
      try {
        return await api.createConversation(body);
      } catch (error) {
        const m = offline();
        if (!m || !unreachable(error) || body.kind !== "direct") throw error;
        if (!m.pack.devices.some((d) => d.userId === body.userId)) throw error;
        const at = new Date(now()).toISOString();
        const response: ConversationResponse = {
          conversation: {
            id: await directConversationId(m.pack.org, o.userId, body.userId),
            kind: "direct",
            createdBy: o.userId,
            createdAt: at,
            members: [
              { userId: o.userId, role: "member", joinedAt: at },
              { userId: body.userId, role: "member", joinedAt: at },
            ],
          },
        };
        return response;
      }
    },

    async fetchPreKeyBundles(userId, excludeDevice) {
      try {
        return await api.fetchPreKeyBundles(userId, excludeDevice);
      } catch (error) {
        const m = offline();
        if (!m || !unreachable(error)) throw error;
        const bundles = packBundles(m.pack, userId, excludeDevice);
        if (bundles.length === 0) throw error;
        const response: PreKeyBundlesResponse = {
          userId,
          deviceIds: bundles.map((b) => b.deviceId),
          devices: bundles.map((b) => ({ deviceId: b.deviceId, deviceNumber: b.deviceNumber })),
          bundles,
        };
        return response;
      }
    },

    async sendMessage(conversationId, body, idempotencyKey) {
      let response: SendMessageResponse;
      try {
        response = await sendCreatingDirect(conversationId, body, idempotencyKey);
      } catch (error) {
        const m = offline();
        if (!m || !unreachable(error)) throw error;
        return sendOverMesh(m.mesh, m.pack, conversationId, body, idempotencyKey, error);
      }
      // Online too: recipient devices in range right now may be offline; the mesh reaches them first.
      const mesh = o.mesh();
      if (mesh?.running && !body.ephemeral && !carried.has(idempotencyKey)) {
        const nearby = new Set(mesh.nearbyDevices());
        const envelopes = body.envelopes.filter((e) => nearby.has(e.deviceId));
        if (envelopes.length > 0) {
          carried.add(idempotencyKey);
          void mesh.send(conversationId, { ...body, envelopes }, response.sentAt).catch(() => undefined);
        }
      }
      return response;
    },
  };

  /**
   * A direct conversation started offline does not exist on the server yet:
   * the first send there opens it (idempotent, and the id is the same) and
   * goes again.
   */
  async function sendCreatingDirect(conversationId: string, body: SendMessageRequest, idempotencyKey: string): Promise<SendMessageResponse> {
    try {
      return await api.sendMessage(conversationId, body, idempotencyKey);
    } catch (error) {
      const conversation = o.store()?.conversation(conversationId);
      const notFound = error && typeof error === "object" && (error as { status?: unknown }).status === 404;
      if (!notFound || conversation?.kind !== "direct" || !conversation.peerUserId) throw error;
      const { conversation: opened } = await api.createConversation({ kind: "direct", userId: conversation.peerUserId });
      if (opened.id !== conversationId) throw error;
      // The 404 is remembered under the original key; this try gets its own, the same on every retry of this attempt.
      return api.sendMessage(conversationId, body, await derivedKey(idempotencyKey, "direct-open"));
    }
  }

  async function sendOverMesh(
    mesh: MeshRuntime,
    pack: NonNullable<ReturnType<MeshRuntime["pack"]>>,
    conversationId: string,
    body: SendMessageRequest,
    idempotencyKey: string,
    original: unknown,
  ): Promise<SendMessageResponse> {
    // A note between a member's own devices (up-flow FL-1) names only those devices: it waits for the server road.
    if (body.ownDevicesOnly) throw original;
    const sentAt = new Date(now()).toISOString();
    const conversation = o.store()?.conversation(conversationId);
    if (!conversation) throw original;
    const expected = packDeviceList(pack, conversation.memberIds, o.deviceId);
    if (expected.length === 0) throw original;
    const named = new Set(body.envelopes.map((e) => e.deviceId));
    const wanted = new Set(expected.map((d) => d.deviceId));
    const missing = [...wanted].filter((id) => !named.has(id));
    const extra = [...named].filter((id) => !wanted.has(id));
    if (missing.length > 0 || extra.length > 0) {
      throw apiError(409, "device_list_mismatch", "The device list changed", { devices: expected, missing, extra });
    }
    // Typing indicators do not cross the mesh.
    if (body.ephemeral) return { sentAt, envelopes: [], dropped: [] };
    // Carried already (and held in the mesh for whoever comes): wait for the server road.
    if (carried.has(idempotencyKey)) throw original;
    const taken = await mesh.send(conversationId, body, sentAt);
    // Nobody to hand it to yet: the outbox tries again later.
    if (taken.length === 0) throw original;
    carried.add(idempotencyKey);
    throw apiError(0, MESH_CARRIED, "Carried over the mesh; the server road is still owed");
  }
}

/** A UUID-shaped key derived from another: stable, so a retry of the same attempt is the same request. */
async function derivedKey(key: string, purpose: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${purpose}\n${key}`)));
  digest[6] = (digest[6]! & 0x0f) | 0x40;
  digest[8] = (digest[8]! & 0x3f) | 0x80;
  const h = Array.from(digest.slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
