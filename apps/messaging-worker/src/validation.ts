import { MESSAGING_LIMITS } from "@saas/contracts/messaging";
import type {
  KyberPreKey,
  OneTimePreKey,
  RegisterDeviceRequest,
  ReplenishPreKeysRequest,
  SignedPreKey,
} from "@saas/contracts/messaging";
import { isEnvelopePublicId, isSubjectId, parseDevicePublicId } from "./ids.js";

// Shape and size checks for uploaded key material.
//
// The server does not link libsignal and never verifies a signature or does a
// key agreement: a key is bytes of a known length behind a known type byte.
// These checks exist so that a malformed upload is refused at the door rather
// than handed to another member's browser, and so that nothing unbounded is
// written to the database. Whether a key is cryptographically sound is the
// receiving client's question, answered when it verifies the signed prekey
// against the identity key.

/** Type byte libsignal puts in front of a Curve25519 public key. */
const EC_KEY_TYPE = 0x05;
/** Type byte libsignal puts in front of a Kyber1024 public key. */
const KYBER_KEY_TYPE = 0x08;

/** Largest request body accepted: 200 Kyber keys are about 450 KB of JSON. */
export const MAX_BODY_BYTES = 1_048_576;

/** Stop collecting after this many problems: the response stays small. */
const MAX_REPORTED_FIELDS = 20;

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface Base64Info {
  /** Decoded length in bytes. */
  length: number;
  /** The first decoded byte, or -1 for an empty value. */
  firstByte: number;
}

/**
 * Inspect a standard, padded base64 string without decoding it. Returns null
 * unless the string is CANONICAL: the right alphabet, the right padding, and
 * zero in the unused trailing bits. Canonical matters because identity keys
 * are compared as text: one key must have exactly one spelling.
 */
export function inspectBase64(value: string): Base64Info | null {
  if (!B64_RE.test(value)) return null;
  if (value.length === 0) return { length: 0, firstByte: -1 };

  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  if (padding === 2) {
    // Two data characters carry 12 bits for one byte: the low 4 must be zero.
    if ((B64_ALPHABET.indexOf(value[value.length - 3]!) & 0x0f) !== 0) return null;
  } else if (padding === 1) {
    // Three data characters carry 18 bits for two bytes: the low 2 must be zero.
    if ((B64_ALPHABET.indexOf(value[value.length - 2]!) & 0x03) !== 0) return null;
  }

  const firstByte = (B64_ALPHABET.indexOf(value[0]!) << 2) | (B64_ALPHABET.indexOf(value[1]!) >> 4);
  return { length: (value.length / 4) * 3 - padding, firstByte };
}

type Fields = Record<string, string[]>;

class Collector {
  readonly fields: Fields = {};
  private count = 0;

  add(field: string, message: string): void {
    if (this.count >= MAX_REPORTED_FIELDS) return;
    this.count += 1;
    (this.fields[field] ??= []).push(message);
  }

  get empty(): boolean {
    return this.count === 0;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkInteger(c: Collector, field: string, value: unknown, min: number, max: number): value is number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    c.add(field, `Must be an integer between ${min} and ${max}`);
    return false;
  }
  return true;
}

function checkBytes(
  c: Collector,
  field: string,
  value: unknown,
  bytes: number,
  typeByte: number | null,
): value is string {
  if (typeof value !== "string") {
    c.add(field, "Must be a base64 string");
    return false;
  }
  // Cheap bound before the regex: nothing valid is longer than its encoding.
  if (value.length !== Math.ceil(bytes / 3) * 4) {
    c.add(field, `Must be standard padded base64 of exactly ${bytes} bytes`);
    return false;
  }
  const info = inspectBase64(value);
  if (!info || info.length !== bytes) {
    c.add(field, `Must be standard padded base64 of exactly ${bytes} bytes`);
    return false;
  }
  if (typeByte !== null && info.firstByte !== typeByte) {
    c.add(field, `Must start with the key type byte 0x${typeByte.toString(16).padStart(2, "0")}`);
    return false;
  }
  return true;
}

function checkKeyId(c: Collector, field: string, value: unknown): value is number {
  return checkInteger(c, field, value, MESSAGING_LIMITS.minKeyId, MESSAGING_LIMITS.maxKeyId);
}

