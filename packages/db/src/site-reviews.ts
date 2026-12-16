/**
 * CVL-519 S7a — site reviews: the store behind the Site reviews page and its download link
 * [removed when published: a note that named a real site or a private business detail]
 *
 * A review is a row in `site_reviews` and, once made, one PDF in the private `reviews` bucket at
 * `<workspace_id>/<review id>.pdf`. The monthly and weekly jobs queue their own rows; a member asks
 * for one over dates they pick (`askReview`). Nothing here makes a PDF.
 *
 * THE CAP (owner 2026-10-27): 8 reviews a site per UTC calendar month, all kinds together. A review
 * counts from the moment it is asked for, and is given back if it ends failed or skipped: a failed review never costs
 * the customer a place (owner, 30 Oct).
 *
 * THE HOLD (CVL-583, internal, never shown as a customer limit): reviews that were written and then failed (their checks,
 * REVIEWS.reasons.notSent, or every attempt, REVIEWS.reasons.notFinished) cost the writer's calls. Once a site has FAILED_WRITTEN_LIMIT of them in a UTC month, its
 * queued reviews wait (claimNextReview skips the site) until the month turns, and the job raises a CVA alert. A member
 * can make `8 − made − kept`, where `kept` is the automatic reviews still due this month, so the
 * Monday and monthly reviews never run out because the team made their own early.
 *
 * THE DOWNLOAD is our own address, never a Storage link (owner, 4 Nov: no token in the address bar): the connect route
 * reads the PDF through the service role (fetchReviewFile) and answers its bytes. Vercel caps a function's answer at
 * 4.5 MB, so a file over REVIEW_STREAM_MAX_BYTES is refused rather than cut; measured 4 Nov, the 30 stored reviews are
 * 130 KB to 1.83 MB.
 */
import type { PgDriver } from './driver';
import { hostOf } from './error-owner';
import { REVIEWS } from './owner-words';
import type { ReplayObjectStore } from './replay-store';
import { queueDueFor } from './site-review-schedule';

export const REVIEWS_BUCKET = 'reviews';
/** Reviews a site may have per UTC calendar month, all kinds together. */
export const REVIEW_CAP = 8;
/** Written-and-failed reviews a site may have in a UTC month before its queue waits (THE HOLD above). */
export const FAILED_WRITTEN_LIMIT = 8;
/** A review for dates a member picks covers this many whole UTC days. */
export const REVIEW_DAYS = { min: 7, max: 92 } as const;
/** The largest review the download answers: under Vercel's 4.5 MB cap on a function's answer (THE DOWNLOAD above). */
export const REVIEW_STREAM_MAX_BYTES = 4_000_000;

export type ReviewKind = 'monthly' | 'weekly' | 'custom';
export type ReviewStatus = 'queued' | 'making' | 'ready' | 'failed' | 'skipped';

export interface SiteReview {
  id: string;
  kind: ReviewKind;
  from: string;
  to: string;
  status: ReviewStatus;
  depth: string | null;
  reason: string | null;
  pages: number | null;
  bytes: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ReviewAllowance {
  limit: number;
  /** Counted this month: every review not failed or skipped. */
  made: number;
  /** Automatic reviews still due this month, held back from the members' own. */
  kept: number;
  /** What a member can still make this month. */
  left: number;
  /** The UTC day the count starts again. */
  resetsOn: string;
}

const COLUMNS = `id, kind, period_from::text AS "from", period_to::text AS "to", status, depth, reason, pages, bytes,
  to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt",
  to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "finishedAt"`;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY_MS = 86_400_000;

const dayOf = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number): string => dayOf(new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS));
const isDay = (s: unknown): s is string => typeof s === 'string' && DAY_RE.test(s) && dayOf(new Date(`${s}T00:00:00Z`)) === s;

/** The first day of `now`'s UTC month and of the next one. */
function monthOf(now: Date): { start: string; next: string } {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  return { start: dayOf(new Date(Date.UTC(y, m, 1))), next: dayOf(new Date(Date.UTC(y, m + 1, 1))) };
}

/**
 * Why these dates cannot be a review, in words a member reads, or null when they can. Whole UTC days
 * only, ending yesterday at the latest, starting no earlier than the day the site was added.
 */
