/**
 * One workspace's weekly pass: signals, engine, verify, persist, learn, and the
 * SEO cycle's drafting step. Split out of `scripts/insight-cron.ts`
 * (2026-10-12); #4 (Task 8) reads its windows by `INSIGHT_TIERS` (tiered.ts).
 */

import type { PgDriver } from '../../packages/db/src/driver';
import { cycleItemsFromGroups, draftSeoFixes } from '../../packages/db/src/seo-cycle';
import { seoCaps } from '../../packages/db/src/plans';
import { getWorkspacePlan } from '../../packages/db/src/workspace-plan';
import { listFunnels } from '../../packages/db/src/funnels';
import { runEngine, type EngineOutput, type TiersMode } from '../../packages/db/src/insight/engine';
import { setFor, tiersModeOf } from '../../packages/db/src/insight/strength';
import { RULES } from '../../packages/db/src/insight/rules';
import { crawlKeepOpen } from '../../packages/db/src/insight/rules-seo-crawl';
import { admitAll, type ExternalCandidateDoc } from '../../packages/db/src/insight/external';
import type { Calibration } from '../../packages/db/src/insight/types';
import type { Prior } from '../../packages/db/src/insight/engine';
import {
  learn,
  loadCalibration,
  loadPriors,
  persistRun,
  readMetric,
  verifyDue,
} from '../../packages/db/src/insight/store';
import { typeIndex } from '../../packages/db/src/page-types/store';
import { readSiteType } from '../../packages/db/src/page-types/site-type';
import type { PageTypeLookup } from '../../packages/db/src/insight/type-gate';
import { watchableFunnels } from './windows';
import { compareRuns, readWindows, type Windows } from './tiered';
import { doLineStep } from './do-line-step';
import { workedDue } from '../../packages/db/src/todos-worked';
import { isFlagOn } from '../../packages/db/src/runtime-flags';
import { signal } from '../../packages/db/src/insight/signals';
import { visitsAffected } from './visits-affected';

export interface RunResult {
  issued: number;
  suppressed: number;
  verified: number;
  /** `--dry-run --json`: the old-vs-new comparison for this workspace. */
  report?: ReturnType<typeof compareRuns> & { mode: TiersMode; from: string; to: string };
}

/** One engine pass over the windows `mode` reads. Lane-reader candidates are
 *  admitted afresh per pass: the engine marks candidates in place, and a
 *  comparison must not let one pass's marks leak into the other. */
/** CVA-219 (CVL-863): a crawl day fires the SEO rules only (a crawl changes no other fact); every other rule is off for
 *  it, with the ones the owner switched off (default INSIGHT_RULES_OFF, as fire.ts reads it). */