function parseSignedPreKey(c: Collector, field: string, value: unknown): SignedPreKey | null {
  if (!isPlainObject(value)) {
    c.add(field, "Must be an object with keyId, publicKey and signature");
    return null;
  }
  const okId = checkKeyId(c, `${field}.keyId`, value.keyId);
  const okKey = checkBytes(c, `${field}.publicKey`, value.publicKey, MESSAGING_LIMITS.ecPublicKeyBytes, EC_KEY_TYPE);
  const okSig = checkBytes(c, `${field}.signature`, value.signature, MESSAGING_LIMITS.signatureBytes, null);
  if (!okId || !okKey || !okSig) return null;
  return { keyId: value.keyId as number, publicKey: value.publicKey as string, signature: value.signature as string };
}

function parseKyberPreKey(c: Collector, field: string, value: unknown): KyberPreKey | null {
  if (!isPlainObject(value)) {
    c.add(field, "Must be an object with keyId, publicKey and signature");
    return null;
  }
  const okId = checkKeyId(c, `${field}.keyId`, value.keyId);
  const okKey = checkBytes(
    c,
    `${field}.publicKey`,
    value.publicKey,
    MESSAGING_LIMITS.kyberPublicKeyBytes,
    KYBER_KEY_TYPE,
  );
  const okSig = checkBytes(c, `${field}.signature`, value.signature, MESSAGING_LIMITS.signatureBytes, null);
  if (!okId || !okKey || !okSig) return null;
  return { keyId: value.keyId as number, publicKey: value.publicKey as string, signature: value.signature as string };
}

function parseOneTimePreKey(c: Collector, field: string, value: unknown): OneTimePreKey | null {
  if (!isPlainObject(value)) {
    c.add(field, "Must be an object with keyId and publicKey");
    return null;
  }
  const okId = checkKeyId(c, `${field}.keyId`, value.keyId);
  const okKey = checkBytes(c, `${field}.publicKey`, value.publicKey, MESSAGING_LIMITS.ecPublicKeyBytes, EC_KEY_TYPE);
  if (!okId || !okKey) return null;
  return { keyId: value.keyId as number, publicKey: value.publicKey as string };
}

function parseKeyList<T extends { keyId: number }>(
  c: Collector,
  field: string,
  value: unknown,
  parseOne: (c: Collector, field: string, value: unknown) => T | null,
): T[] {
  if (!Array.isArray(value)) {
    c.add(field, "Must be an array");
    return [];
  }
  if (value.length > MESSAGING_LIMITS.maxKeysPerUpload) {
    c.add(field, `At most ${MESSAGING_LIMITS.maxKeysPerUpload} keys per upload`);
    return [];
  }
  const out: T[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < value.length; i++) {
    const key = parseOne(c, `${field}[${i}]`, value[i]);
    if (!key) continue;
    if (seen.has(key.keyId)) {
      c.add(`${field}[${i}].keyId`, "Duplicate key id in this upload");
      continue;
    }
    seen.add(key.keyId);
    out.push(key);
  }
  return out;
}

export type Validated<T> = { ok: true; value: T } | { ok: false; fields: Fields };

export type ValidRegisterDevice = Required<RegisterDeviceRequest>;

export function validateRegisterDevice(body: unknown): Validated<ValidRegisterDevice> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const c = new Collector();

  checkInteger(
    c,
    "registrationId",
    body.registrationId,
    MESSAGING_LIMITS.minRegistrationId,
    MESSAGING_LIMITS.maxRegistrationId,
  );
  checkBytes(c, "identityKey", body.identityKey, MESSAGING_LIMITS.identityKeyBytes, EC_KEY_TYPE);

  let name = "";
  if (typeof body.name !== "string") {
    c.add("name", "Must be a string");
  } else {
    name = body.name.trim();
    const length = Array.from(name).length;
    if (length < 1 || length > MESSAGING_LIMITS.maxDeviceNameLength) {
      c.add("name", `Must be 1 to ${MESSAGING_LIMITS.maxDeviceNameLength} characters`);
    }
  }

  const signedPreKey = parseSignedPreKey(c, "signedPreKey", body.signedPreKey);
  const kyberLastResortPreKey = parseKyberPreKey(c, "kyberLastResortPreKey", body.kyberLastResortPreKey);
  const oneTimePreKeys = parseKeyList(c, "oneTimePreKeys", body.oneTimePreKeys, parseOneTimePreKey);
  const kyberOneTimePreKeys = parseKeyList(c, "kyberOneTimePreKeys", body.kyberOneTimePreKeys, parseKyberPreKey);

  if (body.replaceIdentity !== undefined && typeof body.replaceIdentity !== "boolean") {
    c.add("replaceIdentity", "Must be a boolean");
  }

  if (!c.empty || !signedPreKey || !kyberLastResortPreKey) return { ok: false, fields: c.fields };
  return {
    ok: true,
    value: {
      registrationId: body.registrationId as number,
      identityKey: body.identityKey as string,
      name,
      signedPreKey,
      kyberLastResortPreKey,
      oneTimePreKeys,
      kyberOneTimePreKeys,
      replaceIdentity: body.replaceIdentity === true,
    },
  };
}

