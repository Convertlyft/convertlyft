// S50 — THE ROOM READS A CRAWL'S ROWS FROM THE CRAWLER, ONE PAGE AT A TIME.
//
// Until S50 the audit poll copied every row of a crawl into
// `seo_audit_runs.pages`, one jsonb blob, and crawls were capped at 500 pages
// [removed when published: a note that named a real site or a private business detail]
// room can hold it either. So a crawl stored from S50 on keeps its summary and
// its findings here, writes `pages` NULL, and the rows stay on the crawler,
// which holds a workspace's run for as long as the workspace keeps it.
//
// TWO KINDS OF RUN ON DISK, ONE DOOR. GET /seo/audit/rows answers both in the
// same shape, with the same parameters, one page per request:
//   - `pages` NULL on a crawler run: the rows are on the crawler, filtered,
//     sorted and paged there (GET /api/crawl/rows), and handed back verbatim;
//   - `pages` an array of the crawler's own rows (`native-1`): a run stored
//     before S50, or a claimed free scan (copied across once, on claim — its
//     run lives under the crawler's public tenant, and reading it again would
//     cross that line). Paged here, over the stored blob, the same way. The one
//     thing a blob cannot answer is which rows a FINDING is on — the crawler
//     never stored that per row — so `issue` on such a run is a 400 that says so.
// So the grid, the issue tables and the change alerts (S23, S27) read every run
// through one contract, whichever side of S50 it was stored on.
//
// TENANCY TWICE. The run is looked up by id AND this workspace here, so a run
// of another workspace is "not found" before anything leaves this process; and
// the crawler is asked under this workspace's own header, so it would refuse
// it anyway. The bearer is the crawler token from the env, never the caller's.

import { createHash } from 'node:crypto';
import {
  SpiderError, hasSpiderCredentials, rowQuery, spiderDeleteRun, spiderHeldRuns,
  spiderRowsPage,
} from './seo-spider-client.mjs';
// PT19: who set a page, as every reader says it (a page your rule holds, when an app made the rule).
import { CUSTOM_TYPE_JOIN, PAGE_TYPE_RULE_JOIN, SET_BY_COLUMNS } from './page-types-sql.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

// S23 — the compare door sits beside this one; seo-server takes both from here.
export { createAuditCompareRoute } from './seo-audit-compare.mjs';
export { createRunHistoryRoute } from './seo-run-history.mjs'; // CVL-461 S41 (seo_run_summaries)
// S24 — the crawl as one spreadsheet, the third door beside these two.
export { createAuditExportRoute } from './seo-audit-export.mjs';
// P9 — Google's Lighthouse on one crawled page, run only on the owner's press.
export { createAuditLighthouseRoute } from './seo-audit-lighthouse.mjs';
// Wave 4 (unit E) — the site-wide speed table: stored results, and "Test the top N pages" queued.
export { createSpeedRoutes } from './seo-speed.mjs';
// PT21 — a crawl's findings by page type, joined to the page type store at read time.
export { createAuditIssueTypesRoute } from './seo-audit-issue-types.mjs';
export { createAuditIssuePagesRoute } from './seo-audit-issue-pages.mjs'; // CVL-461 S11

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// CVL-461 S49: rowsOnCrawler and crawlRows live in seo-crawl-rows.mjs (no route barrel), so a reader that needs only
// them — the logs read on the MCP door — does not bundle every audit door; re-exported here for every other caller.
export { crawlRows, rowsOnCrawler } from './seo-crawl-rows.mjs';

// ── a stored blob, paged like the crawler pages ───────────────────────

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : -1);
/** The crawler's sorts, over a stored row. Numbers missing read as -1 there too. */
const BLOB_SORTS = {
  row: (r, seq) => seq,
  url: (r) => String(r?.url ?? ''),
  status: (r) => num(r?.statusCode),
  depth: (r) => num(r?.depth),
  load: (r) => num(r?.timing?.totalMs),
  ttfb: (r) => num(r?.timing?.ttfbMs),
  title_length: (r) => num(r?.titleLength),
  description_length: (r) => num(r?.descriptionLength),
};
// The crawler compares URLs byte for byte (collation "C"); so does this.
const cmp = (a, b) => (typeof a === 'string' ? Buffer.compare(Buffer.from(a), Buffer.from(b)) : a - b);

class BlobQueryError extends Error {}

