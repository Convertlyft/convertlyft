// CVL-519 slice 2: Home's line under the site name, "Your October review is ready · Open · Download PDF" (design-v3
// §2b). It shows the newest ready monthly review for 7 days after it was made, or the newest ready weekly for 2 days,
// once per browser per review (dismissed = localStorage). Reads the same /connect/reviews answer the menu reads.
import { REVIEWS } from '../../../../../packages/db/src/owner-words';
import { fill } from './reviews';

export const REVIEW_HOME_DISMISSED = (ws, id) => `cvl-review-home-dismissed:${ws}:${id}`;
const SHOWN_FOR_MS = { monthly: 7 * 86_400_000, weekly: 2 * 86_400_000 };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/**
 * The line to show, or null. `dismissed(id)` says whether this browser closed that review's line.
 * @param {Array<{ id: string, kind: string, from: string, status: string, finishedAt?: string | null }> | undefined | null} reviews
 * @param {{ now?: Date, dismissed?: (id: string) => boolean }} [opts]
 */
export function reviewHomeLine(reviews, { now = new Date(), dismissed = (_id) => false } = {}) {
  const fresh = (reviews ?? [])
    .filter((r) => r.status === 'ready' && SHOWN_FOR_MS[r.kind] && r.finishedAt
      && now.getTime() - Date.parse(r.finishedAt) <= SHOWN_FOR_MS[r.kind] && !dismissed(r.id))
    .sort((a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt));
  const r = fresh[0];
  if (!r) return null;
  const text = r.kind === 'monthly'
    ? fill(REVIEWS.home.monthly, { month: MONTHS[Number(r.from.slice(5, 7)) - 1] })
    : REVIEWS.home.weekly;
  return { id: r.id, text };
}
