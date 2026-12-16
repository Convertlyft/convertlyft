import { GOOGLE_AD_REVIEW_RANGES } from './adreview-ranges.data';

/**
 * Backlog 72 / Q5 option A (owner, 2026-10-11): ad-review visits are bots.
 * Ad platforms review a landing page by loading it with the ad's click id and
 * UTMs, often in an ordinary-looking browser, so the user agent alone misses
 * some of them and the visit lands in `paid`. The address is the second check.
 *
 * Ranges come from a committed snapshot (adreview-ranges.data.ts, refreshed by
 * scripts/refresh-adreview-ranges.mjs), never fetched at request time. Only
 * Google publishes a machine-readable list; Meta publishes none, so Meta is
 * caught by user agent only (ua-denylist.ts).
 */

export { GOOGLE_AD_REVIEW_RANGES };

interface Range { v6: boolean; base: bigint; shift: bigint }

function parseV4(s: string): bigint | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = BigInt(0);
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p) || Number(p) > 255) return null;
    n = (n << BigInt(8)) | BigInt(Number(p));
  }
  return n;
}

function parseV6(s: string): bigint | null {
  let text = s.toLowerCase();
  // An embedded IPv4 tail (::ffff:1.2.3.4) becomes two hex groups.
  const dot = text.lastIndexOf(':');
  if (text.includes('.')) {
    const v4 = parseV4(text.slice(dot + 1));
    if (v4 === null) return null;
    const hi = Number(v4 >> BigInt(16)).toString(16);
    const lo = Number(v4 & BigInt(0xffff)).toString(16);
    text = `${text.slice(0, dot + 1)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  let n = BigInt(0);
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    n = (n << BigInt(16)) | BigInt(parseInt(g, 16));
  }
  return n;
}

/** An address -> [isV6, value]; an IPv4-mapped IPv6 address reads as IPv4.
 *  Also read by datacenter-ip.ts, so both address checks parse one way. */
export function parseIp(ip: string): [boolean, bigint] | null {
  const s = ip.trim();
  if (!s.includes(':')) {
    const v4 = parseV4(s);
    return v4 === null ? null : [false, v4];
  }
  const v6 = parseV6(s);
  if (v6 === null) return null;
  if (v6 >> BigInt(32) === BigInt(0xffff)) return [false, v6 & BigInt(0xffffffff)];
  return [true, v6];
}

function toRange(cidr: string, v6: boolean): Range {
  const [addr, bits] = cidr.split('/') as [string, string];
  const shift = BigInt((v6 ? 128 : 32) - Number(bits));
  const value = v6 ? parseV6(addr) : parseV4(addr);
  if (value === null) throw new Error(`adreview snapshot holds an unreadable range: ${cidr}`);
  return { v6, base: value >> shift, shift };
}

const RANGES: readonly Range[] = [
  ...GOOGLE_AD_REVIEW_RANGES.v4.map((c) => toRange(c, false)),
  ...GOOGLE_AD_REVIEW_RANGES.v6.map((c) => toRange(c, true)),
];

/** True when the address sits in a published ad-review crawler range. Anything
 *  unparseable (including clientIp's 'unknown') is false. */
export function isAdReviewAddress(ip: string): boolean {
  const parsed = parseIp(ip);
  if (!parsed) return false;
  const [v6, value] = parsed;
  return RANGES.some((r) => r.v6 === v6 && value >> r.shift === r.base);
}
