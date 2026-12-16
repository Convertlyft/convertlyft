/**
 * THE SEO SECTION OF MONDAY'S DIGEST (S20).
 *
 * Two facts and neither is composed here:
 *
 *   WHAT THE CYCLE WROTE — the proposals the agent drafted this week, counted
 *   off `proposals`. Only `drafted_by = 'agent'`: a draft the owner pressed
 *   Write the fix for is something HE did, and reporting it back to him as the
 *   week's news is the digest taking credit for his afternoon.
 *
 *   WHAT MOVED — the rank batch's own summary sentence, carried unedited.
 *
 * THE SENTENCE'S ONE OUTCOME (PRD M2). `rankBatchRunner` composes an
 * owner-facing paragraph out of database reads — the three buckets, the day's
 * spend, the withheld competitor clauses — and writes it to
 * `operator_runs.summary`, where until now NOTHING READ IT. M2 says that
 * sentence gets one outcome: it feeds the digest, or it stops. This is the
 * feeding. Nothing re-derives "what moved" beside it, because a second
 * derivation is a second set of thresholds and the two would disagree in the
 * same email.
 *
 * A WEEK WITH NOTHING IN IT RETURNS NULL, and the email renders no section.
 * "0 new proposals" reads like a finding about the site; it is a fact about the
 * cycle, and the honest way to say "nothing happened" is to say nothing.
 */

import type { ProposalDriver } from './proposals';
import { SEO_RANK_BATCH_RUN_TYPE } from './seo-rank';

export interface SeoDigestSection {
  /** Proposals the weekly cycle drafted in the window. Counted, never estimated. */
  readonly newProposals: number;
  /** The rank batch's own paragraph, or null when no run published one. */
  readonly rankSummary: string | null;
}

/**
 * One workspace's SEO week, or `null` when there is nothing to report.
 *
 * `from` and `to` are UTC dates, inclusive — the same window the weekly email
 * already reads its stored digests over.
 */
export async function seoDigestSection(
  db: ProposalDriver,
  workspaceId: string,
  from: string,
  to: string,
): Promise<SeoDigestSection | null> {
  const [counted] = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM proposals
      WHERE workspace_id = $1 AND drafted_by = 'agent'
        AND created_at >= $2::date AND created_at < ($3::date + 1)`,
    [workspaceId, from, to],
  );
  const newProposals = Number(counted?.n ?? 0);

  // PUBLISHED ONLY. A run that failed halfway has a `summary` column holding
  // whatever the attempt had composed before it stopped, and a half-paragraph
  // in an owner's inbox is worse than silence — `finishRun`'s own comment
  // records an earlier version of exactly that.
  const [run] = await db.query<{ summary: string | null }>(
    `SELECT summary FROM operator_runs
      WHERE workspace_id = $1 AND run_type = $2 AND status = 'published'
        AND run_date BETWEEN $3::date AND $4::date AND summary IS NOT NULL
      ORDER BY run_date DESC LIMIT 1`,
    [workspaceId, SEO_RANK_BATCH_RUN_TYPE, from, to],
  );
  const rankSummary = run?.summary ?? null;

  if (newProposals === 0 && rankSummary === null) return null;
  return { newProposals, rankSummary };
}
