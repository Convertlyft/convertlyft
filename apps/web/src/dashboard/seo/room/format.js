// The server-side SEO modules (apps/web/seo-*.mjs, vendored plain ESM) import this file, so it cannot
// import a .ts module: the owner word is copied here and pinned to owner-words.ts SEO_ROOM.waitingForYou
// by apps/web/tests/seo-server-import-graph.test.ts.
export const WAITING_FOR_YOU = 'Waiting for you';
// SEO room rebuild (PRD 2026-10-07 §0 "Type and copy") — ONE date format, one
// number format, one set of pill words for the whole room. Pure, for tests.

import { reportZone, zoneIso } from '../../internals/reportZone.js';
import { fmtCheckTime } from './markets.js';
import { BEYOND_TOP_10, missWords } from '../../../../seo-rank-carry.mjs';

// CVL-388 S2-1: an instant reads in the site's report zone (Settings › Site), as every dashboard time;
// a date written as YYYY-MM-DD is a day already and reads as written.
const wall = (d) => zoneIso(d.getTime(), reportZone());

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "7 Oct 2026" — the only date format in the room. Null in, em dash out. */
export function fmtDate(value) {
  if (value == null || value === '') return '—';
  const s = String(value);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00Z`) : new Date(s);
  if (Number.isNaN(d.getTime())) return '—';
  const [y, m, day] = (/^\d{4}-\d{2}-\d{2}$/.test(s) ? s : wall(d).slice(0, 10)).split('-').map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
}

/** "14:05", the site's clock. */
export function fmtTime(value) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return wall(d).slice(11, 16);
}

/** Whole numbers with separators; compact over 10k (1.3k style kept for volume only). */
/** "1 keyword", "3 keywords" — the count and its noun, in words that agree. */
export function countOf(n, noun) {
  return `${fmtNum(n)} ${noun}${Number(n) === 1 ? '' : 's'}`;
}

export function fmtNum(n) {
  if (n == null || !Number.isFinite(Number(n))) return '—';
  return Number(n).toLocaleString('en-US', { maximumFractionDigits: 1 });
}

/** Search volume: "no data" for a keyword with none — never 0 (PRD story 35a). */
export function fmtVol(n) {
  if (n == null || !(Number(n) > 0)) return 'no data';
  const v = Number(n);
  return v >= 1000 ? `${(Math.round(v / 100) / 10).toLocaleString('en-US')}k` : String(v);
}

/** A URL as its path, one line; the full URL travels in the tooltip. */
export function pathOf(url) {
  if (!url) return '—';
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname + u.search) || '/';
  } catch {
    return String(url);
  }
}

/** Middle ellipsis so both ends of a long path stay readable. */
export function middleEllipsis(s, max = 48) {
  const t = String(s ?? '');
  if (t.length <= max) return t;
  const keep = Math.floor((max - 1) / 2);
  return `${t.slice(0, keep)}…${t.slice(-keep)}`;
}

/** Delta chip words: always text with the arrow, never colour alone. */
export function deltaChip(delta, { unit = '' } = {}) {
  // S1-1: unknown (null, e.g. past 10 with no deep check) is not "no change".
  if (delta == null) return { text: '—', tone: 'neutral', label: 'no comparison' };
  if (delta === 0) return { text: '—', tone: 'neutral', label: 'no change' };
  const n = Math.abs(delta);
  return delta > 0
    ? { text: `▲ ${fmtNum(n)}${unit}`, tone: 'up', label: `${fmtNum(n)}${unit} up` }
    : { text: `▼ ${fmtNum(n)}${unit}`, tone: 'down', label: `${fmtNum(n)}${unit} down` };
}

export const INTENT_WORDS = { transactional: 'Buy', commercial: 'Compare', informational: 'Learn', navigational: 'Go' };
export const SOURCE_WORDS = { crawl: 'Your page heading', gsc: 'GSC', search: 'Search', added: 'Added' }; // CVL-532: crawl rows are the site's own titles and headings
export const LANE_WORDS = { business: 'Business', authority: 'Authority', directory: 'Directory', local: 'Local' };
export const ACTION_WORDS = { improve: 'Improve', create: 'Create', track: 'Track' };

/** Difficulty band: 0–29 green, 30–59 amber, 60+ red (PRD §0 pills). */
export function difficultyTone(kd) {
  if (kd == null) return 'neutral';
  return kd < 30 ? 'success' : kd < 60 ? 'warning' : 'error';
}

/** HTTP status tone: 200 green, 3xx amber, 4xx/5xx red. */
export function statusTone(code) {
  const c = Number(code);
  if (c >= 200 && c < 300) return 'success';
  if (c >= 300 && c < 400) return 'warning';
  if (c >= 400) return 'error';
  return 'neutral';
}

/** Character count colour for title (30–60) and meta (120–160). */
export function lengthOk(kind, text) {
  const n = String(text ?? '').length;
  return kind === 'title' ? n >= 30 && n <= 60 : n >= 120 && n <= 160;
}

/**
 * S1-1: a tracked search's position in words, the way Rankings says it: a weekly (depth-100) reading
 * carried over a daily miss says "· weekly check"; a daily top-10 miss no deep check has read yet is
 * "beyond top 10"; only a deep check that did not find it is "not in top 100". `r`: { position,
 * positionFrom?, checkedTo?, past10? } from the room's reads.
 */
export function rankLabel(r) {
  const weekly = r?.positionFrom === 'weekly' || r?.from === 'weekly';
  // Owner 2026-10-19: never a bare "waiting": checking now (a check sent, not read back), or when the first check runs.
  if (r?.pending) {
    if (r.checking || r.checkingSince) return 'checking now';
    return r.nextCheckAt ? `first check ${fmtCheckTime(r.nextCheckAt)}` : 'waiting for first check';
  }
  if (r?.position == null) {
    if (r?.checkedTo) return `not in top ${r.checkedTo} · 2-week check`; // S35: positions 11–100 every 2 weeks
    return r?.past10 ? BEYOND_TOP_10 : '—';
  }
  if (r.position > 100) return missWords(r); // CVL-482 1.7: the stored 101 says how deep the check that missed it read
  return weekly ? `${r.position} · 2-week check` : r.position;
}

// S1-3: a move between two weekly checks that is no number (into or out of the top 100), in the words the export uses too.
// CVL-482 1.7/1.10: and a miss in words, as deep as the check read (owner Q4).
export { CHANGE_WORDS, BEYOND_TOP_10, NOT_IN_TOP_100 } from '../../../../seo-rank-carry.mjs';
