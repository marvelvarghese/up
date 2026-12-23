// What a member attaches to a report is the only message content this server
// ever holds (up-safety SF-2). It is sealed at rest: AES-256-GCM under
// REPORTS_KEY, a key this Worker holds for nothing else, bound to the report
// it belongs to. It is opened only to answer the workspace's owners.
//
// Sealed text is `rs1.<iv, base64>.<ciphertext, base64>`. The empty string is
// "nothing here" (no note, or text deleted when the report was dismissed) and
// is stored as the empty string.

const PREFIX = "rs1";

function b64(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (const byte of view) out += String.fromCharCode(byte);
  return btoa(out);
}

function unb64(text: string): Uint8Array<ArrayBuffer> {
  const raw = atob(text);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

async function aesKey(secret: string): Promise<CryptoKey> {
  const raw = unb64(secret);
  if (raw.length !== 32) throw new Error("REPORTS_KEY must be 32 bytes");
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const aad = (reportId: string, field: string) => new TextEncoder().encode(`up-report:${reportId}:${field}`);

/** Whether the secret is usable; a report is refused without it rather than stored readable. */
export async function reportsKeyUsable(secret: string | undefined): Promise<boolean> {
  if (!secret) return false;
  try {
    await aesKey(secret);
    return true;
  } catch {
    return false;
  }
}

export async function sealReportText(secret: string, reportId: string, field: "note" | "evidence", text: string): Promise<string> {
  if (text === "") return "";
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad(reportId, field) }, await aesKey(secret), new TextEncoder().encode(text));
  return `${PREFIX}.${b64(iv)}.${b64(sealed)}`;
}

/** The text, or null if it cannot be opened (another key, another report's row, damage). */
export async function openReportText(secret: string | undefined, reportId: string, field: "note" | "evidence", stored: string): Promise<string | null> {
  if (stored === "") return "";
  const parts = stored.split(".");
  if (!secret || parts.length !== 3 || parts[0] !== PREFIX) return null;
  try {
    const opened = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: unb64(parts[1]!), additionalData: aad(reportId, field) },
      await aesKey(secret),
      unb64(parts[2]!),
    );
    return new TextDecoder().decode(opened);
  } catch {
    return null;
  }
}
