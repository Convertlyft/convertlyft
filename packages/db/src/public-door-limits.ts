import type { PgDriver } from './driver';
import { quotaRemaining, spendQuota, type QuotaSpend, type QuotaState } from './quota';
import { DEMO_PER_IP, DEMO_TOTAL_DAY } from './quota-ceilings';

/**
 * THE NO-ACCOUNT DOOR'S LIMITS (Agent Surface S5, D6), on the durable counter
 * every other door already uses (`api_quota`, CVL-173).
 *
 *   per address   20 calls a minute, 200 a day   — DEMO_PER_IP, the existing ones
 * [removed when published: a note that named a real site or a private business detail]
 *   per address   25 new scans a day              — a scan the crawler reuses from
 *                                                   its 24-hour cache is not new
 *
 * The call limits apply to a caller with no token; a signed-in caller spends
 * its own credential's quota instead. The scan limit applies to both: it is
 * the free lane's, whoever asks.
 *
 * Every refusal NAMES the limit it hit, in words and as a field, with the
 * seconds until that bucket resets — never another bucket's.
 *
 * FAILS OPEN, like `lib/quota.ts`, and for its reason: an unreachable counter
 * must not take the door down. The crawler's own per-address limit and its
 * capacity gate still stand behind every scan.
 */

/** The audit identity the anonymous counters are kept under. Not a credential anyone holds. */
export const PUBLIC_CALLER = 'public:mcp';
const SCAN_COUNTER = 'public:scan';
export const PUBLIC_SCANS_PER_DAY = 25;

export interface PublicLimitHit {
  /** Machine-readable name of the limit. */
  limit: 'address_minute' | 'address_day' | 'everyone_day' | 'address_scans_day' | 'workspace_scans_day';
  /** The limit in words, e.g. "20 calls a minute from one address without an account". */
  named: string;
  max: number;
  retryAfter: number;
}

const fmt = (n: number) => n.toLocaleString('en-US');

function named(state: QuotaState): PublicLimitHit {
  if (state.scope === 'everyone') {
    return { limit: 'everyone_day', named: `${fmt(state.limit)} calls a day across everyone without an account`, max: state.limit, retryAfter: state.retryAfter };
  }
  const minute = state.bucket === 'minute';
  return {
    limit: minute ? 'address_minute' : 'address_day',
    named: `${fmt(state.limit)} calls a ${minute ? 'minute' : 'day'} from one address without an account`,
    max: state.limit,
    retryAfter: state.retryAfter,
  };
}

export function publicCallSpends(ip: string): QuotaSpend[] {
  return [
    { scope: `ip:${ip}`, bucket: 'minute', limit: DEMO_PER_IP.minute },
    { scope: `ip:${ip}`, bucket: 'day', limit: DEMO_PER_IP.day },
    { scope: 'everyone', bucket: 'day', limit: DEMO_TOTAL_DAY },
  ];
}

/** Spend one anonymous call. The limit hit, or null. */
export async function spendPublicCall(db: PgDriver, ip: string, at?: Date): Promise<PublicLimitHit | null> {
  try {
    const result = await spendQuota(db, PUBLIC_CALLER, publicCallSpends(ip), at);
    if (result.ok) return null;
    console.warn(`[cvl-public] 429 scope=${result.breach.scope === 'everyone' ? 'everyone' : 'address'} bucket=${result.breach.bucket} limit=${result.breach.limit}`);
    return named(result.breach);
  } catch (error) {
    console.error('[cvl-public] call counter unavailable, allowing the call:', error);
    return null;
  }
}

function secondsToUtcMidnight(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/**
 * `key` is `ip:<address>` on the production door, or `ws:<workspace>` where no
 * address is known (the in-process catalogue).
 */
function scanSpend(key: string): QuotaSpend[] {
  return [{ scope: key, bucket: 'day', limit: PUBLIC_SCANS_PER_DAY }];
}

/** Before a scan: is one left today? Spends nothing. */
export async function scanAllowance(db: PgDriver, key: string, at?: Date): Promise<PublicLimitHit | null> {
  try {
    const [row] = await quotaRemaining(db, SCAN_COUNTER, scanSpend(key), at);
    if (!row || row.remaining > 0) return null;
    // #93: a signed-in caller's scans are counted per workspace, and the limit says so.
    const perWorkspace = key.startsWith('ws:');
    return {
      limit: perWorkspace ? 'workspace_scans_day' : 'address_scans_day',
      named: `${PUBLIC_SCANS_PER_DAY} new scans a day ${perWorkspace ? 'for one workspace' : 'from one address'}`,
      max: PUBLIC_SCANS_PER_DAY,
      retryAfter: secondsToUtcMidnight(at ?? new Date()),
    };
  } catch (error) {
    console.error('[cvl-public] scan counter unavailable, allowing the scan:', error);
    return null;
  }
}

/** Backlog #112: new scans left today for `key`, for cvl_whoami. Null when the counter cannot be read. */
export async function scansRemaining(db: PgDriver, key: string, at?: Date): Promise<{ limit: number; remaining: number } | null> {
  try {
    const [row] = await quotaRemaining(db, SCAN_COUNTER, scanSpend(key), at);
    return { limit: PUBLIC_SCANS_PER_DAY, remaining: row ? row.remaining : PUBLIC_SCANS_PER_DAY };
  } catch {
    return null;
  }
}

/** After the crawler started a NEW scan (not one from its cache): count it. */
export async function spendScan(db: PgDriver, key: string, at?: Date): Promise<void> {
  try {
    await spendQuota(db, SCAN_COUNTER, scanSpend(key), at);
  } catch (error) {
    console.error('[cvl-public] scan counter unavailable, scan not counted:', error);
  }
}

/** D7 / S35: every scan this door asked for, as source=mcp. Never fails the call. */
export async function logPublicScan(
  db: PgDriver,
  row: { scanId: string; tool: string; target: string | null; cached: boolean },
): Promise<void> {
  try {
    await db.exec(
      `insert into public_scan_log (scan_id, source, tool, target, cached) values ($1, 'mcp', $2, $3, $4)`,
      [row.scanId, row.tool, row.target, row.cached],
    );
  } catch (error) {
    console.error('[cvl-public] scan log write failed:', error);
  }
}