function blobKeep(q) {
  const status = q.get('status');
  const documents = q.get('documents');
  const piece = q.get('q')?.toLowerCase() ?? null;
  const template = q.get('template');
  const cls = status && /^[1-5]xx$/.test(status) ? Number(status[0]) * 100 : null;
  return (r) => {
    const code = r?.statusCode;
    if (status !== null) {
      if (cls !== null ? !(code >= cls && code < cls + 100) : status === 'none' ? !(code == null || code === 0) : code !== Number(status)) return false;
    }
    if (documents === '1' && r?.bodyAudited === false) return false;
    if (documents === '0' && r?.bodyAudited !== false) return false;
    if (piece !== null && !String(r?.url ?? '').toLowerCase().includes(piece)) return false;
    if (template !== null && r?.templateId !== template) return false;
    return true;
  };
}

/** One page of a stored blob: the crawler's response shape, keyset over (key, rowSeq). */
export function blobPage(rows, q, taskId) {
  const sort = q.get('sort') ?? 'row';
  const dir = q.get('dir') ?? 'asc';
  if (!Object.hasOwn(BLOB_SORTS, sort)) throw new BlobQueryError(`sort is one of ${Object.keys(BLOB_SORTS).join(', ')}`);
  if (q.get('issue') !== null) {
    throw new BlobQueryError('This crawl was stored before its rows were read from the crawler, and it never recorded which rows each issue is on.');
  }
  const limit = Math.min(Math.max(Number(q.get('limit') ?? 200) || 200, 1), 500);
  const order = createHash('sha256')
    .update(JSON.stringify(['blob', taskId ?? null, sort, dir, ...['status', 'documents', 'q', 'template'].map((k) => q.get(k))]))
    .digest('base64url').slice(0, 16);
  const key = BLOB_SORTS[sort];
  const sign = dir === 'desc' ? -1 : 1;
  const all = (Array.isArray(rows) ? rows : [])
    .map((row, i) => ({ row, seq: i + 1 }))
    .filter(({ row }) => blobKeep(q)(row))
    .map((e) => ({ ...e, key: key(e.row, e.seq) }))
    .sort((a, b) => sign * (cmp(a.key, b.key) || a.seq - b.seq));
  let start = 0;
  const after = q.get('after');
  if (after) {
    let at;
    try { at = JSON.parse(Buffer.from(after, 'base64url').toString('utf8')); } catch { at = null; }
    if (!Array.isArray(at) || at[0] !== 'blob' || at[1] !== order) throw new BlobQueryError('`after` belongs to another order, filter or crawl');
    // The cursor names the last row by its seq, never by its value (a URL can
    // outrun any bound on the parameter); the order it was minted in is the
    // fingerprint above, so the row is in this list.
    const last = all.findIndex((e) => e.seq === at[2]);
    if (last === -1) throw new BlobQueryError('`after` names a row this crawl does not hold; start again without it');
    start = last + 1;
  }
  const page = all.slice(start, start + limit);
  const last = page[page.length - 1];
  return {
    runId: taskId ?? null,
    sort, dir, limit,
    filter: { issue: null, ...Object.fromEntries(['status', 'documents', 'q', 'template'].map((k) => [k, q.get(k)])) },
    total: all.length,
    next: start + limit < all.length && last
      ? Buffer.from(JSON.stringify(['blob', order, last.seq])).toString('base64url')
      : null,
    rows: page.map(({ row, seq }) => ({ rowSeq: seq, ...row })),
  };
}

// ── the page type store, joined at read time (Page types PT5) ─────────

/**
 * One query for one page of rows: each URL's store row, by the store's own key
 * (cvl_page_path_key, 0311), and whether the workspace has a store at all. Only
 * the columns an owner may see leave the database — never platform_certain,
 * basis, rules_type or asked_type. PT9: who set a Confirmed type (set_by, the
 * member id the team list already carries, an app's name) — never a token id.
 */
export const PAGE_TYPE_ROWS_SQL = `
  select u.n::int as n, t.type, t.status, t.candidates, t.not_sorted_reason, t.facts,
         t.set_by_user::text as set_by_user, ${SET_BY_COLUMNS}, e.in_use,
         ct.id::text as custom_type_id, ct.name as custom_type_name
    from unnest($2::text[]) with ordinality as u(url, n)
    cross join (select exists (select 1 from page_types where workspace_id = $1) as in_use) e
    left join page_types t on t.workspace_id = $1 and t.path_key = cvl_page_path_key(u.url)
    ${PAGE_TYPE_RULE_JOIN}
    ${CUSTOM_TYPE_JOIN}
   order by u.n`;

