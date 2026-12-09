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

const SUBJECT_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * A member is addressed by their subject id (`usr_<32 hex>`), the same value
 * the members list returns as `subjectId`. Only the shape is checked here;
 * whether it names a member of the workspace is membership-worker's answer.
 */
export function isSubjectId(value: string): boolean {
  return SUBJECT_ID_RE.test(value);
}
