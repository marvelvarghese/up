/**
 * What the offline pack (up-mesh MS-4) can answer in the server's place
 * when there is no internet: who is in a conversation's device list, each
 * device's prekey bundle (signed + Kyber last resort, no one-time key: design
 * §5), and the id of a direct conversation that does not exist yet.
 */

import type { DeviceListEntry, OfflinePackResponse, PreKeyBundle } from "@saas/contracts/messaging";

/**
 * The id the server gives the direct conversation between two members
 * (messaging-worker `directConversationId`), computed here: the same two
 * people get the same conversation, online or not.
 */
export async function directConversationId(orgPublicId: string, userA: string, userB: string): Promise<string> {
  const hex = orgPublicId.replace(/^org_/, "");
  if (!/^[0-9a-f]{32}$/.test(hex)) throw new Error("not a workspace id");
  const orgUuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const [first, second] = userA < userB ? [userA, userB] : [userB, userA];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`up:direct:v1\n${orgUuid}\n${first}\n${second}`));
  let out = "";
  for (const byte of new Uint8Array(digest).slice(0, 16)) out += byte.toString(16).padStart(2, "0");
  return `cnv_${out}`;
}

/** Every active device of these members, as the pack knows them, minus `exceptDevice`. */
export function packDeviceList(pack: OfflinePackResponse, memberIds: readonly string[], exceptDevice: string): DeviceListEntry[] {
  const members = new Set(memberIds);
  return pack.devices
    .filter((d) => members.has(d.userId) && d.deviceId !== exceptDevice)
    .map((d) => ({ userId: d.userId, deviceId: d.deviceId, deviceNumber: d.deviceNumber }));
}

/** A member's prekey bundles from the pack: no one-time prekey is ever in one. */
export function packBundles(pack: OfflinePackResponse, userId: string, exceptDevice?: string): PreKeyBundle[] {
  return pack.devices
    .filter((d) => d.userId === userId && d.deviceId !== exceptDevice)
    .map((d) => ({
      deviceId: d.deviceId,
      deviceNumber: d.deviceNumber,
      registrationId: d.registrationId,
      identityKey: d.identityKey,
      signedPreKey: d.signedPreKey,
      kyberPreKey: { ...d.kyberLastResortPreKey, lastResort: true },
    }));
}

export function packDevice(pack: OfflinePackResponse, deviceId: string) {
  return pack.devices.find((d) => d.deviceId === deviceId) ?? null;
}
