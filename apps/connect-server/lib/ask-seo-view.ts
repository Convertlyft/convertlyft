/**
 * CVL-770 (owner's pitch question 7, 3 Nov: "What SEO changes should we focus on?") — WHAT ASK READS OF A SITE AUDIT.
 *
 * cvl_seo_audit's findings are the latest FULL crawl's (seo-audit-view.ts, CVL-388 S3), but its `run` is the newest
 * crawl, which on our site was a one-page list check: Ask cited that run's date and page count beside findings from
 * another crawl. And every run id in the answer (past runs, the previous run, the list check) reached the model as a
 * reference, which it passed to cvl_page_content as page addresses. Ask's view keeps what an answer about the audit
 * needs, with `run` the crawl the findings come from; the MCP's own answer is unchanged.
 */
type Row = Record<string, unknown>;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * deductions, floored at 0 (`Math.max(0, 100 - deductions)`); the overall is the mean of the pillars it could score.
 */
export const AUDIT_SCORE_MAX = 100;

/** Q7 live (4 Nov, turn 062463bf): "score is {{…score}} out of one hundred" was withheld twice for a numeral. A scored
 *  run (cvl_seo_audit's score_value, the crawler's own number) carries its scale as a figure; a run the crawler did not
 *  score keeps what its score says ("Partial: …") as a note, and has no scale. */
function withScale(run: unknown): unknown {
  if (!run || typeof run !== 'object' || Array.isArray(run)) return run;
  const r = run as Row;
  if (typeof r.score_value === 'number') return { ...r, score_of: AUDIT_SCORE_MAX };
  return typeof r.score === 'string' && r.score.trim() !== '' ? { ...r, score_note: r.score } : r;
}

/** cvl_seo_audit as Ask reads it; every other payload as it came. */
export function seoAuditForAsk(tool: string, payload: unknown): unknown {
  if (tool !== 'cvl_seo_audit' || !payload || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  // ponytail: what Ask reads, named, not what to drop: a field the audit adds later reaches the model only when added here.
  const { evidence, site_url, counts, lanes, findings, findings_truncated, findings_note, not_measured, top_pages, full_run, run } = payload as Row;
  // Pitch Q7 live (4 Nov): a finding the audit files as not a problem is not one Ask lists ("A check suite did not run").
  const problems = Array.isArray(findings) ? findings.filter((f) => (f as Row | null)?.lane !== 'not_a_problem') : findings;
  return { evidence, site_url, counts, lanes, problems, findings_truncated, findings_note, not_measured, top_pages, run: withScale(full_run ?? run ?? null) };
}
