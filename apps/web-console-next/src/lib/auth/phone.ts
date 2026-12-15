/**
 * The phone sign-in step's rules (up-phone PH-3), kept apart from React so
 * they can be tested on their own: the countries and their calling codes,
 * the guess at the person's country, and turning what they typed into E.164.
 *
 * Country names come from the browser (`Intl.DisplayNames`), so only the
 * ISO code and the calling code live here. The server checks the E.164 shape
 * again; it is the real judge.
 */

/** ISO 3166-1 alpha-2 → calling code (without "+"). Countries that share a code each have their own row. */
const CODES =
  "AF93 AL355 DZ213 AS1 AD376 AO244 AI1 AG1 AR54 AM374 AW297 AU61 AT43 AZ994 BS1 BH973 BD880 BB1 BY375 BE32 BZ501 BJ229 BM1 BT975 BO591 BA387 BW267 BR55 VG1 BN673 BG359 BF226 BI257 KH855 CM237 CA1 CV238 KY1 CF236 TD235 CL56 CN86 CO57 KM269 CG242 CD243 CK682 CR506 CI225 HR385 CU53 CW599 CY357 CZ420 DK45 DJ253 DM1 DO1 EC593 EG20 SV503 GQ240 ER291 EE372 SZ268 ET251 FK500 FO298 FJ679 FI358 FR33 GF594 PF689 GA241 GM220 GE995 DE49 GH233 GI350 GR30 GL299 GD1 GP590 GU1 GT502 GG44 GN224 GW245 GY592 HT509 HN504 HK852 HU36 IS354 IN91 ID62 IR98 IQ964 IE353 IM44 IL972 IT39 JM1 JP81 JE44 JO962 KZ7 KE254 KI686 XK383 KW965 KG996 LA856 LV371 LB961 LS266 LR231 LY218 LI423 LT370 LU352 MO853 MG261 MW265 MY60 MV960 ML223 MT356 MH692 MQ596 MR222 MU230 YT262 MX52 FM691 MD373 MC377 MN976 ME382 MS1 MA212 MZ258 MM95 NA264 NR674 NP977 NL31 NC687 NZ64 NI505 NE227 NG234 NU683 KP850 MK389 MP1 NO47 OM968 PK92 PW680 PS970 PA507 PG675 PY595 PE51 PH63 PL48 PT351 PR1 QA974 RE262 RO40 RU7 RW250 BL590 SH290 KN1 LC1 MF590 PM508 VC1 WS685 SM378 ST239 SA966 SN221 RS381 SC248 SL232 SG65 SX1 SK421 SI386 SB677 SO252 ZA27 KR82 SS211 ES34 LK94 SD249 SR597 SE46 CH41 SY963 TW886 TJ992 TZ255 TH66 TL670 TG228 TK690 TO676 TT1 TN216 TR90 TM993 TC1 TV688 UG256 UA380 AE971 GB44 US1 UY598 VI1 UZ998 VU678 VA39 VE58 VN84 WF681 YE967 ZM260 ZW263";

export interface Country {
  iso: string;
  dial: string;
  name: string;
  flag: string;
}

const DIALS: Record<string, string> = Object.fromEntries(
  CODES.split(" ").map((entry) => [entry.slice(0, 2), entry.slice(2)]),
);

/** 🇬🇧 from "GB": two regional-indicator letters. */
export function flagOf(iso: string): string {
  return String.fromCodePoint(...[...iso.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function displayNames(locale: string | undefined): (iso: string) => string {
  try {
    const names = new Intl.DisplayNames(locale ? [locale, "en"] : ["en"], { type: "region" });
    return (iso) => names.of(iso) ?? iso;
  } catch {
    return (iso) => iso;
  }
}

/** Every country, sorted by its name in the person's language. */
export function countries(locale?: string): Country[] {
  const name = displayNames(locale);
  const list = Object.entries(DIALS).map(([iso, dial]) => ({ iso, dial, name: name(iso), flag: flagOf(iso) }));
  return list.sort((a, b) => a.name.localeCompare(b.name, locale));
}

export function dialOf(iso: string): string | null {
  return DIALS[iso.toUpperCase()] ?? null;
}

/** The country to start on: the region in the browser's language ("en-GB" → GB), else the US. */
export function guessCountry(languages: readonly string[] | undefined): string {
  for (const tag of languages ?? []) {
    const region = /[-_]([A-Za-z]{2})\b/.exec(tag)?.[1]?.toUpperCase();
    if (region && DIALS[region]) return region;
  }
  return "US";
}

/** Country names and calling codes that match a search ("44", "+44", "united", "gb"). */
export function searchCountries(list: Country[], query: string): Country[] {
  const q = query.trim().toLowerCase().replace(/^\+/, "");
  if (!q) return list;
  return list.filter((c) => c.name.toLowerCase().includes(q) || c.iso.toLowerCase() === q || c.dial.startsWith(q));
}

export interface ParsedPhone {
  /** "+447700900123" */
  e164: string;
  /** "+44 7700 900123", for "We texted …" */
  display: string;
}

/**
 * What the person typed, in the chosen country, as E.164; or the reason it
 * can't be. A number typed with its own "+" wins over the country picker.
 * A national number's leading trunk "0" is dropped (07700 900123 in GB),
 * except in Italy, where it is part of the number.
 */
export function parsePhone(iso: string, typed: string): ParsedPhone | { problem: string } {
  const raw = typed.trim();
  if (!raw) return { problem: "Enter your mobile number." };
  let digits = raw.replace(/[^\d+]/g, "");
  let dial = dialOf(iso);
  if (digits.startsWith("+") || digits.startsWith("00")) {
    digits = digits.replace(/^(\+|00)/, "");
    if (!/^[1-9]\d{7,14}$/.test(digits)) return { problem: "That doesn't look like a mobile number. Check it and try again." };
    return { e164: `+${digits}`, display: `+${digits}` };
  }
  if (!dial) return { problem: "Choose your country." };
  digits = digits.replace(/\D/g, "");
  if (iso.toUpperCase() !== "IT") digits = digits.replace(/^0+/, "");
  const e164 = `+${dial}${digits}`;
  if (digits.length < 4 || !/^\+[1-9]\d{7,14}$/.test(e164)) {
    return { problem: "That doesn't look like a mobile number. Check it and try again." };
  }
  return { e164, display: `+${dial} ${groupDigits(digits)}` };
}

/** "7700900123" → "7700 900123": a light grouping for reading back, not a national format. */
export function groupDigits(digits: string): string {
  if (digits.length <= 6) return digits;
  return `${digits.slice(0, digits.length - 6)} ${digits.slice(-6)}`;
}

/** The message for a phone route's error code. */
export function phoneErrorMessage(code: string, retryAfterSeconds?: number): string {
  switch (code) {
    case "invalid_phone":
      return "That doesn't look like a mobile number. Check it and try again.";
    case "rate_limited":
      return retryAfterSeconds && retryAfterSeconds < 120
        ? `Too many codes asked for. Try again in ${retryAfterSeconds} seconds.`
        : "Too many codes asked for this number. Try again later.";
    case "sms_unavailable":
      return "Texting codes isn't set up on this server yet.";
    case "sms_failed":
      return "We couldn't text that number. Check it and try again.";
    case "invalid_code":
      return "That code isn't right. Check the text we sent and try again.";
    case "code_expired":
      return "That code has expired. Tap Resend code for a new one.";
    case "too_many_attempts":
      return "Too many wrong codes. Tap Resend code for a new one.";
    case "phone_in_use":
      return "That number is already on another account.";
    default:
      return "Something went wrong. Try again.";
  }
}
