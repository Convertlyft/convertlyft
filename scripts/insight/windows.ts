/**
 * One window of the weekly insight job's reads: the dashboard's own blobs, the
 * owner's funnels measured over it, the heatmap aggregate and the SEO digest.
 * Split out of `scripts/insight-cron.ts` (2026-10-12) with no change in
 * behaviour.
 */

import type { PgDriver } from '../../packages/db/src/driver';
import { ONE_ORDER_PAGE, STEPS_BEFORE, TRAIL_DAYS, elideToken, resultTrailOf, silenceOf, type ResultTrail, type TrailRow } from '../../packages/db/src/insight/result-trail';
import type { FunnelWindow, HeatmapWindow, RawWindow } from '../../packages/db/src/insight/signals';
import { compilerSteps } from '../../packages/db/src/funnel-main';
import {
  CONTACT_METHOD_EVENT,
  CONTACT_METHOD_WORDS,
  type ContactMethod,
  type FunnelStep,
  type WorkspaceFunnel,
} from '../../packages/db/src/funnels';
import type { PageTypeLookup } from '../../packages/db/src/insight/type-gate';
import { settledMeanings } from '../../packages/db/src/event-meaning-store';
// The stats service's own SQL, reused rather than reimplemented: the engine
// must see exactly what the dashboard sees, or a finding will cite a number
// the owner cannot find on any page.
// @ts-expect-error — plain ESM JavaScript, no types, deliberately shared.
import { ANALYTICS_SQL, SUMMARY_SQL } from '../../apps/web/live-sql.mjs';
// Typed by apps/web/explore-sql.d.mts.
import { PATHS_SQL, HEATMAP_SIGNAL_SQL, buildFunnelSql } from '../../apps/web/explore-sql.mjs';
import { FUNNEL_LIVE_MAX_PAGEVIEWS, FUNNEL_SIZE_SQL } from '../../apps/web/funnel-keys-sql.mjs';
// @ts-expect-error — same. The daily rollups' switch, shared with the dashboard (CVL_ROLLUP_READS).
import { driverSnapshot, readRolledUp, rollupReadOn } from '../../apps/web/rollup-read.mjs';
// Typed since 2026-08-25 by apps/web/seo-sql.d.mts — the declarations the MCP
// SEO tools needed cover this import too, so no expect-error here any more.
import { SEO_INSIGHT_SQL } from '../../apps/web/seo-sql.mjs';
import { SEO_INSIGHT_TRUTH_SQL } from './crawl-truth-sql';
import { isFlagOn } from '../../packages/db/src/runtime-flags';
import { SOURCES_RAW_SQL, SOURCES_SQL } from '../../apps/web/sources-sql.mjs';
import { TOP_PRODUCTS_SQL } from '../../apps/web/page-types-sql.mjs';
import { digestSeo, withCrawlRows, withIssuePages } from './seo-digest';
import { SESSION_COUNTS_SQL } from './session-counts';
import { REPORT_TZ, REPORT_ZONE_SQL, zoned } from '../../apps/web/report-tz-sql.mjs';

export const iso = (d: Date): string => d.toISOString().slice(0, 10);
export const shift = (day: string, days: number): string =>
  iso(new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000));

/** The last COMPLETE day before `now` — a partial today would make this week
 *  look worse than the one before it every single Monday. */
export const lastCompleteDay = (now: Date): string => iso(new Date(now.getTime() - 86_400_000));

const saidOnce = new Set<string>();
/**
 * CVL-463 item 27 (review of #2430): a mark read that fails is SAID, once a process, never swallowed: What to do then
 * counts as if nothing were marked, which is wrong, not neutral. Before 0333/0459 (42P01) is the one quiet case.
 * The cron reads as cvl_cron, which 0579 grants these columns.
 */
const noMarks = (what: string) => (error: unknown): [] => {
  if ((error as { code?: string } | null)?.code !== '42P01' && !saidOnce.has(what)) {
    saidOnce.add(what);
    console.error(`[insight] ${what} not read, so What to do counts as if none were marked:`, (error as Error)?.message ?? error);
  }
  return [];
};

