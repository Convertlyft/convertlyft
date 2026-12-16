// CVL-482 1.12 (owner Q9, 2026-10-24): "Make brief" works in ONE press. The press sends one make-brief and the brief
// opens straight on its waiting card (BriefWaiting); there is no second "Generate brief". What it uses is on the button
// before the press (Spend, room/action.jsx); with none of the month's briefs left nothing is sent at all.
import { forgetRead, readRoom, refreshAfter, roomAction, sayRefusal } from '../api';
import { spendOf } from '../action';
import { pathOf } from '../format';
import { startLongJob } from '../longJobs';
import { publishRoom, useAllowances } from '../store';

/** What one brief uses: the month's SEO content briefs ({ limit, left, resets }), or null when none is on file. */
export function useBriefSpend() {
  return spendOf(useAllowances()?.page_plans ?? null);
}

/**
 * One press: one make-brief. `page` locks the brief to that page (Refresh this page, 1.1). Resolves the answer, or
 * false: none left (nothing sent) or refused (the room's banner says why and what to do).
 * @param {string} ws @param {{ keyword?: string, page?: string | null, market?: string | null }} [what]
 * @param {{ limit: number, left: number, resets: string } | null} [spend]
 */
export async function makeBrief(ws, { keyword = '', page = null, market = null } = {}, spend = null) {
  if (spend && spend.left <= 0) return false;
  const r = await roomAction('make-brief', ws, { keyword: keyword || undefined, market, ...(page ? { pageUrl: page } : {}) });
  if (!r.ok) return sayRefusal(`make a brief for ${page ? pathOf(page) : `“${keyword}”`}`, r);
  // Long: the owner may leave; the menu watches it and says when it is ready (longJobs.js).
  startLongJob(ws, { keyword: r.body?.keyword ?? keyword, page, market });
  // The brief opens on what the press started, not on the "no brief yet" read already on screen.
  forgetRead(ws, 'brief');
  void refreshAfter('make-brief', ws);
  // What is left of the month is the server's count after this press, never the count before minus one: a brief can be
  // free (the last one failed, or a rebuild already counted this month). Until it is read the waiting card says nothing.
  publishRoom({ briefsReading: true });
  readRoom('room', ws, '').then((room) => publishRoom({ briefsReading: false, allowances: room.allowances ?? null }), () => {});
  return r;
}

