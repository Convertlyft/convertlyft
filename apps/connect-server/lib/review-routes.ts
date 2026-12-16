/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 *   GET  /connect/reviews ?ws                 the site's reviews and this month's count (member)
 *   POST /connect/reviews {ws, from, to}      ask for a review of dates you pick (owner or ai_spend)
 *   GET  /connect/reviews/file ?ws&id[&view=1]  the PDF of a ready review, from our own address (member)
 *
 * Behind the runtime flag `site_reviews` (default OFF: every path answers 404, as if absent). The
 * production wrapper (`staging/api/connect`) has already passed the session and the workspace door;
 * each route still asks `requireRole`, as every route here does.
 *
 * The file is the PDF itself, read from Storage through the service role: no Storage link and no token ever reaches the
 * browser (owner, 4 Nov). Vercel caps a function's answer at 4.5 MB, so a review over REVIEW_STREAM_MAX_BYTES is a plain
 * 502, never a link (site-reviews.ts THE DOWNLOAD).
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { captureSignalThrottled } from '../../../packages/db/src/server-errors.ts';
import {
  askReview,
  listReviews,
  ReviewFileError,
  fetchReviewFile,
  readyReviewFile,
  reviewAllowance,
} from '../../../packages/db/src/site-reviews.ts';

export interface ReviewRouteDeps {
  store: PgDriver;
  env: Record<string, string | undefined>;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** Test seams. */
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

const LIST = '/connect/reviews';
const FILE = '/connect/reviews/file';
export const REVIEWS_FLAG = 'site_reviews';

/** `attachment` or `inline`, with the name as plain ASCII and, for any other character, RFC 5987's `filename*`. */
export function reviewDisposition(type: 'attachment' | 'inline', fileName: string): string {
  const plain = fileName.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${type}; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleReviewRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: ReviewRouteDeps,
): Promise<boolean> {
  if (url.pathname !== LIST && url.pathname !== FILE) return false;
  const method = req.method ?? 'GET';
  if (method !== 'GET' && !(method === 'POST' && url.pathname === LIST)) return false;
  if (!(await isFlagOn(deps.store as never, REVIEWS_FLAG))) { json(res, 404, { error: 'not_found' }); return true; }
  const db = asDbDriver(deps.store);
  const now = deps.now?.() ?? new Date();

  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  // Reading and downloading: any member. Making a review for your dates: the owner, or a member with "Use AI
  // & paid scans" (`ai_spend`), the rule Ask and crawls use (owner, CVL-519 G7, 27 Oct): a review uses AI and
  // one of the site's few your-dates reviews a month, so a view-only seat cannot spend them.
  const authz = await deps.requireRole(req, ws, method === 'POST' ? 'ai_spend' : 'member');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }

  if (url.pathname === LIST && method === 'GET') {
    const [reviews, allowance] = await Promise.all([listReviews(db, ws), reviewAllowance(db, ws, { now, weekly: true })]);
    json(res, 200, { reviews, allowance });
    return true;
  }

  if (url.pathname === LIST) {
    const asked = await askReview(db, ws, { from: body?.from, to: body?.to, createdBy: authz.account.userId, now });
    if (!asked.ok) { json(res, asked.status, { error: asked.error, allowance: asked.allowance }); return true; }
    json(res, asked.existed ? 200 : 201, { review: asked.review, existed: asked.existed });
    return true;
  }

  const file = await readyReviewFile(db, ws, url.searchParams.get('id') ?? '');
  if (!file) { json(res, 404, { error: 'This review is not ready, or is not this site\'s.' }); return true; }
  const storageUrl = deps.env.SUPABASE_URL;
  const key = deps.env.SUPABASE_SERVICE_ROLE_KEY ?? deps.env.CONVERTLYFT_SUPABASE_SERVICE_KEY;
  if (!storageUrl || !key) { json(res, 503, { error: 'Downloads are not available yet.' }); return true; }
  let bytes: Uint8Array;
  try {
    bytes = await fetchReviewFile({ url: storageUrl, serviceRoleKey: key, fetchImpl: deps.fetchImpl }, file.objectPath);
  } catch (error) {
    // Plain words only: Storage's own answer never reaches the browser.
    const tooLarge = error instanceof ReviewFileError && error.kind === 'too_large';
    // Review of #2248 (LOW): seen before a customer reports it. The size only: no path, no workspace.
    if (tooLarge) captureSignalThrottled('connect', 'reviews.file_too_large', { bytes: error.bytes }, { warning: true });
    json(res, 502, { error: tooLarge ? 'This review is too large to download here.' : 'This review could not be fetched just now. Try again in a minute.' });
    return true;
  }
  res.writeHead(200, {
    'Content-Type': 'application/pdf',
    'Content-Disposition': reviewDisposition(url.searchParams.get('view') === '1' ? 'inline' : 'attachment', file.fileName),
    'Content-Length': String(bytes.byteLength),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return true;
}