/** CVL-444 S2: the SEO digest's blob; under seo_digest_audit_truth, Site audit's crawl, marked `truth`. */
export async function seoBlob(db: PgDriver, ws: string, from: string, to: string): Promise<Record<string, any> | null> {
  const raw = (await isFlagOn(db, 'seo_digest_audit_truth'))
    ? await blob(db, SEO_INSIGHT_TRUTH_SQL, [ws, from, to]).then((r) => (r ? { ...r, truth: true } : r))
    : await blob(db, SEO_INSIGHT_SQL, [ws, from, to]);
  if (!raw) return raw;
  // CVL-461 S13: the crawler's finding classes are read only under the one fix-first order (seo_shared_order).
  (raw as Record<string, any>).sharedOrder = await isFlagOn(db, 'seo_shared_order');
  // CVL-461 S29: the pages the owner marked Not a problem (0459), and whether the page reader's pre-mark is on
  // (seo_noindex_premark), so What to do counts a finding as Site audit, the dashboard and the MCP do. Those doors
  // apply neither on a workspace with no page types (seo-audit-issue-types.mjs issueTypesFor), so neither does this.
  // CVL-463 item 27: findings the owner marked on purpose (0333), which Site audit lists apart and never counts. Site-wide,
  // so read whether or not page types are in use (auditView applies it unconditionally); before 0333: none.
  const onPurpose = await db.query<{ issue_id: string }>(
    'select issue_id from seo_issue_on_purpose where workspace_id = $1 order by issue_id', [ws]).then((r) => r.map((x) => x.issue_id)).catch(noMarks('findings marked on purpose'));
  const inUse = await db.query<{ in_use: boolean }>(
    'select exists (select 1 from page_types where workspace_id = $1) as in_use', [ws]).then((r) => Boolean(r[0]?.in_use)).catch(() => false);
  if (!inUse) return { ...raw, onPurpose, notAProblem: {}, premark: false };
  const marks = await db.query<{ issue_id: string; page_url: string }>(
    'select issue_id, page_url from seo_issue_not_a_problem_pages where workspace_id = $1', [ws]).catch(noMarks('pages marked not a problem'));
  const notAProblem: Record<string, string[]> = {};
  for (const m of marks) (notAProblem[m.issue_id] ??= []).push(m.page_url);
  return { ...raw, onPurpose, notAProblem, premark: await isFlagOn(db, 'seo_noindex_premark') };
}

/**
 * CVL-846 S9: a read that fails says which read it was (`err.step`), so a site the weekly run skips on a timeout names
 * the statement in its skip reason (insight-cron skipReason). The message is left as the database wrote it, so the
 * error's platform_errors fingerprint does not move.
 */
export function named<T>(step: string, read: Promise<T>): Promise<T> {
  return read.catch((err: unknown) => {
    if (err instanceof Error && !(err as Error & { step?: string }).step) (err as Error & { step?: string }).step = step;
    throw err;
  });
}

/**
 * `rollup` names the dashboard read `sql` is: with CVL_ROLLUP_READS naming it, the job reads
 * through the same switch the dashboard does (apps/web/rollup-read.mjs) — the daily rollups
 * when the site's are ready, `sql` itself otherwise. Unset, exactly `sql`.
 * K2: $1 is the workspace, and its report zone (0323) goes into the statement (report-tz-sql.mjs).
 */
export async function blob(db: PgDriver, sql: string, params: unknown[], rollup?: string): Promise<Record<string, any> | null> {
  const rolled = Boolean(rollup && rollupReadOn(rollup));
  const zone = rolled || sql.includes(REPORT_TZ)
    ? ((await db.query<{ tz: string }>(REPORT_ZONE_SQL, [params[0]]))[0]?.tz ?? 'UTC')
    : undefined;
  const rows: Array<{ blob: Record<string, any> }> = rolled
    ? [await readRolledUp(driverSnapshot(db), rollup!, params, zone)]
    : await db.query<{ blob: Record<string, any> }>(zone ? zoned(sql, zone) : sql, params);
  return rows[0]?.blob ?? (rows[0] as unknown as Record<string, any>) ?? null;
}

