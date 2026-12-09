/**
 * What this browser remembers about its registration: the record kept inside
 * the crypto store (`setAppData`), so it is encrypted with the keys and can
 * never be present without them or missing beside them.
 *
 * It holds identifiers and two timestamps. No key ever goes in here.
 * Dependency-free.
 */

export const DEVICE_RECORD_VERSION = 1;

export interface DeviceRecord {
  v: typeof DEVICE_RECORD_VERSION;
  /** The workspace this device is registered in (`org_…`). */
  orgId: string;
  /** The member (`usr_…`): the name half of the protocol address. */
  userId: string;
  /** The server's id for this device (`dev_…`). */
  deviceId: string;
  /** The device half of the protocol address, 1..127. */
  deviceNumber: number;
  /** When the server registered it (ISO 8601). */
  registeredAt: string;
  /** When the current signed prekey was made (epoch ms): rotation is by age. */
  signedPreKeyAt: number;
  /** When the member dismissed the first-run notice (epoch ms), or null. */
  noticeSeenAt: number | null;
}

export function serializeDeviceRecord(record: DeviceRecord): string {
  return JSON.stringify(record);
}

/**
 * Read a record back. Anything that is not a well-formed record for this
 * workspace and member reads as "not registered": a store is only ever opened
 * under the name of its own workspace and member, so a mismatch means the
 * record is not ours to trust.
 */
export function parseDeviceRecord(
  text: string | null | undefined,
  expected: { orgId: string; userId: string },
): DeviceRecord | null {
  if (!text) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const r = value as Record<string, unknown>;
  if (r.v !== DEVICE_RECORD_VERSION) return null;
  if (r.orgId !== expected.orgId || r.userId !== expected.userId) return null;
  if (typeof r.deviceId !== "string" || !/^dev_[0-9a-f]{32}$/.test(r.deviceId)) return null;
  if (!isDeviceNumber(r.deviceNumber)) return null;
  if (typeof r.registeredAt !== "string") return null;
  if (typeof r.signedPreKeyAt !== "number" || !Number.isFinite(r.signedPreKeyAt)) return null;
  const noticeSeenAt = typeof r.noticeSeenAt === "number" && Number.isFinite(r.noticeSeenAt) ? r.noticeSeenAt : null;
  return {
    v: DEVICE_RECORD_VERSION,
    orgId: r.orgId,
    userId: r.userId,
    deviceId: r.deviceId,
    deviceNumber: r.deviceNumber,
    registeredAt: r.registeredAt,
    signedPreKeyAt: r.signedPreKeyAt,
    noticeSeenAt,
  };
}

export function isDeviceNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 127;
}

/**
 * The device number the server assigned. libsignal addresses a device as
 * (name, 1..127). The server is to return `deviceNumber` with each device;
 * until it does, a member has one device (linking is UP4) and its number is 1.
 */
export function deviceNumberOf(device: { deviceNumber?: unknown }): number {
  return isDeviceNumber(device.deviceNumber) ? device.deviceNumber : 1;
}

/** The name of the crypto store for one member in one workspace. */
export function cryptoStoreName(orgId: string, userId: string): string {
  return `${orgId}.${userId}`;
}
