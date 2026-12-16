import { createHash } from 'node:crypto';
import type { PgDriver } from '../driver';
import { spiderCall, type SpiderEnv } from '../spider-crawl';
import type { VendorCall, VendorCallFacts } from '../vendor-calls';
import { classifyInput, classifyPage, supportingFacts, type AskPageType } from './classify';
import type { PageFacts, Platform } from './page-facts';
import { notAPage, pagePathKey } from './path-key';
import { sampleIntoEval } from './eval/rolling';
import { rulesV2, unsortedReason, type RulesReading } from './rules-v2';
import { applyRulesToNewPages } from './owner-rules';
import { refreshSiteType, type AskSiteType } from './site-type';
import { purposeForms, type FormJobResult } from './form-store';
import type { AskFormPurpose } from './forms';
import { upsertReadings, type Reading } from './store';
import { identityOf } from './top-products';
import { PAGE_TYPES, type PageType } from './types';

/**
 * THE PAGE-TYPES JOB, rules only (PT5; cvl-pt-work ARCHITECTURE B2 and H2). One crawl of one
 * workspace: read every row the crawler kept for it, type each page with rules v2, write the store.
 *
 * BEFORE PT7 (the second reading) the store stays truthful with rules alone: a `platform` or
 * `strong` reading is Estimated (a platform reading is also platform-certain); a weak reading or
 * none is Not sorted yet (`not_read_yet`) — a weak reading alone is not enough to show. A page with
 * nothing to read is Not sorted yet with its reason (`no_content`, `not_reachable`).
 *
 * EVERY CRAWLED PAGE GETS A ROW. Two crawled URLs with one path key (a trailing slash, a query, a
 * capital letter) are one page and one row: the readable document wins, then the shortest URL, then
 * the first in byte order — so the choice is the same on every run.
 *
 * ALL OR NOTHING. Every window is read before anything is written, and the rows are written in one
 * transaction: a crawler that stops answering half-way leaves the store as it was and the run
 * `failed`, to be taken again by the next pass. Re-running a run writes the same rows (the store's
 * upsert is idempotent).
 *
 * YOUR RULES (PT9) come after the system's reading: a page confirmed on its own, or held by your rule,
 * stays Confirmed (the store's upsert); a page this crawl found that one of your rules with "also new
 * pages" matches is taken by it (owner-rules.ts applyRulesToNewPages), in the same transaction.
 *
 * THE LEASE. page_type_runs(workspace, run) is claimed for LEASE_MINUTES; a run another worker
 * holds is left alone, and one whose lease ran out is taken over.
 *
 * THE SECOND READING (PT7, `deps.ask`; ARCHITECTURE H2). A page the platform's own conventions did
 * not settle is asked one closed question (classify.ts), ASK_CONCURRENCY at a time:
 *   - agree → Estimated; disagree → Needs you, BOTH readings in fixed type order, each with the page
 *     facts that support it; no answer → the rules reading when strong, else Not sorted yet;
 *   - NEVER ASKED: a platform-certain page, a confirmed page, a checkout / thank-you / cart page, a
 *     login page (a password box or a login address) and an empty shell (under SHELL_WORDS words of
 *     main text, or neither main text nor title) — they keep their rules reading;
 *   - INCREMENTAL: a page whose fingerprint is unchanged and which has an answer from an earlier
 *     crawl reuses it (no call); a page with no answer yet (an outage) is asked on the next crawl;
 *   - EVERY CALL, failed ones included, is one vendor_calls row (`deps.recordCall`) under feature
 *     `page-types`, billed to Convertlyft — never to the customer's credits — with run and path.
 * Without `deps.ask` (no key) the job is the rules-only job above; earlier answers are still reused.
 */

export const WINDOW = 1000;
export const LEASE_MINUTES = 10;
/** Pages asked at once. */
export const ASK_CONCURRENCY = 6;
/** Fewer words of main text than this is an empty shell: nothing to read, never asked. */
export const SHELL_WORDS = 25;
/** The vendor_calls feature of every second reading. */
export const PAGE_TYPES_FEATURE = 'page-types';