// ------------------------------------------------------------------ funnels ---

/**
 * WHICH FUNNELS THE WEEKLY REVIEW IS ALLOWED TO WATCH.
 *
 * `funnels.ts` stores two things under one word and only one of them is a
 * conversion path:
 *
 *   * `kind = 'steps'` — a named, ordered funnel the owner (or a suggestion)
 *     authored, measured by `buildFunnelSql`. THIS is what an anomaly alert is
 *     for. YES.
 *   * `kind = 'stage_model'` — NO. That funnel is the workspace's INGEST
 *     CLASSIFIER (`event_mappings` -> `stages` -> `events.stage_id`). A move in
 *     it means event ATTRIBUTION changed, which is a measurement-integrity
 *     finding — playbook Family A — and Family A exists to SUPPRESS the
 *     families that depend on it. Filing it as a funnel warning would put a
 *     measurement defect into the ranked fix list wearing conversion advice,
 *     where it can be scored, muted and ignored like one.
 *   * `source = 'suggested'` — NO. A suggestion no person has adopted is a
 *     `modelled` object, and `funnel.anomaly` declares `evidenceClass:
 *     'measured'`. One label per number, in the same sentence as the claim; a
 *     measured-labelled anomaly about a modelled funnel breaks that. `seed` and
 *     `owner` are both real.
 *
 * The last gate is not a policy but a fact about the measurer: `buildFunnelSql`
 * throws outside 1..6 steps, and a rung needs two. A funnel it would refuse is
 * not a funnel we can watch, and finding that out by catching a throw per
 * workspace per week is worse than asking first.
 */
export function watchableFunnels(funnels: WorkspaceFunnel[]): WorkspaceFunnel[] {
  return funnels.filter(
    (f) =>
      f.kind === 'steps' &&
      f.source !== 'suggested' &&
      f.steps.length >= 2 &&
      f.steps.length <= 6,
  );
}

/** What to call a step in a sentence shown to a non-technical owner.
 *  `add_to_cart` is the tracker's vocabulary, not theirs. */
export function stepLabel(step: FunnelStep): string {
  // PT16: a contact step narrowed to one way of getting in touch is named for
  // it ("WhatsApp tap"), never as the raw key and value.
  const words = step.eventKey === CONTACT_METHOD_EVENT && step.method
    ? CONTACT_METHOD_WORDS[step.method as ContactMethod]
    : undefined;
  // CVL-388 S16: a page group and a step counting more than one event, in words.
  if (step.pageType) return `${step.pageType.replace(/_/g, ' ')} page`;
  const event = words
    ? `${words} tap`
    : [step.eventKey, ...(step.orEventKeys ?? [])].map((k) => k.replace(/_/g, ' ')).join(' or ');
  return step.pathContains ? `${event} on ${step.pathContains}` : event;
}

/**
 * Measure each watchable funnel over one window.
 *
 * One `buildFunnelSql` per funnel — an N+1 against our own Postgres, on a
 * WEEKLY cron. A handful of workspaces with one to three funnels each is tens
 * of queries a week; the N+1s worth avoiding in this product are the metered
 * DataForSEO ones, and this is not one of those.
 *
 * A funnel whose SQL cannot be built is SKIPPED, not defaulted to zero: a
 * funnel we failed to measure and a funnel nobody reached are different facts,
 * and emitting the second when the first is true would invent a 100% drop.
 */
