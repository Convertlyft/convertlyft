// Backlinks screen — what it says, as pure functions (touch-ups #16, #19).
import { LOW_SPAM_MAX } from '../../../link-gap-view';
import { fmtDate, fmtNum } from '../../format';

const host = (d) => String(d ?? '').toLowerCase().replace(/^www\./, '');
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/** The rules a link-gap row passes, said in the empty sentence. */
export const GAP_RULES = `spam score over ${LOW_SPAM_MAX} hidden; sites with no spam score and no rank hidden; the request leaves out sites already linking to you`;

/** Rows without the ones the source scores above the low band; `hidden` counts them. A row with no score stays. */
/**
 * @template {{ spam?: number | null }} R
 * @param {R[]} rows
 * @param {boolean} on
 */
export function hideSpam(rows, on) {
  if (!on) return { rows, hidden: 0 };
  const kept = rows.filter((r) => !(num(r.spam) && r.spam > LOW_SPAM_MAX));
  return { rows: kept, hidden: rows.length - kept.length };
}

const NOUN = { domains: 'sites', backlinks: 'links', pages: 'pages' };
const ORDER = { domains: 'the source’s rank', backlinks: 'the source’s rank', pages: 'backlink count' };
/** "First 100 of 1,060 links by the source’s rank, read 11 Oct 2026" */
export function listHeader(kind, list) {
  const s = fmtNum(list.rows?.length ?? 0);
  const of = num(list.total) ? ` of ${fmtNum(list.total)}` : '';
  return `First ${s}${of} ${NOUN[kind]} by ${ORDER[kind]}, read ${fmtDate(list.takenOn)}`;
}

/** { a, b } when the stored pull compared other rivals than the room uses now; else null. */
export function rivalMismatch(pull, used) {
  const now = [...new Set((used ?? []).map(host))].sort();
  if (!pull || now.length === 0) return null;
  const then = [...new Set((pull.competitors ?? []).map(host))].sort();
  if (then.length === now.length && then.every((d, i) => d === now[i])) return null;
  return { a: (pull.competitors ?? []).join(', '), b: (used ?? []).join(', ') };
}
export const mismatchLine = ({ a, b }) => `This pull compared ${a}; your rival list is now ${b}.`;

/** The real empty: the source answered, and every linking site was filtered out. */
export const rivalsEmptyLine = (k) => `None of ${fmtNum(k)} ${k === 1 ? 'rival’s' : 'rivals’'} linking sites passed our filters (${GAP_RULES}).`;