export function checkReviewDates(from: unknown, to: unknown, opts: { now: Date; siteAdded: string }): string | null {
  if (!isDay(from) || !isDay(to)) return 'Pick a start and an end day.';
  if (to < from) return 'The end day comes before the start day.';
  const yesterday = addDays(dayOf(opts.now), -1);
  if (to > yesterday) return `A review covers whole days, so it can end on ${yesterday} at the latest.`;
  if (from < opts.siteAdded) return `Counting began on ${opts.siteAdded}, so a review can start on that day at the earliest.`;
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  if (days < REVIEW_DAYS.min) return `A review needs at least ${REVIEW_DAYS.min} days to compare like with like.`;
  if (days > REVIEW_DAYS.max) return `A review covers ${REVIEW_DAYS.max} days at most.`;
  return null;
}

/**
 * This month's count for a site. `weekly` says whether the site gets weekly reviews; until the job
 * decides that (S6) the route passes true, so every site keeps its Mondays.
 */
export async function reviewAllowance(
  driver: PgDriver,
  workspaceId: string,
  opts: { now: Date; weekly: boolean },
): Promise<ReviewAllowance> {
  const { start, next } = monthOf(opts.now);
  const today = dayOf(opts.now);
  const lastMonth = monthOf(new Date(Date.parse(`${start}T00:00:00Z`) - DAY_MS)).start;
  // An automatic review is kept back only while it can still be made: not once a row exists for its period (a
  // failed one gives its place back, G19, and is never queued again), and not for a period the site did not exist
  // for the whole of (the schedule never queues one, site-review-schedule.ts).
  const [counts] = await driver.query<{ made: number; monthly_done: boolean; weeks_done: string[] | null; since_ms: number | null }>(
    `SELECT
       count(*) FILTER (WHERE created_at >= $2::timestamptz AND created_at < $3::timestamptz AND status NOT IN ('failed', 'skipped'))::int AS made,
       bool_or(kind = 'monthly' AND period_from = $4::date) IS TRUE AS monthly_done,
       array_agg(period_from::text) FILTER (WHERE kind = 'weekly' AND period_from >= $5::date) AS weeks_done,
       (SELECT extract(epoch FROM w.created_at) * 1000 FROM workspaces w WHERE w.id = $1)::float8 AS since_ms
     FROM site_reviews WHERE workspace_id = $1`,
    [workspaceId, `${start}T00:00:00Z`, `${next}T00:00:00Z`, lastMonth, addDays(start, -7)],
  );
  const weeksDone = new Set(counts?.weeks_done ?? []);
  const since = Number(counts?.since_ms ?? 0);
  const existedFrom = (day: string) => since < Date.parse(`${day}T00:00:00Z`);
  let kept = counts?.monthly_done || !existedFrom(lastMonth) ? 0 : 1;
  if (opts.weekly) {
    // Each Monday from today to the month's end makes the review of the week before it.
    for (let day = today; day < next; day = addDays(day, 1)) {
      const week = addDays(day, -7);
      if (new Date(`${day}T00:00:00Z`).getUTCDay() === 1 && !weeksDone.has(week) && existedFrom(week)) kept += 1;
    }
  }
  const made = counts?.made ?? 0;
  return { limit: REVIEW_CAP, made, kept, left: Math.max(0, REVIEW_CAP - made - kept), resetsOn: next };
}

/** The site's reviews, newest first. */
export async function listReviews(driver: PgDriver, workspaceId: string, limit = 60): Promise<SiteReview[]> {
  return driver.query<SiteReview>(
    `SELECT ${COLUMNS} FROM site_reviews WHERE workspace_id = $1 ORDER BY created_at DESC, id LIMIT $2`,
    [workspaceId, limit],
  );
}

export type AskResult =
  | { ok: true; review: SiteReview; existed: boolean }
  | { ok: false; status: 400 | 409; error: string; allowance?: ReviewAllowance };

/**
 * A member asks for a review of dates they picked. Dates that a review already covers exactly (one
 * asked for before, or the site's monthly or weekly review: G17) answer that review, queued, being
 * made, ready or skipped, and spend nothing; a due monthly or weekly the job has not queued yet is
 * queued then, as itself. The count and the insert run under one per-site lock, so
 * two presses at once cannot both take the last review.
 */
