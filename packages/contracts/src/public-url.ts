/**
 * "Is this an address on the public internet?" — the one rule for every
 * place where Up's servers are asked to contact an address a person typed:
 * a bot's webhook, a connector's server (up-bots), and the page behind a
 * link preview (up-media MD-5).
 *
 * The rule works on what the URL parser made of the address. The parser has
 * already folded every spelling of an IPv4 literal (decimal `2130706433`,
 * hex `0x7f.1`, octal `0177.0.0.1`, short `127.1`) into dotted form, and put
 * an IPv6 literal in brackets, so "a host that is digits and dots, or has a
 * colon" covers all of them. A NAME is refused when it can only mean a
 * machine on the asker's own network.
 *
 * It cannot know what a public-looking name resolves to; `isPublicAddress`
 * is for the caller that looks the name up before connecting.
 */

/** Names that never leave the local network. */
const LOCAL_SUFFIXES = [".localhost", ".local", ".localdomain", ".internal", ".intranet", ".lan", ".home", ".corp", ".home.arpa", ".test", ".invalid", ".onion"];

/** True when `hostname` (as `new URL(…).hostname` gives it) is a public DNS name, not an address literal or a local name. */
export function isPublicHostname(hostname: string): boolean {
  // "localhost." is localhost.
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "" || host.length > 253) return false;
  if (/^[\d.]+$/.test(host) || host.includes(":") || host.startsWith("[")) return false;
  if (host === "localhost" || !host.includes(".")) return false;
  if (LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  // Letters, digits, hyphens and dots only (an internationalised name arrives as punycode).
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host);
}

function ipv4Octets(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return octets.every((octet) => octet >= 0 && octet <= 255) ? octets : null;
}

function isPublicIpv4(o: number[]): boolean {
  const [a, b, c] = o as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return false; // "this network", private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local, and the cloud metadata address
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 168) return false; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // protocol assignments, documentation
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // documentation
  if (a === 203 && b === 0 && c === 113) return false; // documentation
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

/** The eight groups of an IPv6 address, or null. Understands `::` and a dotted IPv4 tail. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase().replace(/^\[|\]$/g, "").replace(/%.*$/, "");
  const tail = /(^|:)(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail) {
    const v4 = ipv4Octets(tail[2]!);
    if (!v4) return null;
    text = `${text.slice(0, text.length - tail[2]!.length)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":").map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN)));
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  if ([...head, ...rest].some(Number.isNaN)) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const gap = 8 - head.length - rest.length;
  return gap >= 1 ? [...head, ...Array.from({ length: gap }, () => 0), ...rest] : null;
}

/**
 * True when `address` (an IPv4 or IPv6 literal, as a DNS answer gives it) is
 * one a stranger on the internet could be asked to reach: not private,
 * loopback, link-local (which includes the cloud metadata address
 * 169.254.169.254), carrier-grade NAT, unique-local, multicast, reserved or
 * documentation space, and not one of those wrapped in an IPv6 form.
 * Anything that is not an address at all is not public.
 */
export function isPublicAddress(address: string): boolean {
  const v4 = ipv4Octets(address);
  if (v4) return isPublicIpv4(v4);
  const g = ipv6Groups(address);
  if (!g) return false;
  const embedded = (hi: number, lo: number) => isPublicIpv4([hi >> 8, hi & 0xff, lo >> 8, lo & 0xff]);
  if (g.slice(0, 5).every((group) => group === 0)) {
    // ::, ::1, and IPv4-compatible or IPv4-mapped addresses.
    if (g[5] === 0xffff) return embedded(g[6]!, g[7]!);
    if (g[5] === 0) return g[6] === 0 && g[7]! <= 1 ? false : embedded(g[6]!, g[7]!);
  }
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((group) => group === 0)) return embedded(g[6]!, g[7]!); // NAT64
  if (g[0] === 0x2002) return embedded(g[1]!, g[2]!); // 6to4
  if ((g[0]! & 0xfe00) === 0xfc00) return false; // unique local (fc00::/7), where cloud metadata lives on IPv6
  if ((g[0]! & 0xffc0) === 0xfe80) return false; // link-local
  if ((g[0]! & 0xff00) === 0xff00) return false; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2001 && g[1] === 0) return false; // Teredo
  // Global unicast is 2000::/3; everything else is unassigned or special.
  return (g[0]! & 0xe000) === 0x2000;
}