export interface ValidReplenishPreKeys {
  oneTimePreKeys: OneTimePreKey[];
  kyberOneTimePreKeys: KyberPreKey[];
  signedPreKey: SignedPreKey | null;
  kyberLastResortPreKey: KyberPreKey | null;
}

export function validateReplenishPreKeys(body: unknown): Validated<ValidReplenishPreKeys> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const c = new Collector();
  const request = body as { [K in keyof ReplenishPreKeysRequest]: unknown };

  const oneTimePreKeys =
    request.oneTimePreKeys === undefined
      ? []
      : parseKeyList(c, "oneTimePreKeys", request.oneTimePreKeys, parseOneTimePreKey);
  const kyberOneTimePreKeys =
    request.kyberOneTimePreKeys === undefined
      ? []
      : parseKeyList(c, "kyberOneTimePreKeys", request.kyberOneTimePreKeys, parseKyberPreKey);
  const signedPreKey =
    request.signedPreKey === undefined ? null : parseSignedPreKey(c, "signedPreKey", request.signedPreKey);
  const kyberLastResortPreKey =
    request.kyberLastResortPreKey === undefined
      ? null
      : parseKyberPreKey(c, "kyberLastResortPreKey", request.kyberLastResortPreKey);

  if (!c.empty) return { ok: false, fields: c.fields };
  if (oneTimePreKeys.length === 0 && kyberOneTimePreKeys.length === 0 && !signedPreKey && !kyberLastResortPreKey) {
    return {
      ok: false,
      fields: {
        body: ["Provide oneTimePreKeys, kyberOneTimePreKeys, signedPreKey or kyberLastResortPreKey"],
      },
    };
  }
  return { ok: true, value: { oneTimePreKeys, kyberOneTimePreKeys, signedPreKey, kyberLastResortPreKey } };
}

// ── Conversations ───────────────────────────────────────────

function parseSubjectIds(c: Collector, field: string, value: unknown, max: number): string[] {
  if (!Array.isArray(value)) {
    c.add(field, "Must be an array of member ids");
    return [];
  }
  if (value.length > max) {
    c.add(field, `At most ${max} member ids`);
    return [];
  }
  const seen = new Set<string>();
  for (let i = 0; i < value.length; i++) {
    const id: unknown = value[i];
    if (typeof id !== "string" || !isSubjectId(id)) {
      c.add(`${field}[${i}]`, "Must be a member id");
      continue;
    }
    seen.add(id);
  }
  return [...seen];
}

export type ValidCreateConversation = { kind: "direct"; userId: string } | { kind: "group"; userIds: string[] };

/** Shape only: who the ids name, and how many members that makes with the caller, is the handler's question. */
export function validateCreateConversation(body: unknown): Validated<ValidCreateConversation> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const c = new Collector();
  if (body.kind === "direct") {
    if (typeof body.userId !== "string" || !isSubjectId(body.userId)) {
      c.add("userId", "Must be a member id");
      return { ok: false, fields: c.fields };
    }
    return { ok: true, value: { kind: "direct", userId: body.userId } };
  }
  if (body.kind === "group") {
    const userIds = parseSubjectIds(c, "userIds", body.userIds, MESSAGING_LIMITS.maxConversationMembers);
    if (!c.empty) return { ok: false, fields: c.fields };
    return { ok: true, value: { kind: "group", userIds } };
  }
  c.add("kind", "Must be direct or group");
  return { ok: false, fields: c.fields };
}

