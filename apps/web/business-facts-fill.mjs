// CVL-750 S1 (owner, 2 Nov: "Approve, start S1"): the Business facts repository fills from the crawl.
//
// At crawl finish (seo-audit-poll.mjs, once per crawl: only the poll that lands it), with runtime_flags.business_facts
// on, or the site's own business_facts_ws_<site id without dashes> (the per-site switch), the run's pages on the
// workspace's OWN host are read again from the crawler as ?format=markdown, the pure extractor
// (business-facts-extract.mjs) reads their price tables, and each fact is upserted into business_facts
// (migration 0557). The app writes the store, not the spider; the extractor could move into the crawl later.
//
// Off (the default): nothing is read and nothing is written.
// Read budget (plan S1): at most one content GET per page per crawl and one retry when it fails, each at most 10 s and
// never past the budget's end, only the site's own host (www folded; another host or a subdomain is never read), at
// most FACT_PAGES_PER_CRAWL pages, pages whose address reads like a price list first, inside FACT_BUDGET_MS. No paid call.
// Every service_price is stored usable=false (owner, Q96: "Prices need confirming"); a page's facts this crawl no
// longer saw are set usable=false too, so nothing a crawl wrote earlier can stay usable past the next read.
// Idempotent: one row per (workspace, kind, page, subject, quote); a fact the same crawl already wrote is not
// written again, and last_seen_at is the crawl's own finish time.
import { extractFacts } from './business-facts-extract.mjs';
import { crawlRows } from './seo-crawl-rows.mjs';
import { spiderPageText } from './seo-spider-client.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';

export const BUSINESS_FACTS_FLAG = 'business_facts';
/** The per-site switch, named like askSiteFlag (packages/db/src/ask-switch.ts): on for this one workspace. */
export const businessFactsSiteFlag = (ws) => `business_facts_ws_${String(ws).toLowerCase().replaceAll('-', '')}`;
/**
 * Business facts is on for this site: the switch for every site, or else the site's own. A read that fails reads off.
 * The one answer the fill and Settings → Business facts (connect lib/business-facts-routes.ts) both use (CVL-750 S2).
 */
export async function businessFactsOn(isFlagOn, pool, ws) {
  const flag = (name) => Promise.resolve().then(() => isFlagOn?.(pool, name)).then((v) => v === true, () => false);
  return (await flag(BUSINESS_FACTS_FLAG)) || flag(businessFactsSiteFlag(ws));
}
export const FACT_PAGES_PER_CRAWL = 40;
export const FACT_READ_TIMEOUT_MS = 10_000;
export const FACT_BUDGET_MS = 15_000;
/** The 5-minute sweep's own slice for unfinished fills (catchUpBusinessFacts), apart from the brief read-back's. */
export const FACT_CATCH_UP_MS = 8_000;
const PRICE_PATH = /(?:^|[/_-])(?:prices?|pricing|fees?|costs?|rates?|tariffs?|charges|plans?|menu)(?:$|[/_.-])/i;

const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase().replace(/^www\./, ''); } catch { return null; } };

