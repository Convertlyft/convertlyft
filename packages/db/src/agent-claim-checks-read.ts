import type { PgDriver } from './driver';

/**
 * CVL-846 S25 (owner rows 10a/10c; 0589): the read and the prune of agent_claim_checks. Kept apart from
 * agent-claim-checks.ts, which the MCP door bundles. cvl_dashboard holds nothing on agent_claim_checks or
 * api_audit_daily: its SELECT grant comes with the slice that consumes this read.
 */

/** How many days of checks are kept (the database function agent_claim_checks_prune holds the same 90). */
export const AGENT_CLAIM_CHECKS_KEEP_DAYS = 90;

/** The audit's name for an AI app's check over MCP (transport.ts: `tools/call ${tool}`, rolled into api_audit_daily). */
export const CHECK_CLAIM_CALL = 'tools/call cvl_check_claim';

export interface AgentClaimCheckCounts {
  days: number;
  checks: number;
  held: number;
  /** The AI apps' cvl_check_claim calls over MCP per UTC day, from the daily rollup (api_audit_daily, 0258), oldest first. */
  mcp_calls_by_day: Array<{ day: string; calls: number }>;
}

/** How many checks held, over the 90 days up to `now`, and the calls per day over the same days. */
export async function agentClaimCheckCounts(db: Pick<PgDriver, 'query'>, workspaceId: string, now: Date = new Date()): Promise<AgentClaimCheckCounts> {
  const since = new Date(now.getTime() - AGENT_CLAIM_CHECKS_KEEP_DAYS * 86_400_000);
  const [c] = await db.query<{ checks: number; held: number }>(
    `select count(*)::int as checks, (count(*) filter (where held))::int as held
       from agent_claim_checks where workspace_id = $1 and at > $2 and at <= $3`,
    [workspaceId, since.toISOString(), now.toISOString()]);
  const days = await db.query<{ day: string; calls: number }>(
    `select to_char(day, 'YYYY-MM-DD') as day, sum(calls)::int as calls
       from api_audit_daily
      where workspace_id = $1 and operation = $4 and day >= $2::date and day <= $3::date
      group by day order by day`,
    [workspaceId, since.toISOString().slice(0, 10), now.toISOString().slice(0, 10), CHECK_CLAIM_CALL]);
  return { days: AGENT_CLAIM_CHECKS_KEEP_DAYS, checks: c?.checks ?? 0, held: c?.held ?? 0, mcp_calls_by_day: days.map((d) => ({ day: d.day, calls: Number(d.calls) })) };
}

/**
 * Checks past AGENT_CLAIM_CHECKS_KEEP_DAYS, pruned by agent_claim_checks_prune: only 02:00-03:59 UTC (the owner's
 * window for production writes), at most five batches of 1,000 a run. Returns how many rows went.
 */
export async function pruneAgentClaimChecks(db: Pick<PgDriver, 'query'>, now: Date = new Date()): Promise<number> {
  const hour = now.getUTCHours();
  if (hour < 2 || hour >= 4) return 0;
  const before = new Date(now.getTime() - AGENT_CLAIM_CHECKS_KEEP_DAYS * 86_400_000).toISOString();
  let total = 0;
  for (let i = 0; i < 5; i++) {
    const n = Number((await db.query<{ n: number }>('select public.agent_claim_checks_prune($1::timestamptz, 1000) as n', [before]))[0]?.n ?? 0);
    total += n;
    if (n < 1000) break;
  }
  return total;
}

/** The rollup job's call: never throws into the run; a failure is the run's detail, never its outcome. */
export async function pruneAgentClaimChecksSafely(db: Pick<PgDriver, 'query'>, now: Date = new Date()): Promise<{ counts: Record<string, number>; detail: string | null }> {
  try {
    const n = await pruneAgentClaimChecks(db, now);
    console.log(`agent_claim_checks prune: deleted ${n}`);
    return { counts: { agent_claim_checks_pruned: n }, detail: null };
  } catch (error) {
    const detail = `agent_claim_checks prune: ${error instanceof Error ? error.message : String(error)}`;
    console.log(detail);
    return { counts: {}, detail };
  }
}
