import { parseIp } from './adreview-ip';
import { DATACENTER_FETCHED_AT, DATACENTER_NETWORKS, DATACENTER_SOURCE } from './datacenter-ranges.data';

/**
 * R3 (bug-hardening epic, 2026-10-17): datacenter visits are bots. Error issues
 * and recordings were filled by one-page visits from AWS and OVH addresses in an
 * ordinary-looking browser, which the user-agent list cannot see. People do not
 * shop from a cloud server, so an address on a big cloud or hosting network is
 * treated exactly like a bot user agent: accepted and stored nowhere.
 *
 * Ranges come from a committed snapshot (datacenter-ranges.data.ts, refreshed by
 * scripts/refresh-datacenter-ranges.mjs, source ipverse/as-ip-blocks, CC0), never
 * fetched at request time. Ingest is not behind Cloudflare, so there is no
 * network-number header to read; the address is the check.
 */

export { DATACENTER_FETCHED_AT, DATACENTER_NETWORKS, DATACENTER_SOURCE };

export interface RangeTable { starts: bigint[]; ends: bigint[] }

/** Sorted, merged [start, end] pairs for one family, so a lookup is a binary search. Also built by google-ip.ts
 *  (CVL-569) from its own snapshot; `what` names the snapshot in the error. */
export function rangeTable(cidrs: readonly string[], v6: boolean, what: string): RangeTable {
  const width = BigInt(v6 ? 128 : 32);
  const pairs: Array<[bigint, bigint]> = [];
  for (const cidr of cidrs) {
    const [addr, bits] = cidr.split('/') as [string, string];
    const parsed = parseIp(addr);
    if (!parsed || parsed[0] !== v6) throw new Error(`${what} snapshot holds an unreadable range: ${cidr}`);
    const size = BigInt(1) << (width - BigInt(Number(bits)));
    const start = parsed[1] - (parsed[1] % size);
    pairs.push([start, start + size - BigInt(1)]);
  }
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const starts: bigint[] = [];
  const ends: bigint[] = [];
  for (const [s, e] of pairs) {
    const last = ends.length - 1;
    if (last >= 0 && s <= ends[last]! + BigInt(1)) {
      if (e > ends[last]!) ends[last] = e;
    } else {
      starts.push(s);
      ends.push(e);
    }
  }
  return { starts, ends };
}

const cidrsOf = (v6: boolean) => DATACENTER_NETWORKS.flatMap((n) => (v6 ? n.v6 : n.v4).split(' ').filter(Boolean));
const V4 = rangeTable(cidrsOf(false), false, 'datacenter');
const V6 = rangeTable(cidrsOf(true), true, 'datacenter');

/** True when the parsed address sits in the table. */
export function inRangeTable(t: RangeTable, value: bigint): boolean {
  const { starts, ends } = t;
  let lo = 0;
  let hi = starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (value < starts[mid]!) hi = mid - 1;
    else if (value > ends[mid]!) lo = mid + 1;
    else return true;
  }
  return false;
}

/** True when the address sits on a listed cloud or hosting network. Anything
 *  unparseable (including clientIp's 'unknown') is false. */
export function isDatacenterAddress(ip: string): boolean {
  const parsed = parseIp(ip);
  if (!parsed) return false;
  const [v6, value] = parsed;
  return inRangeTable(v6 ? V6 : V4, value);
}
