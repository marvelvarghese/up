// Phone number shape checks for the server (up-phone PH-2).
//
// The client parses what a person types with libphonenumber-js and sends
// E.164. The server does not trust that, but it does not need the full
// metadata either: it checks the E.164 shape, refuses the ranges no real
// phone has, and recognises the test numbers.

const E164_RE = /^\+[1-9]\d{7,14}$/;

/** `+1 555 0100` to `+1 555 0199`: reserved for fiction by the NANP. Never texted. */
const TEST_NUMBER_RE = /^\+1\d{3}55501\d{2}$/;

export function normalizePhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const compact = input.replace(/[\s().-]/g, "");
  return E164_RE.test(compact) ? compact : null;
}

export function isTestNumber(phone: string): boolean {
  return TEST_NUMBER_RE.test(phone);
}

/** `+447700900123` → `+44 •••• ••0123`: enough to recognise, not to read off a screen. */
export function maskPhone(phone: string): string {
  const last = phone.slice(-4);
  // +1 and +7 are the one-digit country codes; show two digits for the rest
  // (a hint, not a parse: a three-digit code shows its first two).
  const prefix = phone.slice(0, phone[1] === "1" || phone[1] === "7" ? 2 : 3);
  return `${prefix} •••• ••${last}`;
}