/** The crawled pages a fill reads: on the site's own host only, HTML that answered, each once, price lists first. */
export function factPages(rows, siteUrl, cap = FACT_PAGES_PER_CRAWL) {
  const host = hostOf(siteUrl);
  if (!host) return [];
  const pages = new Map();
  for (const r of rows ?? []) {
    const url = String(r?.url ?? '').replace(/#.*$/, '');
    const code = Number(r?.statusCode);
    if (hostOf(url) !== host || pages.has(url)) continue;
    if (Number.isFinite(code) && code > 0 && (code < 200 || code >= 300)) continue;
    if (r?.contentType && !/html/i.test(String(r.contentType))) continue;
    pages.set(url, PRICE_PATH.test(new URL(url).pathname));
  }
  return [...pages].sort((a, b) => Number(b[1]) - Number(a[1])).map(([url]) => url).slice(0, cap);
}

const MIN_READ_MS = 1_000;
// CVL-750 S3: the owner's decision survives every crawl. A decided fact read again keeps its state, value and reason, and
// is usable while confirmed or overridden (0559's Q96). UNSEEN below is the one exception (SEO v2 Lead): a decided fact
// whose quote is gone from a page this crawl read stops being usable, state kept; a page not read is never touched.
const DECIDED = "('confirmed', 'overridden', 'hidden')";
const UNSEEN = `update business_facts set usable = false where workspace_id = $1 and page_url = $2 and run_id is distinct from $3 and usable`;
const UPSERT = `insert into business_facts (workspace_id, kind, subject, value, quote, page_url, run_id, lang, usable, held_reason, first_seen_at, last_seen_at)
  values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11, $11)
  on conflict (workspace_id, kind, md5(page_url), md5(subject), md5(quote)) do update
     set value = case when business_facts.state in ${DECIDED} then business_facts.value else excluded.value end,
         run_id = excluded.run_id, lang = excluded.lang,
         usable = case when business_facts.state in ('confirmed', 'overridden') then true
                       when business_facts.state = 'hidden' then false else excluded.usable end,
         held_reason = case when business_facts.state in ${DECIDED} then business_facts.held_reason else excluded.held_reason end,
         last_seen_at = excluded.last_seen_at
   where business_facts.run_id is distinct from excluded.run_id or business_facts.value is distinct from excluded.value
      or business_facts.usable is distinct from excluded.usable or business_facts.held_reason is distinct from excluded.held_reason
      or business_facts.lang is distinct from excluded.lang
  returning id`;

/**
 * Fill the store from one finished crawl. `q` is a rows-returning query; deps: { env, isFlagOn, pool } (a missing or
 * failing flag reader reads off), and the test seams `read(url)` (the markdown read), `rowsOf(run)`, `now`.
 * @param {(sql: string, params?: unknown[]) => Promise<any[]>} q
 * @param {string} ws
 * @param {string} runId
 * @param {{ env?: any, isFlagOn?: any, pool?: any, read?: (url: string, timeoutMs: number) => Promise<any>, rowsOf?: (run: any) => Promise<any>,
 *   now?: () => number, budgetMs?: number, until?: number }} [deps]
 * @returns {{ skipped: string } | { pages: number, read: number, unread: number, written: number, stopped: boolean }}
 */
export async function fillBusinessFacts(q, ws, runId, { env, isFlagOn, pool, read, rowsOf, now = Date.now, budgetMs = FACT_BUDGET_MS, until = Infinity, resume = false } = {}) {
  if (!(await businessFactsOn(isFlagOn, pool, ws))) return { skipped: 'flag' };
  const stopAt = Math.min(until, now() + budgetMs);
  const [[run], [w]] = await Promise.all([
    q(`select task_id, provider, pages, summary, finished_at from seo_audit_runs where workspace_id = $1 and task_id = $2 and status = 'done' limit 1`, [ws, runId]),
    q(`select site_url from workspaces where id = $1`, [ws]),
  ]);
  if (!run || !w?.site_url) return { skipped: 'no finished crawl' };
  const rows = (await (rowsOf ?? ((r) => crawlRows(env, ws, r)))(run))?.rows ?? [];
  const pages = factPages(rows, w.site_url);
  const get = read ?? ((url, timeoutMs) => spiderPageText(env, { ws, runId, url, markdown: true, timeoutMs }));
  const seenAt = run.finished_at ?? new Date(now()).toISOString();
  let reads = 0;
  let unread = 0;
  let written = 0;
  // CVL-750 (3 Nov): the place the fill reached is kept on the run (summary.businessFacts), page by page, so a fill that
  // ran out of time resumes after the pages it already read (resume: the sweep's catch-up), never from the first again.
  // `cuts`: how many reads of page `next` the deadline cut short (review of #2208 r2).
  const keep = (next, cuts = 0) => q(`update seo_audit_runs set summary = coalesce(summary, '{}'::jsonb) || jsonb_build_object('businessFacts', $3::jsonb)
    where workspace_id = $1 and task_id = $2`, [ws, runId, JSON.stringify({ next, of: pages.length, done: next >= pages.length, cuts })]);
  const kept = run.summary?.businessFacts;
  const from = resume ? Math.max(0, Number(kept?.next) || 0) : 0;
  for (const [i, url] of pages.entries()) {
    if (i < from) continue;
    if (stopAt - now() < MIN_READ_MS) return { pages: pages.length, read: reads, unread, written, stopped: true };
    let page = null;
    for (let attempt = 0; attempt < 2 && !page; attempt++) {
      const timeoutMs = Math.min(FACT_READ_TIMEOUT_MS, stopAt - now());
      if (timeoutMs < MIN_READ_MS) break; // never a read the budget cannot wait for
      reads++;
      // [removed when published: a note that named a real site or a private business detail]
      page = await get(url, timeoutMs).then((t) => (t && typeof t.markdown === 'string' && typeof t.outOfScope === 'string' ? t : null), () => null);
    }
    // Review of #2208 (M1, r2): a read the deadline cut short is no answer about the page, so it stays next for the
    // resume, and the cut is counted; at its second cut the page is unread and passed, so a page that never answers
    // cannot hold the cursor. A failure with time left (both tries at the full timeout, or a refusal) passes it at once.
    if (!page && stopAt - now() < MIN_READ_MS) {
      const cuts = (kept?.next === i ? Number(kept?.cuts) || 0 : 0) + 1;
      if (cuts < 2) { await keep(i, cuts); return { pages: pages.length, read: reads, unread, written, stopped: true }; }
    }
    if (!page) { unread++; await keep(i + 1); continue; }
    const lang = typeof page.lang === 'string' && page.lang.length <= 35 ? page.lang : null;
    const opts = { truncated: page.markdownTruncated === true, lang: typeof page.lang === 'string' ? page.lang : null, outOfScope: page.outOfScope, outOfScopeTruncated: page.outOfScopeTruncated === true };
    for (const f of extractFacts(page.markdown, opts)) {
      // The extractor never returns a fact over the columns' limits (never cut short), and never a usable price.
      const out = await q(UPSERT, [ws, f.kind, f.subject, JSON.stringify(f.value), f.quote, url, runId, lang, false, f.held_reason, seenAt]);
      written += out?.length ?? 0;
    }
    await q(UNSEEN, [ws, url, runId]);
    await keep(i + 1);
  }
  if (from >= pages.length) await keep(pages.length); // nothing left (or no page at all): done
  return { pages: pages.length, read: reads, unread, written, stopped: false };
}

/**
 * CVL-750 (3 Nov): the 5-minute sweep resumes each site's unfinished fill of its newest full crawl (finished in the
 * last 26 h; no businessFacts.done on the run), oldest first, inside its own slice `until`. A finished fill is never run
 * again. Each fill logs its result. `q` is a rows-returning query; the deps are fillBusinessFacts' own.
 */
export async function catchUpBusinessFacts({ q, env, isFlagOn, pool, read, rowsOf, now = Date.now, until = now() + FACT_CATCH_UP_MS }) {
  if (now() >= until) return { sites: 0, stopped: true };
  // ponytail: every recent site's flag is read each sweep (2 cheap reads per site); a flag join in SQL if sites grow past ~200.
  const due = await q(`select workspace_id, task_id from (
      select distinct on (workspace_id) workspace_id, task_id, summary, finished_at from seo_audit_runs
       where provider = 'spider' and task_id is not null and finished_at > now() - interval '26 hours' and ${FULL_CRAWL_SQL}
       order by workspace_id, finished_at desc) r
     where coalesce(r.summary -> 'businessFacts' ->> 'done', '') <> 'true'
     order by r.finished_at limit 200`, []);
  let sites = 0;
  let failed = 0;
  const done = (extra) => ({ sites, ...(failed ? { failed } : {}), ...extra });
  for (const r of due ?? []) {
    if (now() >= until) return done({ stopped: true });
    // Review of #2208 (M2): one site that throws (its rows, a write) is logged and passed; it never stops the others.
    const out = await fillBusinessFacts(q, r.workspace_id, r.task_id, { env, isFlagOn, pool, read, rowsOf, now, until, resume: true })
      .catch((e) => { failed++; console.error('[business-facts] catch-up failed', r.workspace_id, r.task_id, e?.message); return { skipped: 'failed' }; });
    if (out.skipped) continue;
    sites++;
    console.log('[business-facts] catch-up', r.workspace_id, r.task_id, JSON.stringify(out));
    if (out.stopped) return done({ stopped: true });
  }
  return done();
}
