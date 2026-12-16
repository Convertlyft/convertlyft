import type { PgDriver } from './driver';

/**
 * CVL-846 S25 (owner rows 10a/10c; 0589): every cvl_check_claim result leaves one row of counts and codes in
 * agent_claim_checks, never the sentence. This file is the MCP door's half; the
 * 90-day read and the prune are in agent-claim-checks-read.ts, which the door never imports.
 * The door (staging/api/mcp.mjs on Vercel) writes as the database owner; no dashboard role holds anything here.
 */
export interface AgentClaimCheckRow {
  held: boolean;
  rule_code: string | null;
  mode: 'receipts' | 'site';
  sentences: number;
  held_sentences: number;
  evidence: number;
}

/** The parts of a check's verdict the row is made of (ClaimVerdict / ParagraphVerdict / CopyVerdict). */
export interface CheckVerdictCounts {
  ok: boolean;
  rule_code?: string;
  sentences?: ReadonlyArray<{ ok: boolean }>;
}

export function agentClaimCheckRow(verdict: CheckVerdictCounts, opts: { mode: 'receipts' | 'site'; evidence: number }): AgentClaimCheckRow {
  const each = verdict.sentences?.length ? verdict.sentences : [{ ok: verdict.ok }];
  return {
    held: verdict.ok,
    rule_code: verdict.ok ? null : (verdict.rule_code || 'unknown').slice(0, 64),
    mode: opts.mode,
    sentences: each.length,
    held_sentences: each.filter((s) => s.ok).length,
    evidence: opts.evidence,
  };
}

export async function recordAgentClaimCheck(db: Pick<PgDriver, 'exec'>, workspaceId: string, row: AgentClaimCheckRow): Promise<void> {
  await db.exec(
    `insert into agent_claim_checks (workspace_id, held, rule_code, mode, sentences, held_sentences, evidence)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [workspaceId, row.held, row.rule_code, row.mode, row.sentences, row.held_sentences, row.evidence]);
}
