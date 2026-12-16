/**
 * The pure half of the SSRF guard (ssrf-guard.ts): whether an address LITERAL or a local name is somewhere we are not
 * willing to send a server-side fetch, in every spelling inet_aton accepts. No imports, so code a browser bundle also
 * reaches (packages/db/src/error-owner.ts's file-check rule, CVL-620) can ask it without pulling the server's signal
 * spine or node:dns. ssrf-guard.ts re-exports every function here; resolving a NAME stays there (navigationVerdict).
 */

/** Hostnames that name something local by name rather than by number. */
const BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa'];

/** Parse one inet_aton part: 0x-hex, 0-octal, or decimal. */
function parsePart(part: string): number | null {
  if (part.length === 0) return null;
  let value: number;
  if (/^0[xX][0-9a-fA-F]+$/.test(part)) value = parseInt(part.slice(2), 16);
  else if (/^0[0-7]+$/.test(part)) value = parseInt(part.slice(1), 8);
  else if (/^(0|[1-9][0-9]*)$/.test(part)) value = parseInt(part, 10);
  else return null;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * IPv4 as the C resolver reads it: 1-4 parts, each decimal / octal / hex, the
 * last part absorbing whatever bytes the earlier ones left. Returns the four
 * octets, or null when the string is not an address at all (a name).
 */
export function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const values: number[] = [];
  for (const part of parts) {
    const value = parsePart(part);
    if (value === null) return null;
    values.push(value);
  }
  const last = values.pop()!;
  // Each leading part is one octet; the tail fills the rest.
  if (values.some((v) => v > 255)) return null;
  const tailBytes = 4 - values.length;
  if (last >= 2 ** (8 * tailBytes)) return null;
  const octets = [...values];
  for (let i = tailBytes - 1; i >= 0; i -= 1) octets.push((last >>> (8 * i)) & 0xff);
  return octets as [number, number, number, number];
}

/** Expand an IPv6 literal (with or without `::`, with or without a trailing
 *  dotted-quad) into its sixteen bytes. Null when it is not IPv6. */
export function parseIpv6(host: string): number[] | null {
  if (!host.includes(':')) return null;
  let text = host;
  // A trailing dotted quad (::ffff:127.0.0.1) is the same 32 bits as two hex
  // groups — rewrite it into them so there is one shape to expand, not two.
  const lastColon = text.lastIndexOf(':');
  const maybeV4 = text.slice(lastColon + 1);
  if (maybeV4.includes('.')) {
    // Decimal only, as the URL spec reads it: inet_aton would take 010 as octal
    // 8 and judge ::ffff:010.0.0.1 as 8.0.0.1 rather than 10.0.0.1.
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(maybeV4)) return null;
    const v4 = maybeV4.split('.').map(Number) as [number, number, number, number];
    if (v4.some((octet) => octet > 255)) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    text = `${text.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const toGroups = (chunk: string): number[] | null => {
    if (chunk.length === 0) return [];
    const out: number[] = [];
    for (const group of chunk.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
      out.push(parseInt(group, 16));
    }
    return out;
  };
  const head = toGroups(halves[0]!);
  const rest = halves.length === 2 ? toGroups(halves[1]!) : [];
  if (head === null || rest === null) return null;
  if (head.length + rest.length > 8) return null;
  const groups =
    halves.length === 2
      ? [...head, ...(Array(8 - head.length - rest.length).fill(0) as number[]), ...rest]
      : head;
  if (groups.length !== 8) return null;
  const bytes: number[] = [];
  for (const group of groups) bytes.push((group >>> 8) & 0xff, group & 0xff);
  return bytes;
}

/** Is this IPv4 address somewhere a server-side fetch must never go? */
export function isBlockedIpv4(octets: readonly number[]): boolean {
  const [a, b] = octets as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8 "this network"
  if (a === 10) return true; // RFC1918
  if (a === 127) return true; // loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 169 && b === 254) return true; // link-local (cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && octets[2] === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved 240/4 + broadcast
  return false;
}

/** Is this IPv6 address somewhere a server-side fetch must never go? */
export function isBlockedIpv6(bytes: readonly number[]): boolean {
  // IPv4-mapped (::ffff:0:0/96) and NAT64 (64:ff9b::/96) both carry a v4
  // address in the low 32 bits — judge the address they actually name.
  const zeroPrefix = bytes.slice(0, 10).every((b) => b === 0);
  if (zeroPrefix && bytes[10] === 0xff && bytes[11] === 0xff) {
    return isBlockedIpv4(bytes.slice(12));
  }
  if (
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((b) => b === 0)
  ) {
    return isBlockedIpv4(bytes.slice(12));
  }
  // ::/96 in one line: the unspecified address, ::1, and the deprecated
  // IPv4-compatible form. None of it is a public destination.
  if (zeroPrefix && bytes[10] === 0 && bytes[11] === 0) return true;
  // 6to4 (2002::/16) carries a v4 address in bits 16-47: judge that address.
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isBlockedIpv4(bytes.slice(2, 6));
  // Teredo (2001::/32) tunnels to a client named by an obfuscated v4 address;
  // nothing a crawl needs lives behind one, so it is refused outright.
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0 && bytes[3] === 0) return true;
  // Local-use NAT64 (64:ff9b:1::/48): a translator on someone's own network.
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes[4] === 0x00 && bytes[5] === 0x01) return true;
  // Discard-only (100::/64).
  if (bytes[0] === 0x01 && bytes.slice(1, 8).every((b) => b === 0)) return true;
  if ((bytes[0]! & 0xfe) === 0xfc) return true; // fc00::/7 unique-local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0xc0) return true; // fec0::/10 site-local (deprecated)
  if (bytes[0] === 0xff) return true; // ff00::/8 multicast
  return false;
}

/**
 * The literal check. True for anything that names a loopback, private,
 * link-local, CGNAT or unique-local address in ANY spelling, and for the
 * hostnames that mean "somewhere on this machine or this LAN".
 *
 * A plain name is NOT blocked here — a name has to be resolved first, which is
 * `navigationVerdict`'s job.
 */
export function isBlockedHostname(raw: string): boolean {
  // A trailing dot is the same name, fully qualified: `localhost.` is localhost.
  const host = raw.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.+$/, '');
  if (host.length === 0) return true;
  if (host === 'localhost') return true;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const v4 = parseIpv4(host);
  if (v4) return isBlockedIpv4(v4);
  const v6 = parseIpv6(host);
  if (v6) return isBlockedIpv6(v6);
  return false;
}