/**
 * Each row of a page gets `pageType` — `{type, status, candidates, notSortedReason, facts}`, or
 * null when the workspace has a store and this page has no row yet. A workspace with no store rows
 * gets its page back untouched, so the grid keeps the crawler's legacy column. Read at request
 * time, so a type set a moment ago regroups every crawl already stored.
 */
export async function withPageTypes(pool, ws, page) {
  const rows = Array.isArray(page?.rows) ? page.rows : [];
  if (rows.length === 0) return page;
  let found;
  try {
    ({ rows: found } = await pool.query(PAGE_TYPE_ROWS_SQL, [ws, rows.map((r) => (typeof r?.url === 'string' ? r.url : ''))]));
  } catch (error) {
    // A database the store has not reached yet (0311 not applied): the rows as they were.
    if (error?.code === '42P01' || error?.code === '42883') return page;
    throw error;
  }
  if (!found?.[0]?.in_use) return page;
  const byN = new Map(found.map((f) => [Number(f.n), f]));
  return {
    ...page,
    rows: rows.map((row, i) => {
      const t = byN.get(i + 1);
      return {
        ...row,
        pageType: t?.status
          ? {
            type: t.type ?? null, status: t.status, candidates: t.candidates ?? null, notSortedReason: t.not_sorted_reason ?? null, facts: t.facts ?? {},
            setBy: t.set_by ?? null, setByUser: t.set_by_user ?? null, setByLabel: t.set_by_label ?? null,
            // PT24: the owner's own type of the page, shown in place of its parent's name.
            ...(t.custom_type_id ? { customType: { id: t.custom_type_id, name: t.custom_type_name } } : {}),
          }
          : null,
      };
    }),
  };
}

/**
 * GET /seo/audit/rows?ws=&run=<seo_audit_runs.id>&limit=&after=&sort=&dir=&issue=&status=&documents=&q=&template=
 *
 * -> one page, { runId, sort, dir, limit, filter, total, next, rows } — the
 *    crawler's own for a run whose rows are on it, the same shape over the
 *    blob for a run stored with its rows.
 *
 * 404 for a run that is not this workspace's or does not exist; 409 for a run
 * stored in the provider's old vocabulary; 400 for a parameter that does not
 * fit; 502 when the crawler does not answer — our weather, never a fact about
 * the site, and never an empty page that would read as "no rows".
 */
export function createAuditRowsRoute({ pool, env }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  return async function handleAuditRows(res, ws, params) {
    const runId = params.get('run') ?? '';
    if (!UUID_RE.test(runId)) return json(res, 400, { error: 'bad_run' });
    const asked = rowQuery(params);
    if (asked.error) return json(res, 400, { error: 'bad_query', field: asked.error });

    const { rows } = await pool.query(
      `select task_id, provider, (pages is null) as rows_elsewhere,
              case when jsonb_typeof(pages) = 'array' and summary ->> 'contract' = 'native-1' then pages end as blob
         from seo_audit_runs where id = $1 and workspace_id = $2`,
      [runId, ws],
    );
    const run = rows[0];
    if (!run) return json(res, 404, { error: 'not_found' });
    if (!run.rows_elsewhere) {
      if (!Array.isArray(run.blob)) {
        return json(res, 409, {
          error: 'rows_in_old_vocabulary',
          reason: 'This crawl was stored in the vocabulary of the provider it replaced, so its rows are read from the crawl itself.',
        });
      }
      try {
        return json(res, 200, await withPageTypes(pool, ws, blobPage(run.blob, asked.query, run.task_id)));
      } catch (error) {
        if (error instanceof BlobQueryError) return json(res, 400, { error: 'bad_query', reason: error.message });
        throw error;
      }
    }
    if (run.provider !== 'spider' || !run.task_id) return json(res, 404, { error: 'not_found' });
    if (!hasSpiderCredentials(env)) {
      return json(res, 503, { error: 'not_configured', reason: 'The crawler is not configured here, so no rows were read.' });
    }

    let page;
    try {
      page = await spiderRowsPage(env, { ws, runId: run.task_id, query: asked.query });
    } catch (error) {
      const status = error instanceof SpiderError ? error.status : null;
      if (status === 404) return json(res, 404, { error: 'not_found' });
      if (status === 400) return json(res, 400, { error: 'bad_query', reason: error.message });
      return json(res, 502, {
        error: 'crawler_unavailable',
        reason: 'The crawler did not hand back these rows just now. Nothing about the site was concluded from that.',
      });
    }
    // Our own database's answer, outside the crawler's catch: its failure is never "the crawler's weather".
    return json(res, 200, await withPageTypes(pool, ws, page));
  };
}

