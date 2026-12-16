/**
 * CVL-519 slice 1 — make the next queued review, end to end: claim it, read its facts (cvl_kpi, as the
 * customer's AI reads it), write the HTML, print the PDF, save it whole at `<workspace>/<id>.pdf` in the
 * private `reviews` bucket, and mark it ready. A failure on our side goes back to the queue until its third
 * attempt (S6); a reason a member can read, or the third failure, marks it failed, which gives its place in the
 * 8 back (G19). Writes go through `driver` (the job's own role); the facts read through the door's handle (facts.ts).
 */
import type { PgDriver } from '../../packages/db/src/driver';
import type { ReplayObjectStore } from '../../packages/db/src/replay-store';
import { REVIEWS } from '../../packages/db/src/owner-words';
import { claimNextReview, failReview, finishReview, retryOrFail } from '../../packages/db/src/site-reviews';
import { FactsUnavailable, type ReviewFacts } from './facts';
import { reviewHtml } from './html';
import type { PdfPrinter } from './pdf';
import type { Said } from './writer';

export interface MakeDeps {
  driver: PgDriver;
  store: ReplayObjectStore;
  printer: () => Promise<PdfPrinter>;
  gather: (review: ReviewFacts['review']) => Promise<ReviewFacts>;
  /** S4: the writer (writer.ts); it can only add words, never stop the review. The job makes v6 (v6/make.ts); this serves the public sample. */
  write?: (facts: ReviewFacts) => Promise<Said>;
  now?: () => Date;
}

export type MakeOutcome = { outcome: 'none' } | { outcome: 'ready'; id: string } | { outcome: 'failed'; id: string; reason: string } | { outcome: 'retry'; id: string };

export async function makeNext(deps: MakeDeps): Promise<MakeOutcome> {
  const now = deps.now ?? (() => new Date());
  const claimed = await claimNextReview(deps.driver, now());
  if (!claimed) return { outcome: 'none' };
  const review = { id: claimed.id, workspaceId: claimed.workspaceId, kind: claimed.kind, from: claimed.from, to: claimed.to };
  try {
    const facts = await deps.gather(review);
    if (deps.write) {
      facts.said = await deps.write(facts).catch((error: unknown) => {
        console.error(`[site-reviews] ${review.id} words skipped:`, (error as Error)?.message ?? error);
        return {};
      });
    }
    const { pdf, pages } = await (await deps.printer()).print(reviewHtml(facts, now()));
    const objectPath = `${review.workspaceId}/${review.id}.pdf`;
    await deps.store.put(objectPath, pdf, 'application/pdf');
    // Saved WHOLE before the row says ready: a member is never handed a link to half a file.
    const stored = await deps.store.size(objectPath);
    if (stored !== pdf.length) throw new Error(`the bucket holds ${stored ?? 'nothing'} of ${pdf.length} bytes`);
    // S9: what this review named, for the next review of the same kind to check again.
    const summary = {
      visits: facts.headline.visits.state === 'ok' ? facts.headline.visits.value ?? null : null,
      result: facts.headline.result.state === 'ok' ? facts.headline.result.value ?? null : null,
      below: facts.pages?.below.map((r) => r.path) ?? [],
      above: facts.pages?.above.map((r) => r.path) ?? [],
    };
    await finishReview(deps.driver, review.id, { objectPath, bytes: pdf.length, pages, at: now(), summary });
    return { outcome: 'ready', id: review.id };
  } catch (error) {
    // A reason in the member's words (the facts could not be read) fails now: trying again reads the same.
    if (error instanceof FactsUnavailable) {
      await failReview(deps.driver, review.id, error.message, now());
      return { outcome: 'failed', id: review.id, reason: error.message };
    }
    // Our side (Chromium, Storage, a read that broke): back to the queue until its third attempt (S6).
    console.error(`[site-reviews] ${review.id} attempt failed:`, (error as Error)?.message ?? error);
    await retryOrFail(deps.driver, review.id, REVIEWS.reasons.ourSide, now());
    const [row] = await deps.driver.query<{ status: string }>('SELECT status FROM site_reviews WHERE id = $1', [review.id]);
    return row?.status === 'failed' ? { outcome: 'failed', id: review.id, reason: REVIEWS.reasons.ourSide } : { outcome: 'retry', id: review.id };
  }
}
