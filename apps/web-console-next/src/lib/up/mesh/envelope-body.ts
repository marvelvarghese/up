/**
 * The body of a mesh `envelope` packet (up-mesh design §6): exactly the
 * fields an envelope has on the server, so the receiving messenger treats a
 * mesh delivery like a Mailbox one.
 *
 *   len u16 (BE) | header (UTF-8 JSON) | ciphertext (raw bytes)
 *
 * The packet carrying it is padded and encrypted per link; the ciphertext is
 * libsignal's, end to end.
 */

export interface MeshEnvelope {
  conversationId: string;
  senderUserId: string;
  senderDeviceId: string;
  senderDeviceNumber: number;
  /** libsignal's message type, as on the server. */
  type: number;
  ciphertext: Uint8Array;
  /** When the sender queued it (ISO). */
  sentAt: string;
  /**
   * base64url of the sender's Ed25519 signature over `meshEnvelopeSigningText`
   * (MS-10): what lets a phone with signal hand it to the server on the
   * sender's behalf. Absent from phones without a sign key.
   */
  signature?: string;
}

interface Header {
  v: 1;
  c: string;
  u: string;
  d: string;
  n: number;
  t: number;
  s: string;
  g?: string;
}

const MAX_HEADER = 1024;

export function encodeEnvelopeBody(e: MeshEnvelope): Uint8Array {
  const header: Header = {
    v: 1,
    c: e.conversationId,
    u: e.senderUserId,
    d: e.senderDeviceId,
    n: e.senderDeviceNumber,
    t: e.type,
    s: e.sentAt,
    ...(e.signature ? { g: e.signature } : {}),
  };
  const head = new TextEncoder().encode(JSON.stringify(header));
  if (head.length > MAX_HEADER) throw new Error("envelope header too large");
  const out = new Uint8Array(2 + head.length + e.ciphertext.length);
  out[0] = head.length >> 8;
  out[1] = head.length & 0xff;
  out.set(head, 2);
  out.set(e.ciphertext, 2 + head.length);
  return out;
}

const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

/** The envelope, or null if the body is not one (a peer's bug or a hostile packet). */
export function decodeEnvelopeBody(body: Uint8Array): MeshEnvelope | null {
  if (body.length < 3) return null;
  const length = (body[0]! << 8) | body[1]!;
  if (length === 0 || length > MAX_HEADER || 2 + length >= body.length) return null;
  let h: Partial<Header>;
  try {
    h = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body.subarray(2, 2 + length))) as Partial<Header>;
  } catch {
    return null;
  }
  if (
    h.v !== 1 ||
    typeof h.c !== "string" ||
    !h.c.startsWith("cnv_") ||
    typeof h.u !== "string" ||
    !ID_RE.test(h.u) ||
    typeof h.d !== "string" ||
    !h.d.startsWith("dev_") ||
    typeof h.n !== "number" ||
    !Number.isInteger(h.n) ||
    h.n < 1 ||
    h.n > 127 ||
    typeof h.t !== "number" ||
    !Number.isInteger(h.t) ||
    h.t < 0 ||
    h.t > 255 ||
    typeof h.s !== "string" ||
    Number.isNaN(Date.parse(h.s)) ||
    (h.g !== undefined && (typeof h.g !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(h.g)))
  ) {
    return null;
  }
  return {
    conversationId: h.c,
    senderUserId: h.u,
    senderDeviceId: h.d,
    senderDeviceNumber: h.n,
    type: h.t,
    sentAt: h.s,
    ciphertext: body.slice(2 + length),
    ...(h.g ? { signature: h.g } : {}),
  };
}
