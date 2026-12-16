/**
 * CVL-583 v6 — make the next queued review, end to end: claim it, gather every read for its days and the days before
 * (reads.ts, through the read-only driver: the job writes nothing while it reads), compose it (facts, the skills'
 * signals, the writer, every sentence bound and checked: compose.ts), print it, save it whole and mark it ready.
 * Spend is bounded per review and per workspace, never by a platform cap (owner, 30 Oct; Orch review #1802):
 *  - before the first writer call, page 1's three numbers must exist (compose pre-flight): if not, it fails at $0 and
 *    gives its place in the 8 back (G19);
 *  - once the writer has been called, a review that fails its checks or reaches its call ceiling fails at once with
 *    REVIEWS.reasons.notSent, never retried; like every failed review it gives its place back (owner, 30 Oct), and the
 *    site's written-and-failed reviews are counted for THE HOLD (packages/db/src/site-reviews.ts);
 *  - the writer's calls, the model's own retries included, stop at MAX_CALLS (compose.ts).
 * Any other failure (the reads, the model's 429, the bucket, Chromium) goes back to the queue until its third attempt
 * (S6), so at most REVIEW_ATTEMPTS × (MAX_CALLS + 1) attempts. One written on any attempt (markWritten, kept through
 * re-queues and a dead run's reclaim) then fails with REVIEWS.reasons.notFinished, which THE HOLD counts too (Orch
 * review #1802 r2, r3).
 */
import type { PgDriver } from '../../../packages/db/src/driver';
import type { ReplayObjectStore } from '../../../packages/db/src/replay-store';
import { REVIEWS } from '../../../packages/db/src/owner-words';
import { claimNextReview, failReview, finishReview, markWritten, retryOrFail } from '../../../packages/db/src/site-reviews';
import type { PdfPrinter } from '../pdf';
import { ReviewNotVerified, composeReview } from './compose';
import { daysWords } from './facts';
import { reportHtmlV6 } from './html';
import { gatherReads, type Gathered } from './reads';
import type { Call } from './writer';

/**
 * CVL-933: this long after its claim a review starts no read but page 1's; it is written with what it read, the rest
 * [removed when published: a note that named a real site or a private business detail]
 * weekly, 34 ready reviews 26 Oct-16 Nov), so it cuts only a run like 16 Nov's 20-minute big-site failure; the owner's
 * reviews come before the liveness alarm. The run's missing-run window is widened to fit (job-registry.mjs: 4 + 15 +
 * 6.6 writer + 0.1 print = 25.7, so 30). ponytail: the writer is not capped; a writer slower than measured still
 * passes 30.
 */
export const REVIEW_READS_MS = 15 * 60_000;

export interface MakeV6Deps {
  /** The job's own role: the review's row and nothing else. */
  driver: PgDriver;
  /** The reads' handle, read-only (read-only.ts). */
  reads: PgDriver;
  store: ReplayObjectStore;
  printer: () => Promise<PdfPrinter>;
  /** The writer's model, its every call recorded against the review's workspace (vendor_calls); `attempt` hears each
   *  vendor attempt, the model's own retries included. */
  call: (workspaceId: string, attempt: () => void) => Call;
  gather?: typeof gatherReads;
  now?: () => Date;
  /** CVL-933: how long after its claim a review starts reads other than page 1's (gatherReads); none when unset. */
  readsMs?: number;
}

export type MakeOutcome = { outcome: 'none' } | { outcome: 'ready'; id: string } | { outcome: 'failed'; id: string; reason: string; workspaceId?: string; tooLarge?: true } | { outcome: 'retry'; id: string };

const DAY = 86_400_000;
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The days before a review's own, as many as it covers, ending the day before it starts. */
export function daysBefore(from: string, to: string): { from: string; to: string } {
  const start = Date.parse(`${from}T00:00:00Z`); const span = Date.parse(`${to}T00:00:00Z`) - start;
  return { from: day(start - span - DAY), to: day(start - DAY) };
}

/** The site's address and type, as the reads give them. */
function siteOf(g: Gathered): { host: string; siteType: string } {
  const a = g.answers as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const site = String(a.workspaces?.workspaces?.[0]?.site_url ?? a.workspaces?.workspaces?.[0]?.name ?? '');
  const host = site.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  return { host: host || 'your site', siteType: String(a.page_types?.site_type?.type ?? a.funnel_main_w?.funnel?.site_type ?? 'other') };
}

/**
 * One run of the job at a time (Orch review #1802 r2): a monthly can outlast the 5-minute cron and reclaimStuck's
 * 30 minutes, so a run that overlapped would retake a review still being made. The lock is transaction-scoped on a
 * connection of its own, as run-job.ts takes it (the pooler is transaction mode); a select every 30 s keeps that
 * transaction inside its idle limit, and a dropped connection releases it. False when another run holds it: nothing runs.
 */
