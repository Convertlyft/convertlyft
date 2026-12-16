import type { PgDriver } from './driver';
import { pricingV2On } from './pricing-v2';
import { rankMarketsDueOn } from './seo-rank-schedule';

/**
 * CVL-388 S1 (owner ruling 2026-10-17) and S35 (owner packaging brief 2026-10-20). The daily check stays at
 * depth 10 (pricing-v2.ts KEYWORD_SERP_DEPTH; daily on Pro, weekly on Free). A tracked search that check
 * last saw past 10 — or never saw — gets a check to depth 100 EVERY 14 DAYS, ON ITS OWN DAY: each search
 * has a fixed day in the 14-day cycle (a hash of the site, market and search), so a site's deep checks
 * spread evenly over the fortnight instead of all landing on one day. A deep check due on a day the
 * market's top 10 is not checked still runs (deepOnlyMarkets): a Free site is spread too.
 *
 * BACK-OFF: after two deep checks in a row that did not find it either, a search is checked deep every
 * 28 days, on the same day of its cycle (Appendix A: no new column; the last two depth-100 rows say it).
 *
 * CVL-446 #12 (owner decision A, 2026-10-23): under pricing v2 a market's deep checks in one 14-day cycle never pass
 * the plan's keyword allowance (cvl_account_allowances 'keywords', grants included), and a search whose newest
 * reading at either depth is in the top 10 is never read deep.
 */
export const DEEP_DEPTH = 100;
/** S35: "positions 11–100 checked every 2 weeks". */
export const DEEP_CYCLE_DAYS = 14;
/** S35: a search missed by two deep checks running is read half as often. */
export const DEEP_BACKOFF_DAYS = 28;

