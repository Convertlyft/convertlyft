// Owner 2026-10-19 (Rankings, "keep it simple"): the words a tracked search, its difficulty and its checks are said
// in, on Keywords, Rankings and the keyword page. Owner words (SEO_ROOM, GLOSSARY.md "SEO room"); client only.
import { SEO_ROOM as W } from '../../../../../../packages/db/src/owner-words';
import { fmtCheckTime } from './markets.js';
import { rankLabel } from './format.js';

/** "Tracked · checking now" / "Tracked · first check Mon 26 Oct" / "Tracked · ranks 14" / "Tracked · beyond top 10". */
export function trackedLabel(r) {
  if (!r?.tracked) return null;
  if (r.pending) {
    if (r.checking || r.checkingSince) return `${W.tracked} · ${W.checkingNow}`;
    return r.nextCheckAt ? `${W.tracked} · ${W.firstCheck} ${fmtCheckTime(r.nextCheckAt).replace(/ \d{4},.*$/, '')}` : W.tracked;
  }
  if (r.position != null && r.position <= 100) return `${W.tracked} · ${W.ranksAt} ${r.position}`;
  return `${W.tracked} · ${rankLabel(r)}`;
}

/** How hard, 0–100, with its word: "78 · hard". */
export function howHardLabel(kd) {
  if (kd == null) return '—';
  return `${kd} · ${kd < 30 ? W.easy : kd <= 60 ? W.medium : W.hard}`;
}

// S35: positions 11–100 every 2 weeks, a few searches each day, whatever the top 10's schedule.
const CADENCE = { daily: 'Checked daily in the top 10; positions 11–100 every 2 weeks.', weekly: 'Checked weekly (Mondays) in the top 10; positions 11–100 every 2 weeks.', monthly: 'Checked monthly (first Monday) in the top 10; positions 11–100 every 2 weeks.', manual: 'Checked only when you press Check now.' };
/** Item 5: what the position column says about checks, for THIS market's real schedule. */
export const checksTip = (schedule) => `Your position as Rankings reads it. ${CADENCE[schedule ?? 'weekly'] ?? CADENCE.weekly}`;

export { W as TRACK_WORDS };
