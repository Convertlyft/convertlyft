/**
 * CVL-463 #15 (review of #2427): THE OWNER'S OWN DECISIONS, FOR ONE PAGE, as Site audit applies them before it counts.
 *
 * Beyond noise and bot walls, cvl_seo_audit's summary does not count:
 *   - a finding marked on purpose, site-wide (seo_issue_on_purpose; auditView);
 *   - this page marked "not a problem" for a finding (seo_issue_not_a_problem_pages, 0459);
 *   - a noindex where one is expected: the page's trusted type, the platform's own account pages, or the page reader's
 *     judgement while seo_noindex_premark is on (EXPECTED_NOINDEX, PT21).
 * The last two are read through issueTypesFor, the function the summary's own expectedOf calls, so the page and the
 * summary cannot decide differently. Every read falls back to "no decision": the finding then stays counted, as the
 * summary would leave it with the same reads failing.
 */
import { EXPECTED_NOINDEX, NOT_A_PROBLEM, PAGE_READER, issueTypesFor, pageMarks } from '../../../web/seo-audit-issue-types.mjs';
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import type { ToolContext } from '../registry';

const EXPECTED_PAGE: Record<string, string> = {
  cart: 'a cart page', checkout: 'a checkout page', thank_you: 'a thank-you page', search: 'a search results page',
  account: 'the platform’s own account page',
};

/** Why Site audit leaves a finding out because of a decision, in one sentence. */
export const DECIDED_WHY = {
  on_purpose: 'You marked this check “on purpose” for the whole site, so Site audit does not count it.',
  not_a_problem: 'This page is marked “not a problem” for this check, so Site audit does not count it here.',
  page_reader: 'The crawler’s page reader judged this noindex deliberate, so Site audit does not count it here.',
  expected: (type: string) => `A noindex is expected on ${EXPECTED_PAGE[type] ?? `a ${type} page`}, so Site audit does not count it here.`,
} as const;

/** Issue id → why, for the findings on this page Site audit leaves out by a decision. */
export async function pageDecisions(ctx: ToolContext, runId: string, pageUrl: string, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const onPurpose = await ctx.db.query<{ issue_id: string }>('select issue_id from seo_issue_on_purpose where workspace_id = $1', [ctx.workspaceId])
    .catch(() => []);
  for (const { issue_id: id } of onPurpose) if (ids.includes(id)) out.set(id, DECIDED_WHY.on_purpose);
  const pool = { query: async (sql: string, params?: unknown[]) => { const r = await ctx.db.query(sql, params); return { rows: Array.isArray(r) ? r : [] }; } };
  const marks = await pageMarks(pool, ctx.workspaceId);
  const open = ids.filter((id) => !out.has(id) && (EXPECTED_NOINDEX.issues.includes(id) || marks.has(id)));
  if (open.length === 0) return out;
  const [run] = await ctx.db.query<{ task_id: string; provider: string; status: string; rows_elsewhere: boolean }>(
    `select task_id, provider, status, (pages is null) as rows_elsewhere from seo_audit_runs
      where workspace_id = $1 and task_id = $2 order by started_at desc limit 1`, [ctx.workspaceId, runId]).catch(() => []);
  if (!run) return out;
  const types = await issueTypesFor(pool, process.env, ctx.workspaceId, run, open, { isFlagOn: (_p: unknown, name: string) => isFlagOn(ctx.db as never, name) })
    .catch(() => null);
  for (const t of types?.issues ?? []) {
    const hit = t.expected.find((e: { urls?: string[] }) => (e.urls ?? []).includes(pageUrl));
    if (!hit) continue;
    out.set(t.issueId, hit.type === NOT_A_PROBLEM ? DECIDED_WHY.not_a_problem : hit.type === PAGE_READER ? DECIDED_WHY.page_reader : DECIDED_WHY.expected(hit.type));
  }
  return out;
}