export interface ValidUpdateMembers {
  add: string[];
  remove: string[];
}

export function validateUpdateMembers(body: unknown): Validated<ValidUpdateMembers> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const c = new Collector();
  const add =
    body.add === undefined ? [] : parseSubjectIds(c, "add", body.add, MESSAGING_LIMITS.maxConversationMembers);
  const remove =
    body.remove === undefined
      ? []
      : parseSubjectIds(c, "remove", body.remove, MESSAGING_LIMITS.maxConversationMembers);
  if (!c.empty) return { ok: false, fields: c.fields };
  if (add.length === 0 && remove.length === 0) {
    return { ok: false, fields: { body: ["Provide add or remove"] } };
  }
  if (add.some((id) => remove.includes(id))) {
    return { ok: false, fields: { body: ["A member id cannot be in both add and remove"] } };
  }
  return { ok: true, value: { add, remove } };
}

export interface ValidUpdateRoles {
  promote: string[];
  demote: string[];
}

/** up-groups GR-1. Shape only: whether the ids are members of the group is the repository's question. */
export function validateUpdateRoles(body: unknown): Validated<ValidUpdateRoles> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const c = new Collector();
  for (const key of Object.keys(body)) {
    if (key !== "promote" && key !== "demote") c.add(key, "Unknown field");
  }
  const promote =
    body.promote === undefined ? [] : parseSubjectIds(c, "promote", body.promote, MESSAGING_LIMITS.maxConversationMembers);
  const demote =
    body.demote === undefined ? [] : parseSubjectIds(c, "demote", body.demote, MESSAGING_LIMITS.maxConversationMembers);
  if (!c.empty) return { ok: false, fields: c.fields };
  if (promote.length === 0 && demote.length === 0) {
    return { ok: false, fields: { body: ["Provide promote or demote"] } };
  }
  if (promote.some((id) => demote.includes(id))) {
    return { ok: false, fields: { body: ["A member id cannot be in both promote and demote"] } };
  }
  return { ok: true, value: { promote, demote } };
}

// ── Sending ─────────────────────────────────────────────────

/** A send's body may be this large; every other route keeps `MAX_BODY_BYTES`. */
export const MAX_SEND_BODY_BYTES = MESSAGING_LIMITS.maxSendBodyBytes;

/** Longest base64 text of a ciphertext at the size cap. */
const MAX_CIPHERTEXT_CHARS = Math.ceil(MESSAGING_LIMITS.maxCiphertextBytes / 3) * 4;

export interface ValidEnvelope {
  /** Device UUID. */
  deviceId: string;
  type: number;
  /** Canonical base64, exactly as supplied. */
  ciphertext: string;
  /** up-flow FL-2: the sender's client calls this a mention of the device's member. */
  mention: boolean;
}

export interface ValidSendMessage {
  /** Device UUID. */
  senderDeviceId: string;
  envelopes: ValidEnvelope[];
  ephemeral: boolean;
  /** up-flow FL-1: for the caller's own other devices only. */
  ownDevicesOnly: boolean;
  /** up-calls CL-4: the send starts a call. */
  call: boolean;
}

/**
 * A ciphertext is bytes the server will never read. It is checked for exactly
 * two things: that it is canonical base64 (one spelling per byte string, so
 * what is stored and handed on is what was sent) and that it is 1 byte to
 * 64 KiB long.
 */