// ── the release pass ──────────────────────────────────────────────────

/** How many runs one pass may release. A pass every fifteen minutes. */
export const RELEASE_PER_PASS = 100;

/**
 * S50 — CONVERTLYFT'S RELEASE PASS: the crawler drops a workspace's rows only
 * when Convertlyft says it has deleted them.
 *
 * The crawler holds every run started for a workspace — its rows are what the
 * room reads — and no age or size sweep of its own removes one. This pass is
 * the other half: it lists the runs the crawler holds (ids and tenants, older
 * than a day), and for each one whose WORKSPACE is gone from this database and
 * whose `seo_audit_runs` row is gone with it, sends the workspace's own delete
 * (DELETE /api/crawl/runs/:id under that workspace). The crawler tombstones
 * the research corpus run first and deletes nothing if it cannot (503, retried
 * next pass) — the workspace cascade is Convertlyft's only path that removes a
 * `seo_audit_runs` row, and it is a customer delete (Q19).
 *
 * THREE GUARDS, because a wrong answer here deletes customers' crawls:
 *   - it runs only where SEO_SPIDER_RELEASE=1 is set — the production cron
 *     with the production database. A laptop holding the crawler's token and
 *     an older copy of the database would otherwise read every newer workspace
 *     as deleted;
 *   - it releases nothing unless this database holds at least one of the runs
 *     the crawler lists: a database that is not the crawler's consumer matches
 *     none of them;
 *   - at most RELEASE_PER_PASS runs a pass, and never a tenant that is not a
 *     workspace id.
 */
export async function releaseDeletedRuns(pool, env, { max = RELEASE_PER_PASS } = {}) {
  const out = { held: 0, kept: 0, released: 0, failed: 0, skipped: null };
  if (env?.SEO_SPIDER_RELEASE !== '1') { out.skipped = 'SEO_SPIDER_RELEASE is not set'; return out; }
  if (!hasSpiderCredentials(env)) { out.skipped = 'the crawler is not configured'; return out; }
  const listing = await spiderHeldRuns(env);
  const held = (Array.isArray(listing?.held) ? listing.held : [])
    .filter((h) => typeof h?.runId === 'string' && UUID_RE.test(String(h?.tenant ?? '')))
    .map((h) => ({ runId: h.runId, tenant: String(h.tenant).toLowerCase() }));
  out.held = held.length;
  // A listing the crawler cut short is said, as a failed pass: the runs past
  // the cut could belong to a deleted workspace and would never be released.
  if (listing?.truncated === true) out.failed += 1;
  if (held.length === 0) return out;
  const { rows: alive } = await pool.query(
    'select id::text as id from workspaces where id = any($1::uuid[])',
    [[...new Set(held.map((h) => h.tenant))]],
  );
  const { rows: stored } = await pool.query(
    'select task_id from seo_audit_runs where task_id = any($1::text[])',
    [held.map((h) => h.runId)],
  );
  if (stored.length === 0) { out.skipped = 'this database holds none of the runs the crawler lists'; return out; }
  const workspaces = new Set(alive.map((r) => String(r.id).toLowerCase()));
  const kept = new Set(stored.map((r) => r.task_id));
  const gone = held.filter((h) => !workspaces.has(h.tenant) && !kept.has(h.runId));
  out.kept = held.length - gone.length;
  for (const h of gone.slice(0, max)) {
    try {
      // CVL-461 S7: why, in the crawler's deletion log and ours.
      const reason = 'release pass: workspace and audit row gone';
      const answer = await spiderDeleteRun(env, { ws: h.tenant, runId: h.runId, reason });
      console.log(`[seo-audit-rows] released ${JSON.stringify({ runId: h.runId, ws: h.tenant, status: answer.status, reason })}`);
      if (answer.status === 200 || answer.status === 404) out.released += 1;
      else out.failed += 1;
    } catch {
      out.failed += 1;
    }
  }
  return out;
}
