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
 *   already knows what to do with it), then carries them over the mesh.
 *
 * The messenger cannot tell the difference, which is the point: its outbox,
 * retries, receipts and ticks are the same on both roads.
 */

import type {
  ConversationResponse,
  PreKeyBundlesResponse,
  SendMessageRequest,
  SendMessageResponse,
} from "@saas/contracts/messaging";
import type { MessageStore } from "../message-store";
import type { MessengerApi } from "../messenger";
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
      try {
        return await api.sendMessage(conversationId, body, idempotencyKey);
      } catch (error) {
        const m = offline();
        if (!m || !unreachable(error)) throw error;
        return sendOverMesh(m.mesh, m.pack, conversationId, body, error);
      }
    },
  };

  async function sendOverMesh(
    mesh: MeshRuntime,
    pack: NonNullable<ReturnType<MeshRuntime["pack"]>>,
    conversationId: string,
    body: SendMessageRequest,
    original: unknown,
  ): Promise<SendMessageResponse> {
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
    const taken = await mesh.send(conversationId, body, sentAt);
    // Nobody to hand it to yet: the outbox tries again later.
    if (taken.length === 0) throw original;
    return { sentAt, envelopes: taken, dropped: [] };
  }
}
