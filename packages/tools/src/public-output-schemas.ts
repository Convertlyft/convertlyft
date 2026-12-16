import { anyObj, arr, bool, evidence, int, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';

/**
 * Agent Surface S5 — what the four no-account tools return (D7), read off
 * `packages/db/src/public-scan-readout.ts` and `docs-search.ts`. Spread into
 * `CATALOGUE_OUTPUT_SCHEMAS`.
 *
 * The scan tools answer in one of two shapes — the finished readout, or
 * {status: "running", scan_id, …} when the ~45-second wait ran out — so the
 * schema describes both and requires only what both always carry.
 */

const orNull = (schema: Record<string, unknown>) => ({ ...schema, type: [schema.type as string, 'null'] });

const running = {
  status: { ...oneOf('done', 'running'), description: 'done: the readout below. running: the wait ran out; call again with scan_id.' },
  scan_id: { ...str, description: 'The crawler’s id for this scan; readable for at least 24 hours.' },
  target: t('string', 'null'),
  report_url: { ...str, description: 'The full result on convertlyft.example.' },
  pages_opened_so_far: { ...int, description: 'Running only: pages the crawler has opened so far.' },
  next: { ...str, description: 'Running: the call that reads the result. Done: only when the free scan stopped at its page cap and the site has more, the two ways on (a free account, or the same report continued in SEO reports).' },
};
const always = ['status', 'scan_id', 'report_url', 'evidence'];

const issue = obj(
  {
    id: str, title: str, severity: t('string', 'null'), pages_affected: t('integer', 'null'), pages_measured: t('integer', 'null'),
    worth: t('string', 'null'), site_wide: bool, examples: arr(str),
    fix: { ...t('string', 'null'), description: 'How to fix it, word for word from the SEO room\u2019s catalogue; null when it has none.' },
  },
  ['id', 'title', 'examples'],
);

const scan: ToolOutputSchema = result(
  {
    ...running,
    evidence: evidence('measured'),
    pages_scanned: t('integer', 'null'),
    max_pages: t('integer', 'null'),
    score: orNull(obj({
      overall: t('number', 'null'), display: str,
      measured: { ...orNull(obj({ ran: int, total: int }, ['ran', 'total'])), description: 'How much of the score’s formula this scan measured: the checks that ran, of every check the formula knows. Null when the crawler sent no count, the score is Not assessed, or it counts no check.' },
      parts: arr(obj({ name: str, score: t('number', 'null'), display: str }, ['name', 'display'])),
    }, ['display', 'parts'])),
    issue_counts: orNull(obj({ critical: int, warning: int, info: int }, ['critical', 'warning', 'info'])),
    top_issues: { ...arr(issue), description: 'At most 3, worst first (critical, warning, info), then in the score’s fix-first order, each with at most 3 example pages; a site-wide issue has site_wide true and no pages.' },
    first_fix: orNull(obj({ id: str, title: str, worth: str }, ['id', 'title', 'worth'])),
    not_measured: arr(str),
    shell_pages: t('integer', 'null'),
    not_a_problem_pages: { ...orNull(obj({ pages: int, examples: arr(str) }, ['pages', 'examples'])), description: 'Not a problem: noindex login, cart and account pages (read from their address) whose being kept out of search is normal, so it is not in issue_counts or top_issues. Null when none.' },
    agents: t('object', 'null'),
    cached: { ...t('boolean', 'null'), description: 'True when a scan of the same site from the last 24 hours was reused; null when not known from this call.' },
    scanned_at: t('string', 'null'),
  },
  always,
);

const readiness: ToolOutputSchema = result(
  {
    ...running,
    evidence: evidence('measured'),
    level: orNull(obj({ code: t('string', 'null'), name: str, held_at: t('string', 'null'), next: t('string', 'null'), not_measured: arr(str) }, ['code', 'name'])),
    no_level_reason: t('string', 'null'),
    parts: arr(anyObj),
    ai_agents: orNull(obj({ robots_txt: t('boolean', 'null'), llms_txt: t('boolean', 'null'), agents: arr(anyObj) }, ['agents'])),
    pages_considered: t('integer', 'null'),
  },
  always,
);

export const PUBLIC_OUTPUT_SCHEMAS: Readonly<Record<string, ToolOutputSchema>> = {
  cvl_public_seo_scan: scan,
  cvl_public_seo_scan_result: scan,
  cvl_public_agent_readiness: readiness,
  cvl_docs_search: result(
    {
      evidence: evidence('indexed'),
      query: str,
      results: arr(obj({ title: str, url: str, source: str, excerpt: str }, ['title', 'url', 'source', 'excerpt'])),
      sources: arr(str),
      unread: arr(str),
      note: str,
    },
    ['evidence', 'query', 'results', 'sources'],
  ),
};