export async function askReview(
  driver: PgDriver,
  workspaceId: string,
  input: { from: unknown; to: unknown; createdBy: string | null; now: Date },
): Promise<AskResult> {
  const [site] = await driver.query<{ added: string }>(`SELECT created_at::date::text AS added FROM workspaces WHERE id = $1`, [workspaceId]);
  if (!site) return { ok: false, status: 400, error: 'No such site.' };
  const wrong = checkReviewDates(input.from, input.to, { now: input.now, siteAdded: site.added });
  if (wrong) return { ok: false, status: 400, error: wrong };
  const from = input.from as string;
  const to = input.to as string;
  return driver.transaction(async (tx) => {
    await tx.query(`SELECT pg_advisory_xact_lock(hashtext('site_reviews:' || $1::text))`, [workspaceId]);
    const sameDates = async () => (await tx.query<SiteReview>(
      `SELECT ${COLUMNS} FROM site_reviews
        WHERE workspace_id = $1 AND period_from = $2 AND period_to = $3 AND status <> 'failed'
        ORDER BY created_at LIMIT 1`,
      [workspaceId, from, to],
    ))[0];
    const same = await sameDates();
    if (same) return { ok: true, review: same, existed: true };
    // The site's due monthly or weekly review, not queued yet: queue it as that review, not a second one (G17).
    if (await queueDueFor(tx, workspaceId, { from, to }, input.now)) {
      const due = await sameDates();
      if (due) return { ok: true, review: due, existed: true };
    }
    const allowance = await reviewAllowance(tx, workspaceId, { now: input.now, weekly: true });
    if (allowance.left <= 0) {
      const why = allowance.made >= REVIEW_CAP
        ? `All ${REVIEW_CAP} reviews this month (UTC) are used. The count starts again on ${allowance.resetsOn} (UTC).`
        : `The rest of this month's ${REVIEW_CAP} (UTC) are kept for your Monday and monthly reviews. The count starts again on ${allowance.resetsOn} (UTC).`;
      return { ok: false, status: 409, error: why, allowance };
    }
    const [review] = await tx.query<SiteReview>(
      `INSERT INTO site_reviews (workspace_id, kind, period_from, period_to, created_by, created_at)
       VALUES ($1, 'custom', $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      [workspaceId, from, to, input.createdBy, input.now.toISOString()],
    );
    return { ok: true, review: review!, existed: false };
  });
}

/** A ready review's object and the name its download takes, or null. */
export async function readyReviewFile(
  driver: PgDriver,
  workspaceId: string,
  id: string,
): Promise<{ objectPath: string; fileName: string } | null> {
  if (!UUID_RE.test(id)) return null;
  const [row] = await driver.query<{ object_path: string; from: string; to: string; site_url: string | null }>(
    `SELECT r.object_path, r.period_from::text AS "from", r.period_to::text AS "to", w.site_url
       FROM site_reviews r JOIN workspaces w ON w.id = r.workspace_id
      WHERE r.workspace_id = $1 AND r.id = $2 AND r.status = 'ready'`,
    [workspaceId, id],
  );
  if (!row) return null;
  const host = hostOf(row.site_url && !/^https?:\/\//i.test(row.site_url) ? `https://${row.site_url}` : row.site_url);
  const site = host ? `${host.replace(/^www\./, '')}-` : '';
  return { objectPath: row.object_path, fileName: `${site}review-${row.from}-to-${row.to}.pdf` };
}

/** A review is tried this many times (0498 counts them) before it fails for good. */
export const REVIEW_ATTEMPTS = 3;
/** A review still being made after this long is taken back (the run that had it died or hung). */
export const REVIEW_STUCK_MS = 30 * 60_000;
/** A retried review waits this long after its last start, so its attempts span several runs, not one second. */
export const REVIEW_RETRY_MS = 10 * 60_000;

/**
 * THE JOB'S SIDE (S6). One queued review moves to making and counts an attempt: your-dates reviews first (a
 * member is waiting), then weeklies, the site furthest east first (its Monday report comes first, G9), then the
 * rest oldest first. A retried review waits REVIEW_RETRY_MS after its last start (its started_at is kept); a site on
 * THE HOLD is skipped. `FOR UPDATE
 * SKIP LOCKED` lets overlapping runs each take a different row, never the same one. Null when nothing is due.
 */
export async function claimNextReview(driver: PgDriver, now: Date): Promise<(SiteReview & { workspaceId: string }) | null> {
  const [row] = await driver.query<SiteReview & { workspaceId: string }>(
    `UPDATE site_reviews SET status = 'making', started_at = $1, attempts = attempts + 1
      WHERE id = (SELECT r.id FROM site_reviews r JOIN workspaces w ON w.id = r.workspace_id WHERE r.status = 'queued'
                   AND (r.attempts = 0 OR r.started_at < $1::timestamptz - make_interval(secs => $2))
                   AND (SELECT count(*) FROM site_reviews f WHERE f.workspace_id = r.workspace_id AND f.status = 'failed'
                         AND f.reason = ANY($3::text[]) AND f.finished_at >= $4::timestamptz) < $5
                   ORDER BY (r.kind = 'custom') DESC, (r.kind = 'weekly') DESC,
                            timezone(coalesce(w.report_timezone, 'UTC'), $1::timestamptz) DESC, r.created_at, r.id
                   LIMIT 1 FOR UPDATE OF r SKIP LOCKED)
      RETURNING ${COLUMNS}, workspace_id AS "workspaceId"`,
    [now.toISOString(), REVIEW_RETRY_MS / 1000, WRITTEN_AND_FAILED, `${monthOf(now).start}T00:00:00Z`, FAILED_WRITTEN_LIMIT],
  );
  return row ?? null;
}

/** The reasons a review that was written and then failed ends with: what THE HOLD counts. */
export const WRITTEN_AND_FAILED: readonly string[] = [REVIEWS.reasons.notSent, REVIEWS.reasons.notFinished];

/** A site's written-and-failed reviews this UTC month (THE HOLD: at FAILED_WRITTEN_LIMIT its queue waits). */
export async function failedWritten(driver: PgDriver, workspaceId: string, now: Date): Promise<number> {
  const [r] = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM site_reviews WHERE workspace_id = $1 AND status = 'failed' AND reason = ANY($2::text[]) AND finished_at >= $3::timestamptz`,
    [workspaceId, WRITTEN_AND_FAILED, `${monthOf(now).start}T00:00:00Z`],
  );
  return r?.n ?? 0;
}

/**
 * A review's writer has been called (Orch review #1802 r3): its row carries REVIEWS.reasons.notFinished from then on,
 * kept when it goes back to the queue (retryOrFail, reclaimStuck), so a review written on any attempt that later fails
 * on our side ends notFinished and THE HOLD counts it. Shown nowhere before then: the page shows a reason only on a
 * failed or skipped review, and finishReview clears it.
 */
export async function markWritten(driver: PgDriver, id: string): Promise<void> {
  await driver.exec(`UPDATE site_reviews SET reason = $2 WHERE id = $1 AND status = 'making'`, [id, REVIEWS.reasons.notFinished]);
}

/** A failure on our side: back to the queue for another try, or failed with the reason once its attempts are spent. */
export async function retryOrFail(driver: PgDriver, id: string, reason: string, at: Date): Promise<void> {
  await driver.exec(
    `UPDATE site_reviews
        SET status = CASE WHEN attempts < $4 THEN 'queued' ELSE 'failed' END,
            reason = CASE WHEN reason = $5 THEN reason WHEN attempts < $4 THEN NULL ELSE $2 END,
            finished_at = CASE WHEN attempts < $4 THEN NULL ELSE $3::timestamptz END
      WHERE id = $1 AND status = 'making'`,
    [id, reason, at.toISOString(), REVIEW_ATTEMPTS, REVIEWS.reasons.notFinished],
  );
}

/** Reviews left being made for 30 minutes go back to the queue, or fail once their attempts are spent. */
export async function reclaimStuck(driver: PgDriver, now: Date): Promise<number> {
  const rows = await driver.query<{ id: string }>(
    `UPDATE site_reviews
        SET status = CASE WHEN attempts < $3 THEN 'queued' ELSE 'failed' END,
            reason = CASE WHEN reason = $5 THEN reason WHEN attempts < $3 THEN NULL ELSE $4 END,
            finished_at = CASE WHEN attempts < $3 THEN NULL ELSE $1::timestamptz END
      WHERE status = 'making' AND started_at < $2::timestamptz
      RETURNING id`,
    [now.toISOString(), new Date(now.getTime() - REVIEW_STUCK_MS).toISOString(), REVIEW_ATTEMPTS, REVIEWS.reasons.ourSide, REVIEWS.reasons.notFinished],
  );
  return rows.length;
}

/** G10: a review and its PDF go 24 months after its last day, as the visits it describes do. */
export async function sweepOldReviews(driver: PgDriver, store: Pick<ReplayObjectStore, 'removeMany'>, now: Date): Promise<number> {
  const cutoff = new Date(Date.UTC(now.getUTCFullYear() - 2, now.getUTCMonth(), now.getUTCDate())).toISOString().slice(0, 10);
  const old = await driver.query<{ id: string; object_path: string | null }>(
    'SELECT id, object_path FROM site_reviews WHERE period_to < $1::date', [cutoff]);
  if (old.length === 0) return 0;
  const paths = old.map((r) => r.object_path).filter((p): p is string => Boolean(p));
  if (paths.length) await store.removeMany(paths); // the files first: a row is never gone while its file stays
  await driver.exec('DELETE FROM site_reviews WHERE id = ANY($1::uuid[])', [old.map((r) => r.id)]);
  return old.length;
}

/** The PDF is saved whole at the review's own path (0489's CHECK holds it to that path). */
export async function finishReview(
  driver: PgDriver,
  id: string,
  done: { objectPath: string; bytes: number; pages: number; at: Date; summary?: ReviewSummary },
): Promise<void> {
  await driver.exec(
    `UPDATE site_reviews SET status = 'ready', object_path = $2, bytes = $3, pages = $4, finished_at = $5, reason = NULL, summary = $6::jsonb
      WHERE id = $1 AND status = 'making'`,
    [id, done.objectPath, done.bytes, done.pages, done.at.toISOString(), done.summary ? JSON.stringify(done.summary) : null],
  );
}

/** S9 (0498): what a ready review printed, kept so the next review of the same kind checks it again. */
export interface ReviewSummary {
  visits: number | null;
  result: number | null;
  /** Landing pages it named below pages of their kind, and above. */
  below: string[];
  above: string[];
}

/** Failed, with the reason in words a member reads; a failed review gives its place in the 8 back (G19). */
export async function failReview(driver: PgDriver, id: string, reason: string, at: Date): Promise<void> {
  await driver.exec(
    `UPDATE site_reviews SET status = 'failed', reason = $2, finished_at = $3 WHERE id = $1 AND status = 'making'`,
    [id, reason, at.toISOString()],
  );
}

/** Why a review could not be read: Storage refused or failed, or the file is over the cap. Never carries Storage's body. */
export class ReviewFileError extends Error {
  /** `bytes`: a too-large file's size (declared, or as read), for the route's warning signal. */
  constructor(readonly kind: 'storage' | 'too_large', message: string, readonly bytes: number | null = null) {
    super(message);
    this.name = 'ReviewFileError';
  }
}

/**
 * One object of the reviews bucket, its bytes, read through the service role from Storage's authenticated path. Nothing
 * of Storage's answer goes into an error: a refusal is its status only. A file over `maxBytes` is refused by its declared
 * size before it is read, and by what came if it declared none.
 */
export async function fetchReviewFile(
  opts: { url: string; serviceRoleKey: string; fetchImpl?: typeof fetch },
  objectPath: string,
  maxBytes: number = REVIEW_STREAM_MAX_BYTES,
): Promise<Uint8Array> {
  const storage = `${opts.url.replace(/\/+$/, '')}/storage/v1`;
  const encoded = objectPath.split('/').map(encodeURIComponent).join('/');
  const res = await (opts.fetchImpl ?? fetch)(`${storage}/object/authenticated/${REVIEWS_BUCKET}/${encoded}`, {
    method: 'GET',
    headers: { apikey: opts.serviceRoleKey, authorization: `Bearer ${opts.serviceRoleKey}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new ReviewFileError('storage', `storage answered ${res.status}`);
  }
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new ReviewFileError('too_large', `review is ${declared} bytes, over ${maxBytes}`, declared);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > maxBytes) throw new ReviewFileError('too_large', `review is ${bytes.byteLength} bytes, over ${maxBytes}`, bytes.byteLength);
  return bytes;
}