export async function funnelWindows(
  db: PgDriver,
  ws: string,
  from: string,
  to: string,
  funnels: WorkspaceFunnel[],
): Promise<FunnelWindow[]> {
  const out: FunnelWindow[] = [];
  // CVL-388 S16: a site too big to count live (the Funnels page's own budget) is not counted here either:
  // [removed when published: a note that named a real site or a private business detail]
  if (funnels.length > 0) {
    const [size] = await db.query<{ win: string | number }>(FUNNEL_SIZE_SQL, [ws, from, to, to]);
    if (Number(size?.win ?? 0) > FUNNEL_LIVE_MAX_PAGEVIEWS) return out;
  }
  for (const f of funnels) {
    let built: { sql: string; stepParams: unknown[] };
    try {
      built = buildFunnelSql(
        compilerSteps(f.steps),
        null,
      );
    } catch {
      continue;
    }
    const measured = await blob(db, built.sql, [ws, from, to, ...built.stepParams]);
    const counts: unknown[] = measured?.steps ?? [];
    // `buildFunnelSql` returns one count per step, in step order, each a count
    // of DISTINCT VISITORS who reached it after the step before it.
    out.push({
      id: f.id,
      name: f.name,
      steps: f.steps.map((s, i) => ({
        id: s.id,
        label: stepLabel(s),
        visitors: Number(counts[i] ?? 0),
        definitionUpdatedAt: s.definitionUpdatedAt,
        // #6: the page the funnel ends on, for the expected-exit filter.
        pathContains: s.pathContains,
      })),
    });
  }
  return out;
}

/** Pages the heatmap aggregate will describe in one run. `HEATMAP_SIGNAL_SQL`
 *  is bounded to this many pages and ten element labels each, which is what
 *  makes it one query instead of the N x 2 per-page-per-device calls the old
 *  reader would have needed. */
const HEATMAP_PAGE_CAP = 25;

/**
 * The heatmap aggregate — ONE read per workspace, not one per window.
 *
 * It is a `since` query rather than a bounded range, and the rules that read it
 * do not compare windows: `cro.cold-cta` asks what attention landed on, which
 * is a fact about the page as it stands. Fetching it twice would cost a second
 * query to produce a number no rule reads. It is attached to the current window
 * only, so the prior window carries no heatmap and nothing can accidentally
 * grow a week-on-week claim out of it.
 */
export async function heatmapWindow(db: PgDriver, ws: string, since: string): Promise<HeatmapWindow | null> {
  const blobbed = await named('heatmap', blob(db, HEATMAP_SIGNAL_SQL, [ws, `${since}T00:00:00Z`, HEATMAP_PAGE_CAP]));
  const pages = blobbed?.pages;
  return Array.isArray(pages) ? { pages } : null;
}

/**
 * The events that count as a conversion here: those mapped to the stage
 * model's `purchase` stage, which is what sets `sessions.converted`. Same
 * stage `cvl_kpi` counts against (apps/mcp-server/lib/tools/data.ts,
 * `purchaseStage`), and `kind = 'stage_model'` for the same reason it gives
 * there: only the stage model classifies events.
 */
/**
 * S14: the site's daily results and the steps before them, over TRAIL_DAYS up to `to` (rollup_daily_events, one
 * row per day and event key — never the raw events). Null when nothing counts as a result here.
 */