export async function oneRunAtATime(lockDb: PgDriver, run: () => Promise<void>): Promise<boolean> {
  return lockDb.transaction(async (tx) => {
    const [row] = await tx.query<{ locked: boolean }>('select pg_try_advisory_xact_lock(hashtext($1)) as locked', ['site-reviews']);
    if (row?.locked !== true) return false;
    await tx.exec(`set local idle_in_transaction_session_timeout = '120s'`);
    const beat = setInterval(() => { tx.query('select 1').catch(() => {}); }, 30_000);
    try { await run(); } finally { clearInterval(beat); }
    return true;
  });
}

/**
 * CVL-933: the site to page for, or null: a review failed for good on our side, or failed as too little because a
 * page-1 read was refused window_too_large (too much data, not too little). The job lists it in its run's failed_sites,
 * [removed when published: a note that named a real site or a private business detail]
 */
export function siteToPage(made: MakeOutcome): string | null {
  if (made.outcome !== 'failed' || !made.workspaceId) return null;
  return made.reason === REVIEWS.reasons.ourSide || made.tooLarge ? made.workspaceId : null;
}

export async function makeNextV6(deps: MakeV6Deps): Promise<MakeOutcome> {
  const now = deps.now ?? (() => new Date());
  const claimed = await claimNextReview(deps.driver, now());
  if (!claimed) return { outcome: 'none' };
  const id = claimed.id;
  let calls = 0; let attempts = 0;
  try {
    const W = { from: claimed.from, to: claimed.to }; const B = daysBefore(claimed.from, claimed.to);
    // A dated review of a week or so reads like a weekly; a month or longer like a monthly.
    const kind = claimed.kind === 'monthly' || (claimed.kind === 'custom' && Date.parse(W.to) - Date.parse(W.from) > 10 * DAY) ? 'monthly' : 'weekly';
    const g = await (deps.gather ?? gatherReads)({ db: deps.reads, workspaceId: claimed.workspaceId, W, B, deadline: deps.readsMs === undefined ? undefined : Date.now() + deps.readsMs });
    const write = deps.call(claimed.workspaceId, () => { attempts += 1; });
    const { spec } = await composeReview(g, { ...siteOf(g), kind, madeOn: now(), attempts: () => attempts, call: async (p, s) => {
      if (calls++ === 0) await markWritten(deps.driver, id);
      return write(p, s);
    } });
    const { pdf, pages } = await (await deps.printer()).print(reportHtmlV6(spec));
    const objectPath = `${claimed.workspaceId}/${id}.pdf`;
    await deps.store.put(objectPath, pdf, 'application/pdf');
    // Saved WHOLE before the row says ready: a member is never handed a link to half a file.
    const stored = await deps.store.size(objectPath);
    if (stored !== pdf.length) throw new Error(`the bucket holds ${stored ?? 'nothing'} of ${pdf.length} bytes`);
    // CVL-649 S5.2: cvl_kpi's public figures; one whose state is not ok has no value, and the summary says null.
    const kpi = (g.answers.kpi_w as { kpis?: Record<string, { value?: unknown }> } | undefined)?.kpis;
    const num = (x: unknown) => (typeof x === 'number' ? x : null);
    await finishReview(deps.driver, id, { objectPath, bytes: pdf.length, pages, at: now(), summary: { visits: num(kpi?.sessions?.value), result: num(kpi?.converted_sessions?.value), below: [], above: [] } });
    console.log(`[site-reviews] ${id} ready: ${daysWords(W.from, W.to)}, ${pages} pages`);
    return { outcome: 'ready', id };
  } catch (error) {
    console.error(`[site-reviews] ${id} attempt failed:`, (error as Error)?.message ?? error);
    const wrote = calls > 0 || attempts > 0;
    if (error instanceof ReviewNotVerified) {
      // Written and not passing its checks, or its call ceiling: never tried again (its calls are spent); it counts
      // for THE HOLD, not toward the 8. Too little for page 1 (found before any call): failed at $0, its place goes
      // back; unless an earlier attempt was written (its mark), which ends notFinished and is counted (Orch r4, P6).
      const reason = wrote ? REVIEWS.reasons.notSent : claimed.reason === REVIEWS.reasons.notFinished ? REVIEWS.reasons.notFinished
        : error.noSearchNoGoal ? REVIEWS.reasons.noSearchNoGoal : REVIEWS.reasons.tooLittle; // CVL-939
      await failReview(deps.driver, id, reason, now());
      return { outcome: 'failed', id, reason, workspaceId: claimed.workspaceId, ...(error.tooLarge ? { tooLarge: true as const } : {}) };
    }
    // Anything else (the reads, the model's 429, the bucket, Chromium): back to the queue until its third attempt (S6).
    await retryOrFail(deps.driver, id, wrote ? REVIEWS.reasons.notFinished : REVIEWS.reasons.ourSide, now());
    // The row's own reason: a review written on an earlier attempt ends notFinished, whatever failed this one.
    const [row] = await deps.driver.query<{ status: string; reason: string | null }>('SELECT status, reason FROM site_reviews WHERE id = $1', [id]);
    return row?.status === 'failed' ? { outcome: 'failed', id, reason: row.reason ?? REVIEWS.reasons.ourSide, workspaceId: claimed.workspaceId } : { outcome: 'retry', id };
  }
}