/** The fields of a spider native-pages row the job reads. */
export interface NativeRow {
  url: string;
  statusCode?: number | null;
  bodyAudited?: boolean | null;
  finalUrl?: string | null;
  title?: string | null;
  h1?: string | null;
  description?: string | null;
  links?: unknown[] | null;
  linkCount?: number | null;
  templateId?: string | null;
  checks?: Record<string, unknown> | null;
  resources?: unknown[] | null;
  pageFacts?: PageFacts | null;
}

export interface JobDeps {
  fetchImpl?: typeof fetch;
  /** The second reading's vendor call (PT7). Absent: rules only. */
  ask?: AskPageType;
  /** Writes one vendor_calls row (apps/web/vendor-calls.mjs recordVendorCall). */
  recordCall?: (call: VendorCall) => unknown;
  /** The site's type's one question when its mix is unclear (PT27, site-type.ts). Absent: unclear is Needs you. */
  askSite?: AskSiteType;
  /** PT25: read the crawl's forms too — a SITE crawl only (a list crawl holds a few pages, not the site). */
  forms?: boolean;
  /** PT25: the question asked of a form (form-store.ts). Absent: forms that need it stay Not sorted yet. */
  askForm?: AskFormPurpose;
  /** CVL-444 S34: the runtime flag page_types_tree_first. On: the crawler's page-type tree (pageFacts.bitsType)
   *  settles a page before the second reading. Off or absent: today's path. */
  treeFirst?: boolean;
}

export interface JobResult {
  claimed: boolean;
  /** Rows the crawler handed back. */
  pages: number;
  /** Store rows written or refreshed (one per path key; unchanged rows are not rewritten). */
  written: number;
  keys: number;
  estimated: number;
  notSorted: number;
  /** Path keys longer than the store holds (1,024 characters): counted, not stored. */
  tooLong: number;
  needsYou: number;
  /** Confirmed rows: kept as the owner set them (only url, run and fingerprint refresh). */
  confirmed: number;
  /** Calls made this run (failed ones included). */
  asked: number;
  /** Pages of this crawl where both readings agree (answers reused from an earlier crawl included). */
  agreed: number;
  /** USD of this run's calls that carried a cost. */
  costUsd: number;
  /** Pages this run sampled into the evaluation set (PT6): only a workspace's first typed crawl; -1 when sampling failed. */
  evalSampled: number;
  /** Pages this crawl found that one of your rules took (PT9). */
  byRule: number;
  /** Calls the site's type asked this run (PT27): 0 or 1, only when the mix is unclear and moved. -1 when reading it failed. */
  siteTypeAsked: number;
  /** PT25: the forms step (form-store.ts purposeForms); null when not run or when it failed (logged; the typing stands). */
  forms: FormJobResult | null;
}

/** Read every row of one crawl, a window at a time. An empty window is the end. */
async function readCrawl(env: SpiderEnv, ws: string, runId: string, deps: JobDeps): Promise<NativeRow[]> {
  const rows: NativeRow[] = [];
  for (;;) {
    const page = await spiderCall<{ total?: number; rows?: NativeRow[] }>(
      env,
      `/api/crawl/native-pages?runId=${encodeURIComponent(runId)}&limit=${WINDOW}&offset=${rows.length}`,
      { workspaceId: ws, fetchImpl: deps.fetchImpl, timeoutMs: 60_000 },
    );
    const batch = Array.isArray(page.rows) ? page.rows : [];
    if (batch.length === 0) break;
    // Kept slim: links and checks stay behind once the rules have what they need.
    rows.push(...batch.map((r) => ({
      url: r.url, statusCode: r.statusCode, bodyAudited: r.bodyAudited, finalUrl: r.finalUrl, title: r.title,
      h1: r.h1 ?? null, description: r.description ?? null, linkCount: Array.isArray(r.links) ? r.links.length : null,
      templateId: r.templateId, pageFacts: r.pageFacts ?? null, resources: r.resources ?? null,
      checks: r.checks ? { has_product_schema: r.checks.has_product_schema, has_article_schema: r.checks.has_article_schema } : null,
    })));
    if (typeof page.total === 'number' && rows.length >= page.total) break;
  }
  return rows;
}

