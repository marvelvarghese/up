import type {
  ConversationWithMembers,
  Device,
  DeviceBundle,
  PreKeyCounts as StoredCounts,
} from "@saas/db/messaging";
import type { PreKeyBundle, PreKeyCounts, PublicConversation, PublicDevice } from "@saas/contracts/messaging";
import { conversationPublicId, devicePublicId } from "./ids.js";

export function toPublicConversation(value: ConversationWithMembers): PublicConversation {
  return {
    id: conversationPublicId(value.conversation.id),
    kind: value.conversation.kind,
    createdBy: value.conversation.createdBy,
    createdAt: value.conversation.createdAt.toISOString(),
    members: value.members.map((member) => ({
      userId: member.userId,
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
    })),
  };
}

export function toPublicDevice(device: Device): PublicDevice {
  return {
    id: devicePublicId(device.id),
    deviceNumber: device.deviceNumber,
    name: device.name,
    registrationId: device.registrationId,
    identityKey: device.identityKey,
    createdAt: device.createdAt.toISOString(),
    lastSeenAt: device.lastSeenAt.toISOString(),
    revokedAt: device.revokedAt ? device.revokedAt.toISOString() : null,
  };
}

export function toPublicCounts(counts: StoredCounts): PreKeyCounts {
  return { oneTime: counts.oneTime, kyberOneTime: counts.kyberOneTime };
}

/**
 * A device's bundle for the wire, or null when the device cannot be reached:
 * without a signed prekey and some Kyber key there is no session to start.
 * Registration always stores both, so null means a row was lost, not a normal
 * state; the device still appears in the response's `deviceIds`.
 */
export function toPublicBundle(bundle: DeviceBundle): PreKeyBundle | null {
  const kyber = bundle.kyberOneTimePreKey ?? bundle.kyberLastResortPreKey;
  if (!bundle.signedPreKey || !kyber) return null;
  return {
    deviceId: devicePublicId(bundle.device.id),
    deviceNumber: bundle.device.deviceNumber,
    registrationId: bundle.device.registrationId,
    identityKey: bundle.device.identityKey,
    signedPreKey: {
      keyId: bundle.signedPreKey.keyId,
      publicKey: bundle.signedPreKey.publicKey,
      signature: bundle.signedPreKey.signature,
    },
    ...(bundle.oneTimePreKey
      ? { oneTimePreKey: { keyId: bundle.oneTimePreKey.keyId, publicKey: bundle.oneTimePreKey.publicKey } }
      : {}),
    kyberPreKey: {
      keyId: kyber.keyId,
      publicKey: kyber.publicKey,
      signature: kyber.signature,
      lastResort: !bundle.kyberOneTimePreKey,
    },
  };
}