/** A search's fixed day in the cycle: FNV-1a over the site, market and search, so it never moves. */
export function deepSlot(workspaceId: string, locationCode: number, languageCode: string, device: string, keyword: string): number {
  let h = 0x811c9dc5;
  for (const c of `${workspaceId}|${locationCode}|${languageCode}|${device}|${keyword}`) {
    h ^= c.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % DEEP_CYCLE_DAYS;
}

/** Whole days since 1970-01-01 (UTC) of a YYYY-MM-DD run date. */
export const dayNumber = (runDate: string): number => Math.floor(Date.UTC(+runDate.slice(0, 4), +runDate.slice(5, 7) - 1, +runDate.slice(8, 10)) / 86_400_000);

/** Whether a search on `slot` is read deep on `runDate`: every 14 days, or every 28 once backed off. */
export function deepDueOn(slot: number, runDate: string, backedOff: boolean): boolean {
  const n = dayNumber(runDate);
  // slot < 14, so a backed-off search keeps its day of the cycle and is read every other cycle.
  return (backedOff ? n % DEEP_BACKOFF_DAYS : n % DEEP_CYCLE_DAYS) === slot;
}

/** The switch, and the rollback (Appendix D: "flag weekly pass off"). On with CVL_RANK_DEEP_PASS=1. */
export function deepPassOn(env: Record<string, string | undefined> = process.env): boolean {
  return env.CVL_RANK_DEEP_PASS === '1';
}
export const DAILY_DEPTH = 10;

/**
 * CVL-482 1.13 (owner Q16): THE RULE for a search CHECKED EVERY 4 WEEKS — two deep checks in a row (depth 100) did
 * not find it and no check has found it since. Only the MONTHLY_WINDOW_DAYS before the run date are read: a search
 * checked every 4 weeks has had 4 deep checks in it, and the read stays a range of idx_seo_rank_intents_ws_date.
 * apps/web/seo-rank-monthly.mjs is its plain-ESM copy for Rankings (the vendored web service cannot import .ts),
 * pinned equal to this by seo-spend-follows-movement.test.ts.
 * $1 workspace, $2 location, $3 language, $4 device, $5 the searches (any case), $6 the run date (null = today).
 */
export const MONTHLY_WINDOW_DAYS = 120;
export const MONTHLY_SQL = `
  with r as (
    select lower(keyword) as keyword, depth, status, run_date,
           row_number() over (partition by lower(keyword), depth order by run_date desc, created_at desc) as n
      from seo_rank_intents
     where workspace_id = $1 and run_date > coalesce($6::date, current_date) - ${MONTHLY_WINDOW_DAYS}
       and location_code = $2 and language_code = $3 and device = $4
       and lower(keyword) = any($5::text[]) and status in ('ranked', 'not_seen') and depth in (${DAILY_DEPTH}, ${DEEP_DEPTH})),
  missed as (
    select keyword, max(run_date) as last from r
     where depth = ${DEEP_DEPTH} and n <= 2 and status = 'not_seen'
     group by keyword having count(*) = 2)
  select m.keyword from missed m
   where not exists (select 1 from r x where x.keyword = m.keyword and x.status = 'ranked' and x.run_date >= m.last)`;

/** The market's searches checked every 4 weeks (lower-cased), as of `runDate` (null = today). */
export async function monthlyKeywords(
  db: PgDriver,
  m: { workspaceId: string; locationCode: number; languageCode: string; device: string; keywords: readonly string[]; runDate?: string | null },
): Promise<Set<string>> {
  if (!m.keywords.length) return new Set();
  const rows = await db.query<{ keyword: string }>(MONTHLY_SQL, [m.workspaceId, m.locationCode, m.languageCode, m.device, m.keywords.map((k) => k.toLowerCase()), m.runDate ?? null]);
  return new Set(rows.map((r) => r.keyword));
}

export interface DeepPassMarket {
  workspaceId: string;
  /** The run's date (YYYY-MM-DD), the tenant's calendar day. */
  runDate: string;
  locationCode: number;
  languageCode: string;
  device: string;
  keywords: readonly string[];
  /** Pricing v2: cap the cycle's deep checks at the plan's keyword allowance. Defaults to the switch. */
  v2?: boolean;
}

/** The searches of one market whose depth-100 check falls on this run date (their own day of the cycle). */
export async function deepPassKeywords(db: PgDriver, m: DeepPassMarket): Promise<string[]> {
  if (m.keywords.length === 0) return [];
  const rows = await db.query<{ keyword: string; backed_off: boolean; last_deep: string | null }>(
    `with k(keyword) as (select unnest($2::text[])),
          read as (
            select keyword, depth, status, position, run_date, created_at,
                   row_number() over (partition by keyword, depth order by run_date desc, created_at desc) as n,
                   row_number() over (partition by keyword order by run_date desc, depth desc, created_at desc) as newest
              from seo_rank_intents
             where workspace_id = $1 and location_code = $3 and language_code = $4 and device = $5
               and run_date <= $6::date and status in ('ranked', 'not_seen') and depth in (${DAILY_DEPTH}, ${DEEP_DEPTH}))
     select k.keyword,
            (select count(*) from read r where r.keyword = k.keyword and r.depth = ${DEEP_DEPTH} and r.n <= 2 and r.status = 'not_seen') >= 2 as backed_off,
            (select max(r.run_date)::text from read r where r.keyword = k.keyword and r.depth = ${DEEP_DEPTH}) as last_deep
       from k
      where coalesce((select r.status from read r where r.keyword = k.keyword and r.depth = ${DAILY_DEPTH} and r.n = 1), 'not_seen') = 'not_seen'
        -- #12: a deep check that found it in the top 10 since (same day: the deep check ran after) is not read deep.
        and not exists (select 1 from read r where r.keyword = k.keyword and r.newest = 1 and r.status = 'ranked' and r.position <= ${DAILY_DEPTH})`,
    [m.workspaceId, [...m.keywords], m.locationCode, m.languageCode, m.device, m.runDate],
  );
  const due = rows.filter((r) => deepDueOn(deepSlot(m.workspaceId, m.locationCode, m.languageCode, m.device, r.keyword), m.runDate, r.backed_off));
  if (due.length === 0 || !(m.v2 ?? pricingV2On())) return due.map((r) => r.keyword);
  // #12: this cycle's deep checks (the 13 days before today AND today, so a second attempt today sees the first's)
  // stay within the allowance. Any intent counts: it was bought or is being bought.
  const [cap] = await db.query<{ lim: number | null; used: number; today: string[] }>(
    `with deep as (select keyword, run_date from seo_rank_intents
                    where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4 and depth = ${DEEP_DEPTH}
                      and run_date <= $5::date and run_date > $5::date - ${DEEP_CYCLE_DAYS})
     select (select a.lim from workspaces w, public.cvl_account_allowances(w.billing_account_id) a
              where w.id = $1 and a.kind = 'keywords') as lim,
            (select count(distinct keyword)::int from deep) as used,
            coalesce((select array_agg(distinct keyword) from deep where run_date = $5::date), '{}') as today`,
    [m.workspaceId, m.locationCode, m.languageCode, m.device, m.runDate],
  );
  if (cap?.lim == null) return due.map((r) => r.keyword);
  const today = new Set(cap.today);
  // A search started deep today (an earlier attempt) is already counted: its intent is resumed, never bought twice.
  const again = due.filter((r) => today.has(r.keyword));
  // Longest without a deep reading first (never read first), so a cap that binds never skips the same searches each cycle.
  const fresh = due.filter((r) => !today.has(r.keyword))
    .sort((a, b) => (a.last_deep ?? '').localeCompare(b.last_deep ?? ''))
    .slice(0, Math.max(0, cap.lim - cap.used));
  return [...again, ...fresh].map((r) => r.keyword);
}

/**
 * CVL-482 1.13 (owner Q16): the searches a market's daily batch checks today — every tracked search except those
 * CHECKED EVERY 4 WEEKS (MONTHLY_SQL above: two deep checks in a row missed it, none found it since), which are checked only
 * on their own day of the 28-day back-off cycle (that day's deep pass reads them to 100 as well). A search that shows up
 * on that check is daily again the next day.
 */
export async function dailyKeywords(db: PgDriver, m: Omit<DeepPassMarket, 'v2'>): Promise<string[]> {
  const monthly = await monthlyKeywords(db, m);
  if (monthly.size === 0) return [...m.keywords];
  return m.keywords.filter((k) => !monthly.has(k.toLowerCase())
    || deepDueOn(deepSlot(m.workspaceId, m.locationCode, m.languageCode, m.device, k), m.runDate, true));
}

export interface DeepPassRun { workspace_id: string; run_date: string; id: string; attempt: number }
export interface DeepPassMarketTarget { targetDomain: string; keywords: readonly string[]; locationCode: number; languageCode: string; device: string }
type Batch = (db: PgDriver, opts: Record<string, unknown> & { depth: number; keywords: readonly string[] }) => Promise<{ status: string; ranked?: readonly unknown[]; notSeen?: readonly unknown[] }>;

/**
 * The depth-100 batch for one market's searches due today (their own day of the 14-day cycle). Null when
 * the pass is off or none is due. `batch` is the rank batch (dataforseo-rank-batch.ts runRankBatch): the same
 * spend gate, ceiling and intents, at depth 100 — the intent key carries the depth, so the two never
 * collide.
 */
export async function deepPass(
  db: PgDriver,
  run: DeepPassRun,
  market: DeepPassMarketTarget,
  { on, batch, sleep }: { on: boolean; batch: Batch; sleep?: (ms: number) => Promise<void> },
): Promise<{ status: string; keywords: number; ranked: number; notSeen: number } | null> {
  if (!on) return null;
  const keywords = await deepPassKeywords(db, {
    workspaceId: run.workspace_id, runDate: run.run_date, locationCode: market.locationCode,
    languageCode: market.languageCode, device: market.device, keywords: market.keywords,
  });
  if (keywords.length === 0) return null;
  const out = await batch(db, {
    workspaceId: run.workspace_id, runDate: run.run_date, runId: run.id, attempt: run.attempt,
    targetDomain: market.targetDomain, depth: DEEP_DEPTH, keywords,
    locationCode: market.locationCode, languageCode: market.languageCode, device: market.device, sleep,
  });
  return { status: out.status, keywords: keywords.length, ranked: out.ranked?.length ?? 0, notSeen: out.notSeen?.length ?? 0 };
}

/**
 * S35: the markets whose TOP 10 is not checked today but that have deep checks due today — a Free site
 * (top 10 on Mondays) and a daily one alike get their 2-weekly deep checks spread over the fortnight.
 * `due` are today's top-10 markets (rankMarketsDueOn), which get their deep checks after their own batch.
 */
export async function deepOnlyMarkets(
  db: PgDriver, workspaceId: string, runDate: string, due: readonly DeepPassMarketTarget[], v2?: boolean,
): Promise<DeepPassMarketTarget[]> {
  if (!deepPassOn()) return [];
  const key = (m: { locationCode: number; languageCode: string; device: string }) => `${m.locationCode}|${m.languageCode}|${m.device}`;
  const today = new Set(due.map(key));
  const out: DeepPassMarketTarget[] = [];
  for (const m of await rankMarketsDueOn(db, workspaceId, runDate, v2, { all: true })) {
    if (today.has(key(m))) continue;
    const keywords = await deepPassKeywords(db, { workspaceId, runDate, locationCode: m.locationCode, languageCode: m.languageCode, device: m.device, keywords: m.keywords, v2 });
    if (keywords.length > 0) out.push(m);
  }
  return out;
}

/**
 * S1-2 / S35: once today's deep checks have read past the top 10, the daily sentence's "we did not look
 * further" is false. This says what really happened: the top 10 today, and the searches whose day of the
 * 2-week cycle was today read to position 100.
 */
export function weeklySentence(daily: string, deep: { keywords: number; ranked: number; notSeen: number }): string {
  const unread = Math.max(0, deep.keywords - deep.ranked - deep.notSeen);
  const found = [
    `${deep.ranked} found in positions 11–100`,
    deep.notSeen > 0 ? `${deep.notSeen} not in the top 100` : '',
    unread > 0 ? `${unread} could not be read` : '',
  ].filter(Boolean).join(', ');
  return daily.replace(/(\d+) not seen in the top (\d+) — we did not look further\./, (_m, n, d) => {
    const all = Number(n) === deep.keywords;
    return `${n} not in the top ${d} today; ${all ? 'all were' : `${deep.keywords} of them were`} read to position 100 today: ${found}. ${DEEP_RHYTHM}`;
  });
}

/** S35: the rhythm, in the words /pricing uses. */
export const DEEP_RHYTHM = 'Positions 11–100 are checked every 2 weeks, a few searches each day (every 4 weeks for one missed twice running).';

/**
 * Pane 4 (owner's eyes, #1003): on a day without a deep check, "we did not look further" reads as
 * contradicting Rankings, which shows those searches' places from their last deep check. While the pass
 * is on, the clause says where their places come from.
 */
export function dailySentence(daily: string): string {
  return daily.replace(/(\d+) not seen in the top (\d+) — we did not look further\./,
    (_m, n, d) => `${n} not in the top ${d} today. ${DEEP_RHYTHM}`);
}