export function crawlDayRulesOff(off?: readonly string[]): string[] {
  const owner = off ?? (process.env.INSIGHT_RULES_OFF ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return [...new Set([...owner, ...RULES.filter((r) => r.surface !== 'seo').map((r) => r.id)])];
}

function pass(
  mode: TiersMode,
  w: Windows,
  ctx: { calibration: Calibration; priors: Record<string, Prior>; candidateDocs: ExternalCandidateDoc[]; pageTypes: PageTypeLookup; rulesOff?: readonly string[] },
): EngineOutput {
  const { admitted, refused } = admitAll(ctx.candidateDocs);
  const out =
    mode === 'on'
      ? runEngine({
          set: w.tiered!.set,
          windows: { level: w.tiered!.level, change: w.tiered!.set },
          tiers: 'on',
          calibration: ctx.calibration,
          priors: ctx.priors,
          external: admitted,
          pageTypes: ctx.pageTypes,
          rulesOff: ctx.rulesOff,
        })
      : runEngine({ set: w.old!, tiers: mode, calibration: ctx.calibration, priors: ctx.priors, external: admitted, pageTypes: ctx.pageTypes, rulesOff: ctx.rulesOff });
  out.suppressed.push(...refused);
  return out;
}

/** The workspace's page types. A store that cannot be read (0311 not applied yet) is an empty one:
 *  then nothing is hidden by a page's type, which is the safe side of the gate. */
async function pageTypesOf(db: PgDriver, ws: string): Promise<PageTypeLookup> {
  try {
    return await typeIndex(db, ws);
  } catch (err) {
    console.error(`[insights] ${ws}: page types could not be read (${(err as Error)?.message ?? 'no answer'}); no finding is hidden by a page's type this run`);
    return new Map();
  }
}

/** CVL-444 S4: a crawl day also re-reads its crawl findings (updates them, resolves what the crawl no longer finds)
 *  while this is on; off, a crawl day only adds the new ones (CVL-530) and Monday's run moves the rest. */
export const CRAWL_REREAD_FLAG = 'seo_todos_on_crawl';
/** Every rule whose finding is read from the crawl: rules-seo-crawl.ts, rules-seo.ts's structured-data rule, and
 *  the legacy rule that wrote the same keys (crawlKeepOpen names it too). */
export const CRAWL_RULES: readonly string[] = [
  'seo.crawl-problem', 'seo.crawl-more', 'seo.crawl-stale', 'seo.no-structured-data', 'seo.issue-on-earning-page',
];

/** The crawl rules whose rows list pages (crawlKeepOpen's `listed`): what a partly walled crawl may not have re-read. */
const CRAWL_LISTED_RULES = ['seo.crawl-problem', 'seo.crawl-more', 'seo.issue-on-earning-page'];

/**
 * What the site's newest crawl (lastCrawl's rules: done, not a list re-check, not a free scan) really read:
 * 'none' — no page read (documents 0), a failed or expired login, or every page a bot wall or a rate limit answered;
 * 'partial' — some pages walled or limited (summary.notAssessed); 'full' otherwise. Unreadable: 'none'.
 * No document count (a DataForSEO-era or pre-native-1 crawl, or a crawler that sent none) reads as before: 'full',
 * or 'partial' when it says some pages were walled.
 * CVL-554: `walled` counts rows of any kind (a bodyless 429 too) and `documents` only pages whose body was read, so
 * walled >= documents does not prove every page read was walled; `readPage`, the digest seeing a row of THIS crawl with
 * a body and no wall, disproves it. Without that sight it reads 'none', the side that resolves nothing.
 */
export async function crawlReadOf(db: PgDriver, ws: string, taskId?: string | null, readPage = false): Promise<'none' | 'partial' | 'full'> {
  // CVL-550: the crawl the findings came from (SEO_INSIGHT_SQL picks by started_at and keeps a claimed free scan);
  // the newest done site crawl only when the digest did not name one.
  const [c] = await db.query<{ documents: number | null; walled: number | null; login: string | null }>(
    `select (summary ->> 'documents')::int as documents,
            coalesce((summary #>> '{notAssessed,botProtection}')::int, 0) + coalesce((summary #>> '{notAssessed,rateLimit}')::int, 0) as walled,
            summary #>> '{login,state}' as login
       from seo_audit_runs
      where workspace_id = $1 and status = 'done' and ${taskId ? 'task_id = $2' : "coalesce(source, 'app') not in ('list', 'free-scan')"}
      order by finished_at desc nulls last limit 1`, taskId ? [ws, taskId] : [ws]).catch(() => []);
  const walled = Number(c?.walled ?? 0);
  if (!c || c.login === 'failed' || c.login === 'expired') return 'none';
  if (c.documents == null) return walled > 0 ? 'partial' : 'full';
  if (!(c.documents > 0) || (walled >= c.documents && !(taskId && readPage))) return 'none';
  return walled > 0 ? 'partial' : 'full';
}

/**
 * CVL-549: what a partly walled crawl keeps open: only the open findings that list a page the wall answered (by the
 * paths each stored as its Pages line); every listing rule when the crawl's rows do not name the walled pages.
 * A finding stores its first 5 pages; one walled among the rest it did not list resolves like any other.
 */
async function partialHold(db: PgDriver, ws: string, walled: string[] | null | undefined): Promise<{ rules: string[]; keys: string[] }> {
  if (!walled) return { rules: CRAWL_LISTED_RULES, keys: [] };
  const hit = new Set(walled);
  const open = await db.query<{ stable_key: string; evidence: Array<{ name: string; value: unknown }> | null }>(
    `select stable_key, evidence from insights where workspace_id = $1 and status in ('open', 'acted', 'regressed') and rule_id = any($2::text[])`,
    [ws, CRAWL_LISTED_RULES]);
  const listed = (e: Array<{ name: string; value: unknown }> | null) =>
    String((e ?? []).find((x) => x?.name === 'Pages')?.value ?? '').replace(/ and [\d,]+ more$/, '').split(' · ').filter(Boolean);
  return { rules: [], keys: open.filter((r) => listed(r.evidence).some((p) => hit.has(p))).map((r) => r.stable_key) };
}

export async function runWorkspace(
  db: PgDriver,
  ws: string,
  to: string,
  opts: {
    dryRun?: boolean;
    /** With `dryRun`: compute BOTH paths and return the comparison instead of printing. */
    json?: boolean;
    now?: Date;
    candidateDocs?: ExternalCandidateDoc[];
    /** Defaults to `INSIGHT_TIERS` (on unless it says off or shadow). */
    tiers?: TiersMode;
    /** CVL-530: the Do-line step (default doLineStep, its keys from the environment); a test stubs its vendors. */
    doLine?: (db: PgDriver, ws: string) => Promise<unknown>;
    /** CVL-530: 'after_crawl' is a crawl-day run (scripts/insight/after-crawl.ts): it writes the new findings only
     *  (persistRun's run_kind 'after_crawl') and judges, learns, words and drafts nothing — Monday's run does. */
    kind?: 'weekly' | 'after_crawl';
    /** CVL-530: the rules switched off (default INSIGHT_RULES_OFF); the after-crawl check passes Monday's. */
    rulesOff?: readonly string[];
  } = {},
): Promise<RunResult> {
  const now = opts.now ?? new Date();
  const mode = opts.tiers ?? tiersModeOf(process.env.INSIGHT_TIERS);
  const compare = Boolean(opts.dryRun && opts.json);

  // Fetched ONCE and measured per window: which funnels exist is not a
  // property of the window, and re-reading them per window would let the
  // windows disagree about the funnel list if the owner edited one mid-run.
  const funnels = watchableFunnels(await listFunnels(db, ws));
  // PT13: the page types, read ONCE for the whole run (every window and the crawl digest judge
  // pages by the same store). Only a trusted type may hide a finding (type-gate.ts).
  const pageTypes = await pageTypesOf(db, ws);
  // [removed when published: a note that named a real site or a private business detail]
  // what ran past its 90 s per-site deadline (SESSION_COUNTS alone took 44.7 s), and a crawl day only adds findings:
  // without them a friction or error finding is an early signal at most (sessionsOf), and cro.cold-cta waits for Monday.
  const crawlRun = opts.kind === 'after_crawl';
  const w = await readWindows(db, ws, to, funnels, {
    old: mode !== 'on' || compare,
    tiered: mode === 'on' || compare,
    sessions: (mode !== 'off' || compare) && !crawlRun,
    heatmap: !crawlRun,
    crawlDay: crawlRun,
  }, pageTypes);
  // Owner words: every finding names the site's own result (a way to buy / to contact you). A type that
  // cannot be read is no type: the findings use the unknown type's words.
  const siteType = (await readSiteType(db, ws).catch(() => null))?.type ?? null;
  for (const s of [w.old, w.tiered?.set, w.tiered?.level]) if (s) s.siteType = siteType;
  const { from } = w;
  // The week every fact, presence check, verdict and threshold reads.
  const set = mode === 'on' ? w.tiered!.set : w.old!;

  const calibration = await loadCalibration(db, ws);
  const priors = await loadPriors(db, ws);
  const ctx = { calibration, priors, candidateDocs: opts.candidateDocs ?? [], pageTypes, rulesOff: crawlRun ? crawlDayRulesOff(opts.rulesOff) : opts.rulesOff };
  const crawlDay = opts.kind === 'after_crawl';
  const { insights, suppressed: held, absentSurfaces, mutedLevels, notCounted } = pass(mode, w, ctx);
  // CVA-219: a crawl day keeps only the SEO rules' holds; the rules it did not run are not "switched off".
  const seoRule = new Set(RULES.filter((r) => r.surface === 'seo').map((r) => r.id));
  const suppressed = crawlRun ? held.filter((h) => seoRule.has(h.ruleId)) : held;

  if (compare) {
    const report = compareRuns(pass(mode === 'on' ? 'off' : mode, w, ctx), pass('on', w, ctx));
    return { issued: insights.length, suppressed: suppressed.length, verified: 0, report: { mode, from, to, ...report } };
  }

  if (opts.dryRun) {
    for (const i of insights) {
      console.log(
        `  #${String(i.rank).padStart(2)} [${i.severity.padEnd(6)}] ${i.surface.padEnd(9)} ${i.score.toFixed(2).padStart(6)}  ${i.title}`,
      );
      console.log(`        ${i.body}`);
      if (i.fix) console.log(`        fix: ${i.fix}`);
    }
    return { issued: insights.length, suppressed: suppressed.length, verified: 0 };
  }


  const claimOf = new Map(RULES.map((r) => [r.id, r.claimType] as const));
  const windowOf = (ruleId: string) =>
    mode === 'on'
      ? setFor({ claimType: claimOf.get(ruleId) ?? 'fact' }, set, { level: w.tiered!.level, change: w.tiered!.set })
      : set;

  // Verify first: the verdict belongs to the baseline the finding carried in,
  // and persistRun re-arms predictions.
  // CVL-530: a crawl-day run judges no prediction and moves no Worked reading: Monday's run does, on its week.
  const verified = crawlDay ? [] : await verifyDue(db, ws, set, now);
  // CVL-388 S13b: Worked, before persistRun moves a finding's last reading (todos-worked.ts reads it as "before").
  if (!crawlDay) await workedDue(db, ws, (metric, ruleId) => readMetric(windowOf(ruleId), metric), (ruleId) => {
    const s = windowOf(ruleId);
    return { from: s.windowFrom, to: s.windowTo, days: s.days };
  }, now);
  // CVL-388 S11: the early-signal rule needs how long this site has had data (first rollup hour,
  // read through its (workspace_id, hour) index; no events scan).
  // CVL-913: the first FINITE hour. A site with heatmap data keeps its all-time 'heatmap_all' row at hour '-infinity'
  // (0322), and Date.parse('-infinity') is NaN: dataDays was NaN and firstDay threw "Invalid time value" for the site.
  // `hour` is a UTC wall clock with no zone, so it is read as UTC, not in the process's timezone.
  const [first] = await db.query<{ at: string | null }>(
    `select to_char(min(hour), 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as at from rollup_hour where workspace_id = $1 and hour > '-infinity'::timestamp`, [ws]);
  const firstMs = first?.at ? Date.parse(first.at) : Number.NaN;
  const dataDays = Number.isFinite(firstMs) ? Math.floor((now.getTime() - firstMs) / 86_400_000) : 0;
  // CVL-846 S20: the site's first UTC day, so a finding's days never reach back before it (persistRun firstDay).
  const firstDay = Number.isFinite(firstMs) ? new Date(firstMs).toISOString().slice(0, 10) : undefined;
  // CVL-549: Monday's run resolves crawl findings only from a crawl that really read the site, as a crawl day's re-read
  // does (crawlReadOf): no page read, a failed or expired login, or a wall on every page keeps every crawl rule open; a
  // wall on some pages keeps open the problems that listed one of them. A crawl day only adds, so it needs no hold.
  // CVL-555: nor does either run write anything from a crawl that read nothing: not a count, not a new finding, not a
  // roll-up that would settle one. They wait for a crawl that read the site, as the crawl day's re-read below does.
  // The crawl's age is still true of it (seo.crawl-stale), and a rule switched off is still off (its muted hold is
  // what the next crawl day reads back, after-crawl.ts weeklySettings): only the holds that settle a finding go.
  const crawlRead = await crawlReadOf(db, ws, w.seo?.crawlTaskId, w.seo?.crawlReadPage);
  const fromUnread = (r: { ruleId: string }) => crawlRead === 'none' && CRAWL_RULES.includes(r.ruleId) && r.ruleId !== 'seo.crawl-stale';
  const written = insights.filter((i) => !fromUnread(i));
  const weeklyHold = !crawlDay && crawlRead === 'partial' ? await partialHold(db, ws, w.seo?.crawlWalled) : { rules: [], keys: [] };
  // CVL-889 S9: each finding's visits affected, over the window its rule fired on (To do is ordered by it).
  // The crawl-day re-read below persists only crawl rules, which `written` holds whenever it runs (crawlRead !== none).
  const visits = await visitsAffected(db, ws, written, windowOf);
  // CVL-921 S14 (owner Q-S14 (2)): a prediction's "before" is the 28 days ending the day before the finding was first
  // raised: this run's level window. Tiers not on has no level window, so a finding keeps its own reading as before.
  // CVA-219: a crawl day reads no 28-day window (its `level` is its week), so it has no "before" to give.
  const level = mode === 'on' && !crawlRun ? w.tiered!.level : null;
  const readBefore = level ? { read: (metric: string) => readMetric(level, metric), from: level.windowFrom, to: level.windowTo, days: level.days } : undefined;
  const runId = await persistRun(db, written, {
    runKind: opts.kind ?? 'weekly',
    dataDays,
    firstDay,
    workspaceId: ws,
    from,
    to,
    calibration,
    suppressedCount: suppressed.length,
    verifiedCount: verified.length,
    absentSurfaces,
    now,
    held: suppressed.filter((h) => !(fromUnread(h) && (h.code === 'rolled_up' || h.platform === true))),
    tiersMode: mode,
    // The visits behind the chance line: the window levels are judged on.
    visits: mode === 'on' ? w.tiered!.level.sessions : set.sessions,
    notCounted,
    // #5: a leaving row is read from the window its own rule fires on — the
    // last 28 days for a level — so "went from a to b" compares like with like.
    readNow: { read: (metric, ruleId) => readMetric(windowOf(ruleId), metric), days: (ruleId) => windowOf(ruleId).days },
    readBefore,
    mutedLevels,
    // #3: an unread or too-old crawl resolves nothing it listed; CVL-549: nor one that read no page or only walls.
    keepOpen: [...new Set([...crawlKeepOpen(set), ...(crawlRead === 'none' ? CRAWL_RULES : weeklyHold.rules)])],
    keepOpenKeys: weeklyHold.keys,
    visitsAffected: visits,
  });
  // CVL-444 S4 (owner option A, 2026-10-28): the same read re-reads the crawl findings into this crawl day's run: a
  // count moves to the new crawl's, a problem it no longer finds is resolved (CVL-399: "5 and 22" became "1 and
  // closed" only on Monday). Same site claim, same engine read; no model call, no other rule's row touched.
  // Only a crawl that really read the site re-reads (CVL-444 S4 review): no crawl signal, no page read, a failed login
  // or a wall on every page moves nothing; a wall on some pages keeps open the problems that listed one of them.
  const reread = crawlDay && signal(set, 'seo.crawl') && (await isFlagOn(db as never, CRAWL_REREAD_FLAG)) ? crawlRead : 'none';
  if (reread !== 'none') {
    const ours = new Set(CRAWL_RULES);
    const hold = reread === 'partial' ? await partialHold(db, ws, w.seo?.crawlWalled) : { rules: [], keys: [] };
    await persistRun(db, insights.filter((i) => ours.has(i.ruleId)), {
      runKind: 'after_crawl', rereadRules: CRAWL_RULES, runId, dataDays, firstDay, workspaceId: ws, from, to, calibration,
      suppressedCount: suppressed.length, absentSurfaces, now, held: suppressed.filter((h) => ours.has(h.ruleId)), tiersMode: mode,
      readNow: { read: (metric, ruleId) => readMetric(windowOf(ruleId), metric), days: (ruleId) => windowOf(ruleId).days },
      readBefore,
      keepOpen: [...new Set([...crawlKeepOpen(set), ...hold.rules])],
      keepOpenKeys: hold.keys,
      visitsAffected: visits,
    });
  }
  // CVL-530: learn counts each run's fires, so only Monday's run counts (a crawl day would double them).
  if (crawlDay) return { issued: written.length, suppressed: suppressed.length, verified: 0 };
  await learn(db, ws, verified, set, written.map((i) => i.ruleId));
  // CVL-388 S12: word and check each to-do's Do line, in shadow (every kind off: the owner's line is unchanged).
  // A failure here never fails the run: the playbook line stands.
  await (opts.doLine ?? doLineStep)(db, ws).catch((error: unknown) =>
    console.error(JSON.stringify({ level: 'error', message: 'do line step failed', workspace: ws, error: String(error).slice(0, 300) })));

  // S20 — THE WEEKLY CYCLE'S DRAFTING STEP, here because this is already the
  // weekly per-workspace pass and it already holds the defect rollup the
  // room's Fix list is built from (`current.seo.issueGroups`, carrying S19's
  // `writable` flag and the pages each defect sits on). A second job reading
  // the same thing would be a second answer to "what should we fix", and the
  // two would disagree the week a threshold moved.
  //
  // IT DRAFTS NOTHING TODAY AND THAT IS THE DESIGNED STATE. `weeklyDrafts` is
  // null on every tier because nobody has written the number down, and
  // `draftableItems` refuses on a missing cap rather than treating it as no
  // limit. The moment the owner fills the four lines in `PLANS`, this starts
  // working with no other change — which is the point of putting it in now
  // rather than leaving the cycle with no drafting step at all.
  const plan = await getWorkspacePlan(db, ws);
  const drafts = await draftSeoFixes(
    db,
    ws,
    cycleItemsFromGroups(w.seo?.issueGroups ?? []),
    seoCaps(plan.stored).weeklyDrafts,
  );
  if (drafts.drafted.length > 0 || drafts.reason) {
    console.log(
      JSON.stringify({
        level: 'info',
        message: 'seo cycle drafts',
        workspace: ws,
        drafted: drafts.drafted.length,
        skipped: drafts.skipped.length,
        held: drafts.reason,
      }),
    );
  }

  return { issued: written.length, suppressed: suppressed.length, verified: verified.length };
}