export async function resultTrail(db: PgDriver, ws: string, to: string, resultKeys: string[]): Promise<ResultTrail | null> {
  if (resultKeys.length === 0) return null;
  const keys = [...new Set([...resultKeys, ...STEPS_BEFORE.flatMap((f) => f.steps)])];
  const rows = await db.query<TrailRow>(
    `select to_char(day, 'YYYY-MM-DD') as day, event_key, sessions::int as sessions, events::int as events from rollup_daily_events
      where workspace_id = $1 and event_key = any($2::text[]) and day > $3::date - $4::int and day <= $3::date
        -- Closed UTC days only: today is still arriving, and a result that lands late must not read as a stop.
        and day < (now() at time zone 'UTC')::date`,
    [ws, keys, to.slice(0, 10), TRAIL_DAYS],
  );
  const trail = resultTrailOf(rows, resultKeys);
  if (!trail) return null;
  // Where the last result was recorded (one day of this site's events, the last one), and visits to that page
  // since: the page the fix goes on. Read only when the silence fires: a healthy site pays nothing for it.
  if (!silenceOf(trail)) return trail;
  const [last] = await db.query<{ path: string | null }>(
    `select path from events_v2
      where workspace_id = $1 and event_key = any($2::text[]) and not coalesce(is_internal, false)
        and received_at >= $3::date and received_at < $3::date + 1
      order by received_at desc limit 1`,
    [ws, trail.resultKeys, trail.lastResultDay],
  );
  if (!last?.path) return { ...trail, lastResultPath: null, pathVisitsSince: null };
  // An order's own page (a token in the path): shown elided, and no visit count, which would always read 0.
  if (ONE_ORDER_PAGE.test(last.path)) return { ...trail, lastResultPath: elideToken(last.path), pathVisitsSince: null };
  const [since] = await db.query<{ visits: number }>(
    `select coalesce(sum(sessions), 0)::int as visits from rollup_daily_paths
      where workspace_id = $1 and path = $2 and day > $3::date and day <= $4::date`,
    [ws, last.path, trail.lastResultDay, to.slice(0, 10)],
  );
  return { ...trail, lastResultPath: last.path, pathVisitsSince: since?.visits ?? 0 };
}

export async function conversionEventKeys(db: PgDriver, ws: string): Promise<string[]> {
  const rows = await db.query<{ event_key: string }>(
    `select distinct m.event_key from event_mappings m
       join stages s on s.id = m.stage_id
       join funnels f on f.id = s.funnel_id
      where m.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase'
      order by m.event_key`,
    [ws],
  );
  return rows.map((r) => r.event_key);
}

/**
 * CVL-1042: the keys the result trail counts. It counts by key (rollup_daily_events), so a key on the purchase step
 * BY A RULE (a page view only on one page) is left out: by key it would count every page view as a result.
 */
export async function resultEventKeys(db: PgDriver, ws: string): Promise<string[]> {
  const rows = await db.query<{ event_key: string }>(
    `select distinct m.event_key from event_mappings m
       join stages s on s.id = m.stage_id
       join funnels f on f.id = s.funnel_id
      where m.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase' and m.rule is null
      order by m.event_key`,
    [ws],
  );
  return rows.map((r) => r.event_key);
}

/** #3: crawl problems already listed and still open, so the top-8 cap keeps
 *  them listed while the crawl still finds them. */
export async function openDefects(db: PgDriver, ws: string): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `select substr(stable_key, length('seo:defect:') + 1) as id from insights
      where workspace_id = $1 and stable_key like 'seo:defect:%' and status in ('open', 'acted', 'regressed')`,
    [ws],
  );
  return rows.map((r) => r.id);
}

const withOpen = (raw: Record<string, any> | null, open: string[]) => (raw ? { ...raw, openDefects: open } : raw);

