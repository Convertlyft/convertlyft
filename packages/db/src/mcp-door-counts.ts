import { withinLogBudget, withoutMcpSchema } from './api-audit';
import type { PgDriver } from './driver';

/**
 * CVL-859 (0578, mcp_door_daily): what the MCP door did for callers that name no real credential, as BOUNDED DAILY
 * COUNTERS. Refused (no token on a tool, a malformed or unknown token, the wrong resource) and served (initialize, the
 * lists, the four public tools, which prod answers with no token): two kinds the admin never adds together.
 *
 * Never one row per request, and never a database write per request either: today an unauthenticated flood costs the
 * database nothing, and a write on every 401 would make it a hot row and a pool queue in front of real answers. So
 * each instance counts in memory and flushes, AWAITED inside the request that crosses the boundary (no timer, no
 * detached promise: Vercel freezes both), at most once per DOOR_FLUSH_EVERY_MS, skipped while one is in flight.
 * ponytail: counts on an instance that dies before its next flush are lost, so the figure reads "at least"; a shared
 * counter (Redis) is the upgrade if that tail ever matters.
 */
export const DOOR_FLUSH_EVERY_MS = 10_000;

const REFUSED = new Set(['no_credential', 'token_malformed', 'token_unknown', 'token_in_query', 'credential_kind_not_accepted', 'resource_mismatch']);
const PUBLIC_TOOLS = new Set(['cvl_public_seo_scan', 'cvl_public_seo_scan_result', 'cvl_public_agent_readiness', 'cvl_docs_search']);

export type DoorCall =
  | { kind: 'refused'; code: string }
  | { kind: 'served'; reason: 'anon_initialize' | 'anon_tools_list' }
  | { kind: 'served'; reason: 'anon_public_tool'; tool: string };

const pending = new Map<string, number>();
let lastFlush = Number.NEGATIVE_INFINITY;
let inFlight = false;

/** The counter's key: day|kind|reason|tool, every part from a fixed list (an unknown refusal code is 'other'). */
function keyOf(call: DoorCall, now: number): string | null {
  const day = new Date(now).toISOString().slice(0, 10);
  if (call.kind === 'refused') {
    const reason = call.code === 'unauthorized' ? 'no_credential' : REFUSED.has(call.code) ? call.code : 'other';
    return `${day}|refused|${reason}|`;
  }
  if (call.reason === 'anon_public_tool') return PUBLIC_TOOLS.has(call.tool) ? `${day}|served|anon_public_tool|${call.tool}` : null;
  return `${day}|served|${call.reason}|`;
}

/** Count one call, and flush this instance's counts when it is time. NEVER THROWS. */
export async function countDoorCall(db: () => Promise<PgDriver>, call: DoorCall, now = Date.now()): Promise<void> {
  const key = keyOf(call, now);
  if (key === null) return;
  pending.set(key, (pending.get(key) ?? 0) + 1);
  if (inFlight || now - lastFlush < DOOR_FLUSH_EVERY_MS) return;
  inFlight = true;
  lastFlush = now;
  // Bounded (Ask Lead R2): a slow pool never holds the answer past MCP_LOG_BUDGET_MS. A flush still running then keeps
  // `inFlight` until it settles, so a slow database under a flood never stacks a second one.
  await withinLogBudget(flush(db));
}

async function flush(db: () => Promise<PgDriver>): Promise<void> {
  const batch = [...pending];
  pending.clear();
  try {
    const rows = batch.map(([k, n]) => [...k.split('|'), n] as const);
    await (await db()).transaction(async (tx) => {
      await tx.exec(`select set_config('statement_timeout', '2000', true), set_config('lock_timeout', '1000', true)`);
      await tx.exec(
        `insert into mcp_door_daily (day, kind, reason, tool, calls)
         select d::date, k, r, t, n from unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::bigint[]) as u (d, k, r, t, n)
         on conflict (day, kind, reason, tool) do update set calls = mcp_door_daily.calls + excluded.calls`,
        [rows.map((r) => r[0]), rows.map((r) => r[1]), rows.map((r) => r[2]), rows.map((r) => r[3]), rows.map((r) => r[4])],
      );
    });
  } catch (error) {
    // No table yet (a database without 0578): nothing to keep the counts for; said once, then dropped.
    if (withoutMcpSchema(error, 'door counts')) return;
    // Kept for the next flush rather than dropped: at most a dozen keys a day, so memory stays bounded.
    for (const [k, n] of batch) pending.set(k, (pending.get(k) ?? 0) + n);
    console.error('[cvl-mcp] door counts not flushed:', error);
  } finally {
    inFlight = false;
  }
}

/** Test seam: forget this instance's counts and its last flush. */
export function resetDoorCountsForTesting(): void {
  pending.clear();
  lastFlush = Number.NEGATIVE_INFINITY;
  inFlight = false;
}