/** The site's platform, from the pages that recorded one: the most common, `other` last. */
function sitePlatform(rows: NativeRow[]): Platform | null {
  const counts = new Map<Platform, number>();
  for (const r of rows) {
    const p = r.pageFacts?.platform;
    if (p && p !== 'other') counts.set(p, (counts.get(p) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return top ? top[0] : null;
}

function fingerprint(r: NativeRow): string {
  const schema = [...(r.pageFacts?.schemaTypes ?? [])].sort().join(',');
  return createHash('sha256')
    .update([r.title ?? '', r.templateId ?? '', schema, r.pageFacts?.mainHash ?? ''].join('|'))
    .digest('hex');
}

const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// Not a page (owner 2026-10-17) and CVL-399's isCrawlPage live beside the path key, so a light reader can import them.
export { isCrawlPage, notAPage } from './path-key';

/** One row per key: the readable document, then the shortest URL, then byte order. */
function onePerKey(rows: NativeRow[]): Map<string, NativeRow> {
  const out = new Map<string, NativeRow>();
  const better = (a: NativeRow, b: NativeRow) => {
    const readable = Number(unsortedReason(a) === null) - Number(unsortedReason(b) === null);
    if (readable !== 0) return readable > 0;
    if (a.url.length !== b.url.length) return a.url.length < b.url.length;
    return bytes(a.url, b.url) < 0;
  };
  for (const r of rows) {
    if (typeof r.url !== 'string' || r.url === '') continue;
    const key = pagePathKey(r.url);
    if (notAPage(key)) continue;
    const held = out.get(key);
    if (!held || better(r, held)) out.set(key, r);
  }
  return out;
}

const TYPE_ORDER = new Map<string, number>(PAGE_TYPES.map((t, i) => [t, i]));
const NEVER_ASK_TYPES: ReadonlySet<string> = new Set<PageType>(['checkout', 'thank_you', 'cart']);
const LOGIN_ADDRESS = /(?:^|\/)(?:login|log-in|signin|sign-in)(?:\/|$)/;

/** A page the second reading is never spent on: a checkout, thank-you, cart or login page, or an empty shell. */
function neverAsk(key: string, row: NativeRow, rules: RulesReading | null): boolean {
  if (rules && NEVER_ASK_TYPES.has(rules.type)) return true;
  if (LOGIN_ADDRESS.test(key.split('#')[0]!)) return true;
  const f = row.pageFacts;
  if (f?.forms?.some((x) => x.inputs.includes('password'))) return true;
  const text = typeof f?.mainText === 'string' ? f.mainText.trim() : '';
  if (text !== '') return text.split(/\s+/).length < SHELL_WORDS;
  return !(typeof row.title === 'string' && row.title.trim() !== '');
}

export interface Page {
  key: string;
  row: NativeRow;
  rules: RulesReading | null;
  base: Pick<Reading, 'pathKey' | 'url' | 'candidates' | 'fingerprint' | 'runId' | 'identity' | 'templateId'>;
}

/**
 * CVL-444 S34: the crawler's page-type tree settled this page (pageFacts.bitsType: a sure leaf, for a type and platform
 * [removed when published: a note that named a real site or a private business detail]
 * call. Null when there is no such answer, it names none of the 17, or a strong rules reading disagrees (that stays a
 * question for the second reading, as today).
 */
function treeReading(p: Page): Reading | null {
  const t = p.row.pageFacts?.bitsType?.type;
  if (!t || !TYPE_ORDER.has(t)) return null;
  const r = p.rules;
  if (r && r.strength !== 'weak' && r.type !== t) return null;
  const type = t as PageType;
  return {
    ...p.base, status: 'estimated', type, facts: { [type]: ['page_bits'] }, notSortedReason: null,
    platformCertain: false, basis: 'bits', rulesType: r?.type ?? null, askedType: null,
  };
}

/** No second reading (none asked, or no answer): a platform or strong rules reading is shown, a weak one is not. */
function rulesOnly(p: Page): Reading {
  const r = p.rules;
  if (r && (r.strength === 'platform' || r.strength === 'strong')) {
    return {
      ...p.base, status: 'estimated', type: r.type, facts: { [r.type]: r.facts }, notSortedReason: null,
      platformCertain: r.strength === 'platform', basis: r.strength === 'platform' ? 'platform' : 'rule', rulesType: r.type, askedType: null,
    };
  }
  return { ...p.base, status: 'not_sorted', type: null, facts: {}, notSortedReason: 'not_read_yet', platformCertain: false, basis: null, rulesType: r?.type ?? null, askedType: null };
}

/**
 * The rules reading and the second reading together. Disagreeing, both are kept in fixed type order
 * with their own page facts; nothing in the row says which side said which.
 */
function withAnswer(p: Page, asked: PageType | null): Reading {
  if (asked === null) return rulesOnly(p);
  const r = p.rules;
  const common = { ...p.base, notSortedReason: null, platformCertain: false, rulesType: r?.type ?? null, askedType: asked };
  if (!r) return { ...common, status: 'estimated', type: asked, facts: { [asked]: supportingFacts(asked, p.row) }, basis: 'asked' };
  if (r.type === asked) return { ...common, status: 'estimated', type: asked, facts: { [asked]: r.facts }, basis: 'agree' };
  const candidates = [r.type, asked].sort((a, b) => TYPE_ORDER.get(a)! - TYPE_ORDER.get(b)!) as [PageType, PageType];
  return {
    ...common, status: 'needs_you', type: null, candidates,
    facts: { [r.type]: r.facts, [asked]: supportingFacts(asked, p.row) }, basis: 'disagree',
  };
}

/**
 * A page with no earlier answer: the reading the job writes for it, given the second reading's
 * answer (`undefined`: not asked — no key). A platform reading and a never-asked page keep the rules
 * reading whatever was answered. The evaluation set (eval/eval.ts) scores this same function.
 */
export function freshReading(p: Page, answer: PageType | null | undefined): Reading {
  if (p.rules?.strength === 'platform' || answer === undefined || neverAsk(p.key, p.row, p.rules)) return rulesOnly(p);
  return withAnswer(p, answer);
}

/** Type one crawl of one workspace. */
export async function typeCrawl(db: PgDriver, env: SpiderEnv, ws: string, runId: string, deps: JobDeps = {}): Promise<JobResult> {
  const result: JobResult = { claimed: false, pages: 0, written: 0, keys: 0, estimated: 0, notSorted: 0, tooLong: 0, needsYou: 0, confirmed: 0, asked: 0, agreed: 0, costUsd: 0, evalSampled: 0, byRule: 0, siteTypeAsked: 0, forms: null };
  const claim = await db.query(
    `insert into page_type_runs (workspace_id, run_id, status, lease_until, started_at)
     values ($1, $2, 'running', now() + make_interval(mins => $3), now())
     on conflict (workspace_id, run_id) do update
       set status = 'running', lease_until = excluded.lease_until, started_at = now(), finished_at = null
       where page_type_runs.status <> 'running' or page_type_runs.lease_until is null or page_type_runs.lease_until < now()
     returning 1`,
    [ws, runId, LEASE_MINUTES],
  );
  if (claim.length === 0) return result;
  result.claimed = true;

  try {
    const rows = await readCrawl(env, ws, runId, deps);
    result.pages = rows.length;
    const platform = sitePlatform(rows);
    const held = new Map(
      (await db.query<{ path_key: string; status: string; asked_type: PageType | null; fingerprint: string | null }>(
        'select path_key, status, asked_type, fingerprint from page_types where workspace_id = $1',
        [ws],
      )).map((h) => [h.path_key, h]),
    );

    const readings: Reading[] = [];
    const toAsk: Page[] = [];
    const confirmed = new Set<string>();
    for (const [key, row] of onePerKey(rows)) {
      if (key.length > 1024) { result.tooLong += 1; continue; }
      // identity is the page's own Product markup, whatever its type or reading (PT12, 0320).
      const page: Page = { key, row, rules: null, base: { pathKey: key, url: row.url, candidates: null, fingerprint: fingerprint(row), runId, identity: identityOf(row.pageFacts), templateId: row.templateId ?? null } };
      const reason = unsortedReason(row);
      if (reason) {
        // Owner 2026-10-17: on Shopify the address alone is certain (/products/x is a product), so an old
        // link that now redirects or is gone keeps its platform type rather than sitting Not sorted yet.
        const byAddress = reason === 'no_content' ? rulesV2({ url: row.url, facts: null, platform, checks: undefined, resources: undefined }) : null;
        if (byAddress?.strength === 'platform') {
          readings.push({ ...page.base, status: 'estimated', type: byAddress.type, facts: { [byAddress.type]: byAddress.facts }, notSortedReason: null,
            platformCertain: true, basis: 'platform', rulesType: byAddress.type, askedType: null });
          continue;
        }
        readings.push({ ...page.base, status: 'not_sorted', type: null, facts: {}, notSortedReason: reason, platformCertain: false, basis: null, rulesType: null, askedType: null });
        continue;
      }
      page.rules = rulesV2({ url: row.url, facts: row.pageFacts ?? null, platform, checks: row.checks, resources: row.resources });
      const was = held.get(key);
      // A confirmed row keeps its type: the store refreshes only its url, run and fingerprint.
      if (was?.status === 'confirmed') { confirmed.add(key); readings.push(rulesOnly(page)); }
      else if (page.rules?.strength === 'platform') readings.push(rulesOnly(page));
      // Never on a page the second reading is never spent on either (a cart, checkout or thank-you reading, a login
      // page, a password form, an empty shell): those keep today's reading, and the tree was never measured on them.
      else if (deps.treeFirst && !neverAsk(key, row, page.rules) && treeReading(page)) readings.push(treeReading(page)!);
      else if (was?.asked_type && was.fingerprint === page.base.fingerprint) readings.push(withAnswer(page, was.asked_type));
      else if (!deps.ask || neverAsk(key, row, page.rules)) readings.push(rulesOnly(page));
      else toAsk.push(page);
    }

    // The second reading, ASK_CONCURRENCY at a time. Every call is recorded as it happens.
    const ask = deps.ask;
    if (ask && toAsk.length > 0) {
      let next = 0;
      const worker = async () => {
        while (next < toAsk.length) {
          const page = toAsk[next++]!;
          const calls: VendorCallFacts[] = [];
          const answer = await classifyPage({ ask, onCall: (c) => calls.push(c) }, classifyInput(page.row));
          result.asked += 1;
          for (const c of calls) {
            if (typeof c.costUsd === 'number' && Number.isFinite(c.costUsd) && c.costUsd > 0) result.costUsd += c.costUsd;
            await deps.recordCall?.({
              ...c, workspaceId: ws, feature: PAGE_TYPES_FEATURE, billedTo: 'convertlyft',
              meta: { ...(c.meta ?? {}), run_id: runId, path_key: page.key },
            });
          }
          readings.push(freshReading(page, answer));
        }
      };
      await Promise.all(Array.from({ length: Math.min(ASK_CONCURRENCY, toAsk.length) }, worker));
    }

    // The crawl's state, over EVERY reading (reused answers included), so a re-crawl's counts add up;
    // `asked` alone is this run's calls.
    for (const r of readings) {
      if (confirmed.has(r.pathKey)) { result.confirmed += 1; continue; }
      if (r.status === 'estimated') result.estimated += 1;
      else if (r.status === 'not_sorted') result.notSorted += 1;
      else if (r.status === 'needs_you') result.needsYou += 1;
      if (r.basis === 'agree') result.agreed += 1;
    }
    result.keys = readings.length;
    await db.transaction(async (tx) => {
      result.written = await upsertReadings(tx, ws, readings);
      result.byRule = await applyRulesToNewPages(tx, ws);
      await tx.exec(
        `update page_type_runs set status = 'done', pages = $3, asked = $4, agreed = $5, needs_you = $6, cost_usd = $7,
                finished_at = now(), lease_until = null
          where workspace_id = $1 and run_id = $2`,
        [ws, runId, rows.length, result.asked, result.agreed, result.needsYou, result.costUsd],
      );
    });
    // PT27: the site's type, read from the mix this crawl left (before the sample, which is stratified by it).
    // Its own failure never fails the typing (already committed): the next pass reads it again.
    try {
      const site = await refreshSiteType(db, ws, { ask: deps.askSite, recordCall: deps.recordCall });
      result.siteTypeAsked = site.asked;
    } catch (error) {
      result.siteTypeAsked = -1;
      console.error(`page-types: ${ws} ${runId}: site type failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
    }
    // PT6: a workspace's first typed crawl joins the evaluation set. Its own failure never fails the
    // typing (already committed): the workspace stays out and is tried again on its next crawl.
    try {
      result.evalSampled = await sampleIntoEval(db, ws, rows);
    } catch (error) {
      result.evalSampled = -1;
      console.error(`page-types: ${ws} ${runId}: evaluation sample failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
    }
    // PT25: what each form is for. Its own failure never fails the typing (already committed); the next
    // site crawl reads the forms again.
    if (deps.forms) {
      try {
        result.forms = await purposeForms(db, ws, runId, rows, { ask: deps.askForm, recordCall: deps.recordCall });
      } catch (error) {
        console.error(`page-types: ${ws} ${runId}: forms failed: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
      }
    }
    return result;
  } catch (error) {
    await db.exec(
      `update page_type_runs set status = 'failed', finished_at = now(), lease_until = null where workspace_id = $1 and run_id = $2`,
      [ws, runId],
    );
    throw error;
  }
}

/** After a failed pass, a crawl waits this long before it is tried again. */
export const RETRY_AFTER_MINUTES = 60;

/**
 * The crawls waiting to be typed: per workspace, its NEWEST finished site crawl (a spider run whose
 * rows live on the crawler), when that crawl has no done page_type_runs row and did not fail within
 * the last RETRY_AFTER_MINUTES. Never a claimed free scan (`free-scan`, a run under the crawler's
 * [removed when published: a note that named a real site or a private business detail]
 * crawl (`source = 'list'`, a handful of pages) is taken only when it is this job's own — the visited
 * addresses it sent (PT11, visited-crawl.ts, page_type_crawl_asks) — and comes back as kind 'list';
 * an owner's list crawl never is.
 */
export async function pendingCrawls(db: PgDriver, limit = 100): Promise<Array<{ workspaceId: string; runId: string; kind: 'site' | 'list' }>> {
  const rows = await db.query<{ workspace_id: string; run_id: string; kind: 'site' | 'list' }>(
    `select n.workspace_id::text as workspace_id, n.task_id as run_id, n.kind
       from (select distinct on (r.workspace_id) r.workspace_id, r.task_id, 'site' as kind
               from seo_audit_runs r
              where r.provider = 'spider' and r.status = 'done' and r.task_id is not null
                and r.source = 'app' and r.pages is null
              order by r.workspace_id, r.started_at desc) n
      where not exists (select 1 from page_type_runs p
                         where p.workspace_id = n.workspace_id and p.run_id = n.task_id
                           and (p.status = 'done'
                                or (p.status = 'failed' and p.finished_at > now() - make_interval(mins => $2))))
     union all
     select l.workspace_id::text, l.task_id, 'list'
       from seo_audit_runs l
      where l.provider = 'spider' and l.status = 'done' and l.source = 'list' and l.task_id is not null
        and exists (select 1 from page_type_crawl_asks a where a.workspace_id = l.workspace_id and a.run_id = l.task_id)
        and not exists (select 1 from page_type_runs p
                         where p.workspace_id = l.workspace_id and p.run_id = l.task_id
                           and (p.status = 'done'
                                or (p.status = 'failed' and p.finished_at > now() - make_interval(mins => $2))))
      order by 1, 3 desc
      limit $1`,
    [limit, RETRY_AFTER_MINUTES],
  );
  return rows.map((r) => ({ workspaceId: r.workspace_id, runId: r.run_id, kind: r.kind }));
}