export async function windowFor(
  db: PgDriver,
  ws: string,
  from: string,
  to: string,
  funnels: WorkspaceFunnel[],
  /** `seo: false` skips the crawl digest — the 28-day level window needs no
   *  second crawler read, because every SEO rule is a fact read this week.
   *  `sessionCounts: false` skips the distinct-session read (tiers off: no
   *  rule reads it). */
  opts: { seo?: boolean; sessionCounts?: boolean; pageTypes?: PageTypeLookup; crawlDay?: boolean } = {},
): Promise<RawWindow> {
  const seoOf = async (raw: Record<string, any> | null) =>
    digestSeo(await withIssuePages(ws, await withCrawlRows(ws, withOpen(raw, await openDefects(db, ws))), process.env, to, opts.pageTypes), opts.pageTypes);
  // CVA-219 (CVL-863): a crawl day reads the crawl and the week's visits (the SEO findings rank by them), nothing else:
  // its run fires only the SEO rules (run-workspace.ts crawlDayRulesOff), and every other finding waits for Monday.
  if (opts.crawlDay) {
    const [analytics, seoRaw] = await Promise.all([
      named('analytics', blob(db, ANALYTICS_SQL, [ws, from, to], 'analytics')),
      named('seo', seoBlob(db, ws, from, to)),
    ]);
    return { from, to, analytics, seo: await seoOf(seoRaw), valuePerConversion: null, currency: null };
  }
  const [analytics, summary, paths, mappings, seoRaw, conversionKeys, sessionCounts, sources, products] = await Promise.all([
    named('analytics', blob(db, ANALYTICS_SQL, [ws, from, to], 'analytics')),
    // SUMMARY_SQL's $2/$3 are the CALLER, because the blob embeds the tenant
    // roster. This cron is not a person and reads no roster (it loops over
    // workspaces itself), so it asks for none: no user id, not the owner. The
    // rest of the blob — the numbers every rule here reads — is unaffected.
    // $4/$5 are the window it reads, in the same inclusive report-zone days (K2) as
    // the $2/$3 the blobs beside it take, so it is passed the same from/to.
    // Not summaryWindow(): that is /summary's ?from/?to boundary, and it clamps
    // the end to today, so a --to past today would read a different window here
    // than ANALYTICS_SQL does (or throw, when the whole week is in the future).
    named('summary', blob(db, SUMMARY_SQL, [ws, null, false, from, to], 'summary')),
    named('paths', blob(db, PATHS_SQL, [ws, from, to], 'paths')),
    named('event_mappings', db.query<{ event_key: string }>('select distinct event_key from event_mappings where workspace_id = $1', [ws])),
    // CVL-444 S2: seo_digest_audit_truth reads the crawl Site audit shows, and marks the blob `truth`.
    opts.seo === false ? Promise.resolve(null) : named('seo', seoBlob(db, ws, from, to)),
    named('conversion_keys', conversionEventKeys(db, ws)),
    // #4: distinct sessions per friction row and per error message.
    opts.sessionCounts === false ? Promise.resolve(null) : named('session_counts', blob(db, SESSION_COUNTS_SQL, [ws, from, to])),
    // CVL-388 S14: Traffic › Sources (visits and results per source and landing page; its own rollup/raw split), the
    // read rules 1, 5 and 6 compare a page with its own source on.
    // Rollup reads off (CVL_ROLLUP_READS without analytics) reads it raw throughout, as the blobs beside it.
    named('sources', blob(db, rollupReadOn('analytics') ? SOURCES_SQL : SOURCES_RAW_SQL, [ws, from, to])),
    // CVL-388 S14: product pages with their add-to-cart visits (cro.product-short); the /top-products read, trusted pages only.
    // Its page views come from the daily rollup, so with rollup reads off it is not read (that rule stays silent).
    rollupReadOn('analytics') ? named('products', blob(db, TOP_PRODUCTS_SQL, [ws, 'product', from, to])) : Promise.resolve(null),
  ]);
  const funnelCounts = await named('funnels', funnelWindows(db, ws, from, to, funnels));
  const trail = await named('result_trail', resultTrail(db, ws, to, await named('result_keys', resultEventKeys(db, ws))));
  // PT26: what the site's own events mean (settled ones), for the unmapped-conversion warning.
  const eventMeanings = await named('event_meanings', settledMeanings(db, ws));
  return {
    from,
    to,
    analytics,
    summary,
    paths,
    seo: opts.seo === false ? null : await seoOf(seoRaw),
    sessionCounts: (sessionCounts ?? null) as RawWindow['sessionCounts'],
    funnels: funnelCounts,
    mappedEventKeys: mappings.map((m) => m.event_key),
    conversionEventKeys: conversionKeys,
    eventMeanings,
    resultTrail: trail,
    sources: (sources ?? null) as RawWindow['sources'],
    products: (products ?? null) as RawWindow['products'],
    // No workspace has told us what a conversion is worth yet, so impact stays
    // in people. The day one does, it arrives here and nowhere else.
    valuePerConversion: null,
    currency: null,
  };
}