export function validateSendMessage(body: unknown): Validated<ValidSendMessage> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const c = new Collector();

  const senderDeviceId = typeof body.senderDeviceId === "string" ? parseDevicePublicId(body.senderDeviceId) : null;
  if (!senderDeviceId) c.add("senderDeviceId", "Must be a device id");

  if (body.ephemeral !== undefined && typeof body.ephemeral !== "boolean") {
    c.add("ephemeral", "Must be a boolean");
  }
  if (body.ownDevicesOnly !== undefined && typeof body.ownDevicesOnly !== "boolean") {
    c.add("ownDevicesOnly", "Must be a boolean");
  } else if (body.ownDevicesOnly === true && body.ephemeral === true) {
    c.add("ownDevicesOnly", "Cannot be combined with ephemeral");
  }
  if (body.call !== undefined && typeof body.call !== "boolean") {
    c.add("call", "Must be a boolean");
  } else if (body.call === true && (body.ephemeral === true || body.ownDevicesOnly === true)) {
    c.add("call", "Cannot be combined with ephemeral or ownDevicesOnly");
  }

  const envelopes: ValidEnvelope[] = [];
  if (!Array.isArray(body.envelopes)) {
    c.add("envelopes", "Must be an array");
  } else if (body.envelopes.length > MESSAGING_LIMITS.maxEnvelopesPerSend) {
    c.add("envelopes", `At most ${MESSAGING_LIMITS.maxEnvelopesPerSend} envelopes per send`);
  } else {
    const seen = new Set<string>();
    for (let i = 0; i < body.envelopes.length; i++) {
      const envelope: unknown = body.envelopes[i];
      const field = `envelopes[${i}]`;
      if (!isPlainObject(envelope)) {
        c.add(field, "Must be an object with deviceId, type and ciphertext");
        continue;
      }
      const deviceId = typeof envelope.deviceId === "string" ? parseDevicePublicId(envelope.deviceId) : null;
      if (!deviceId) c.add(`${field}.deviceId`, "Must be a device id");
      else if (seen.has(deviceId)) c.add(`${field}.deviceId`, "Duplicate device id in this send");
      const okType = checkInteger(c, `${field}.type`, envelope.type, 0, MESSAGING_LIMITS.maxEnvelopeType);

      let okCiphertext = false;
      const ciphertext = envelope.ciphertext;
      if (typeof ciphertext !== "string") {
        c.add(`${field}.ciphertext`, "Must be a base64 string");
      } else if (ciphertext.length === 0 || ciphertext.length > MAX_CIPHERTEXT_CHARS) {
        c.add(`${field}.ciphertext`, `Must be 1 to ${MESSAGING_LIMITS.maxCiphertextBytes} bytes of standard padded base64`);
      } else {
        const info = inspectBase64(ciphertext);
        if (!info || info.length < 1 || info.length > MESSAGING_LIMITS.maxCiphertextBytes) {
          c.add(`${field}.ciphertext`, `Must be 1 to ${MESSAGING_LIMITS.maxCiphertextBytes} bytes of standard padded base64`);
        } else {
          okCiphertext = true;
        }
      }

      const okMention = envelope.mention === undefined || typeof envelope.mention === "boolean";
      if (!okMention) c.add(`${field}.mention`, "Must be a boolean");

      if (deviceId && !seen.has(deviceId) && okType && okCiphertext && okMention) {
        seen.add(deviceId);
        envelopes.push({ deviceId, type: envelope.type as number, ciphertext: ciphertext as string, mention: envelope.mention === true });
      }
    }
  }

  if (!c.empty || !senderDeviceId) return { ok: false, fields: c.fields };
  return { ok: true, value: { senderDeviceId, envelopes, ephemeral: body.ephemeral === true, ownDevicesOnly: body.ownDevicesOnly === true, call: body.call === true } };
}

export function validateAcks(body: unknown): Validated<{ ids: string[] }> {
  if (!isPlainObject(body)) return { ok: false, fields: { body: ["Request body must be a JSON object"] } };
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MESSAGING_LIMITS.maxAckIds) {
    return { ok: false, fields: { ids: [`Must be an array of 1 to ${MESSAGING_LIMITS.maxAckIds} envelope ids`] } };
  }
  if (!ids.every(isEnvelopePublicId)) {
    return { ok: false, fields: { ids: ["Every id must be an envelope id (env_ and 32 lowercase hex characters)"] } };
  }
  return { ok: true, value: { ids: [...new Set(ids)] } };
}

export type ParsedBody = { ok: true; body: unknown } | { ok: false; reason: "too_large" | "invalid_json" };

/**
 * Read a JSON body of at most `maxBytes` (`MAX_BODY_BYTES` unless the route
 * says otherwise). The stream is read chunk by chunk and abandoned the moment
 * it passes the cap, so a caller cannot make the Worker buffer a body it was
 * always going to refuse (this runs before the membership check, on purpose:
 * validation needs no round-trip).
 */
export async function readJsonBody(request: Request, maxBytes: number = MAX_BODY_BYTES): Promise<ParsedBody> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, reason: "too_large" };
  if (!request.body) return { ok: false, reason: "invalid_json" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return { ok: true, body: JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)) as unknown };
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
}
