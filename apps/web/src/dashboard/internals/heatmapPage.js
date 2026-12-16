/**
 * THE HEATMAPS PAGE'S NUMBERS AND SENTENCES (redesign, app audit 2026-09-30,
 * 04-understand/heatmaps). Pure, so apps/web/tests/heatmap-redesign.test.ts can
 * hold them; the components in components/heatmap/ only draw what these return.
 * Every figure comes from GET /heatmap-list, /heatmap-evidence or /heatmap.
 *
 * The unit is the VISIT, one browser session that opened the page. Sample
 * counts appear only in the movement view, as finger or mouse positions. No
 * red and no green on this page: the biggest drop is said in words, because
 * stopping at a footer is not by itself a leak. Amber is only on "did nothing".
 */
import { dayLabel, fullNumber, span } from './homeFormat';
import { rangeText } from './frictionPage';
import { STEP_ALPHA, captureState } from './heatmap-cloud';
import { tapClause } from './heatmapLabels';
import { utcClockAtSite, zoneWords } from './reportZone';

/** CVL-388 QA-097: /heatmap-evidence answered { refused: 'too_slow' }, the read ran past the database's time box. */
export const evidenceTooSlowLine = (from, to) =>
  `This page had too many visits in ${span(from, to)} to load its scroll and tap numbers quickly. Nothing is lost.`;
/** CVL-473: the page list's and the map's refusals for time. */
export const listTooSlowLine = (from, to) =>
  `This site had too many visits in ${span(from, to)} to list its pages quickly. Nothing is lost.`;
export const mapTooSlowLine = (from, to) =>
  `This page had too many visits in ${span(from, to)} to draw its map quickly. Nothing is lost.`;

/** Shares and the two answers need this many visits: the scroll-depth finding's own floor (actions.js). */
export const VISIT_FLOOR = 50;
/** The movement cloud's four rank steps, faint to strong, in the primary hue. */
export { STEP_ALPHA };
/** How dark a band gets when no visit reached it. */
const DIM = 0.55;
/** HEATMAP_TOP_PATHS and CAPTURE_LOOKBACK_DAYS (packages/db/src/heatmap.ts); cron 30 3 * * * UTC. */
/** The 03:30 UTC run, on the site's clock (TZ-1). */
const run = () => `Asked-for pages go first in the next daily run, at ${utcClockAtSite('03:30')}.`;

/** Keyed by the device the URL and GET /heatmap carry; `key` is the /heatmap-evidence one. */
export const DEVICE = {
  mobile: {
    param: 'mobile', key: 'phone', name: 'Phone or tablet', on: 'on a phone or tablet', verb: 'tapped',
    noun: 'tap', nouns: 'taps', Nouns: 'Taps', mover: 'finger', Mover: 'Finger', moved: 'Where fingers moved',
  },
  desktop: {
    param: 'desktop', key: 'computer', name: 'Computer', on: 'on a computer', verb: 'clicked',
    noun: 'click', nouns: 'clicks', Nouns: 'Clicks', mover: 'mouse', Mover: 'Mouse', moved: 'Where the mouse moved',
  },
};

export const count = fullNumber;
const pl = (n, one, many) => (Number(n) === 1 ? one : many);
const visits = (n) => `${count(n)} ${pl(n, 'visit', 'visits')}`;
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** A share to one decimal: "86.1%", "100%" whole, "<0.1%" for something that happened, null without a base. */
export function share(part, whole) {
  const p = Number(part);
  const w = Number(whole);
  if (!(w > 0)) return null;
  if (p === w) return '100%';
  if (p <= 0) return '0%';
  const pct = (p / w) * 100;
  return pct < 0.05 ? '<0.1%' : `${pct.toFixed(1)}%`;
}

const NAME = { 25: 'A quarter of the way', 50: 'Halfway', 75: 'Three-quarters', 90: '90% of the way', 100: 'The bottom' };

/** The six rows of "How far down visits got": the first screen, then each depth reached. */
export function reachRows(reach) {
  return [
    { depth: null, name: 'First screen', visits: Number(reach?.opened) || 0 },
    ...(reach?.reached ?? []).map((r) => ({ depth: r.depth, name: NAME[r.depth] ?? `${r.depth}% of the way`, visits: Number(r.visits) || 0 })),
  ];
}

/** The largest fall between two rows, {at, n} with `at` the deeper row; the shallower pair on a tie. */
export function biggestDrop(rows) {
  let at = -1;
  let best = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const d = rows[i - 1].visits - rows[i].visits;
    if (d > best) {
      best = d;
      at = i;
    }
  }
  return at > 0 ? { at, n: best } : null;
}

function dropWhere(rows, at) {
  const a = rows[at - 1];
  const b = rows[at];
  if (a.depth == null) return b.depth === 100 ? 'between the first screen and the bottom' : `between the first screen and ${b.depth}% of the way down`;
  if (b.depth === 100) return `between ${a.depth}% of the way down and the bottom`;
  return `between ${a.depth}% and ${b.depth}% of the way down`;
}

/** C1: the biggest drop, or why the page gives counts only. */
export function reachLine(reach, d) {
  const rows = reachRows(reach);
  const opened = rows[0].visits;
  if (!opened) return `No visits ${d.on} in these dates.`;
  if (opened < VISIT_FLOOR) {
    return `${visits(opened)} ${d.on} in these dates. That is too few to show a pattern, so this page gives counts, not shares.`;
  }
  const drop = biggestDrop(rows);
  if (!drop) return `All ${visits(opened)} got to the bottom.`;
  return `The biggest drop is ${dropWhere(rows, drop.at)}: ${count(drop.n)} of ${visits(opened)} stopped there.`;
}

/** C2: how many visits tapped, and what most often. */
export function tapLine(reach, taps, d) {
  const opened = Number(reach?.opened) || 0;
  const tv = Number(taps?.totals?.visits) || 0;
  if (!opened) return '';
  if (opened < VISIT_FLOOR) return `${count(tv)} of ${visits(opened)} ${d.verb} something.`;
  if (!tv) return `None of the ${visits(opened)} ${d.verb} a link or button.`;
  const top = (taps?.elements ?? []).find((e) => Number(e.visits) > 0);
  const most = top ? `, most often ${tapClause(top)} (${visits(top.visits)})` : '';
  return `${count(tv)} of ${visits(opened)} (${share(tv, opened)}) ${d.verb} something${most}.`;
}

/**
 * Owner bug 10-19: the tap sentence over the click map's own window when the map's clicks start after the range, so
 * the two numbers on one screen count the same days ("Since Oct 13: 40 of 120 visits tapped something").
 */
export function sinceTapLine(line, since) {
  if (!line || !since) return line;
  return `Since ${dayLabel(since)}: ${line.charAt(0).toLowerCase()}${line.slice(1)}`;
}

export const tapsCaption = (reach, taps, d) =>
  `Links and buttons, grouped by element. ${count(Number(taps?.totals?.visits) || 0)} of ${visits(Number(reach?.opened) || 0)} ${d.verb} something.`;

/** Under the taps list: the taps that did nothing and the rage taps, which carry no element. */
export function tapsFoot(totals, d) {
  const parts = [];
  if (Number(totals?.dead) > 0) parts.push(`${count(totals.dead)} ${pl(totals.dead, d.noun, d.nouns)} in ${visits(totals.deadVisits)} did nothing`);
  if (Number(totals?.rageVisits) > 0) parts.push(`${visits(totals.rageVisits)} ${d.verb} one spot again and again`);
  return parts.length ? `${cap1(parts.join(', and '))}.` : `We saw no ${d.nouns} that did nothing.`;
}

/** A2, under the title: the job and the dates. */
export const headLine = (from, to) =>
  `How far people get down one page, what they tap, and where their finger or mouse moves. ${rangeText(from, to)}, ${zoneWords()}.`;

/** A photo the lines and the cloud can be drawn on: captured, full height known. */
export const hasPhoto = (shot) => shot?.status === 'captured' && Number(shot?.page_h) > 0 && Number(shot?.viewport_w) > 0;

/**
 * C3: when the photo was taken (the site's time), since every visit is drawn over the newest one.
 * `failed`: the photo is on record but its image did not load, so nothing is drawn on it.
 */
export function photoLine(shot, d, failed = false) {
  const at = shot?.captured_at ?? shot?.attempted_at;
  if (!hasPhoto(shot) || !at) return `We have no photo of this page ${d.on} yet.`;
  if (failed) return 'The photo of this page would not load just now, so nothing is drawn over it.';
  return `Drawn over a photo taken ${dayLabel(at.slice(0, 10))} at ${at.slice(11, 16)}. Visits before then may have seen a different page.`;
}

/** Where a depth line sits on the photo, in photo px: the bottom of the screen at that depth. */
export function lineY(depth, shot) {
  const vh = Number(shot.viewport_h) || 0;
  const ph = Number(shot.page_h) || 0;
  const first = Math.min(vh, ph);
  if (depth == null) return first;
  return Math.min(ph, first + (depth / 100) * Math.max(0, ph - vh));
}

/** The dim on the band below line i: the share of visits that never got to line i + 1. */
export function bandAlpha(rows, i) {
  const opened = rows[0].visits;
  return opened > 0 ? DIM * (1 - rows[i + 1].visits / opened) : 0;
}

export function reachCaption(reach) {
  const nd = Number(reach?.noDepth) || 0;
  const base = 'Lines mark where the bottom of the screen was when a visit got that far. They sit on the latest photo, so they are close, not exact.';
  return nd > 0 ? `${base} ${visits(nd)} sent no depth reading and count as not scrolling.` : base;
}

/** The reach card's caption; without a photo it carries the no-reading count the lines would. */
export function reachCardCaption(reach, d, withPhoto) {
  const opened = Number(reach?.opened) || 0;
  const nd = Number(reach?.noDepth) || 0;
  const head = `Of ${visits(opened)} ${d.on}, how many scrolled this far.`;
  return !withPhoto && nd > 0 ? `${head} ${count(nd)} of ${visits(opened)} sent no depth reading and count as not scrolling.` : head;
}

/**
 * The cloud's colour step for each cell, by its rank among the cells drawn:
 * at or under the median, the 90th percentile, under the 99th, and the rest.
 * [removed when published: a note that named a real site or a private business detail]
 */
export function cloudSteps(cells) {
  const ns = (cells ?? []).map((c) => Number(c[2]) || 0);
  const s = [...ns].sort((a, b) => a - b);
  const q = (p) => (s.length ? s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] : 0);
  const p50 = q(0.5);
  const p90 = q(0.9);
  const p99 = q(0.99);
  const step = (n) => (n <= p50 ? 0 : n <= p90 ? 1 : n < p99 ? 2 : 3);
  const out = (cells ?? []).map((c, i) => [c[0], c[1], step(ns[i])]);
  const top = out.reduce((m, c) => Math.max(m, c[2]), -1);
  const dark = ns.filter((_, i) => out[i][2] === top);
  return { cells: out, p50, p90, p99, darkMin: dark.length ? Math.min(...dark) : null, darkMax: dark.length ? Math.max(...dark) : null };
}

export function legendLine(steps) {
  const { darkMin: a, darkMax: b } = steps ?? {};
  if (a == null) return '';
  return a === b
    ? `The darkest spots hold ${count(a)} ${pl(a, 'position', 'positions')} each.`
    : `The darkest spots hold ${count(a)} to ${count(b)} positions each.`;
}

/** D3 in the movement view: what is drawn, what is left off, and that movement is not a tap. */
export function moveCaption(data, d) {
  const pageN = Number(data?.pageN) || 0;
  const absN = Number(data?.absN) || 0;
  const resN = Number(data?.rescaledN) || 0;
  let drawn;
  if (!pageN) drawn = `No ${d.mover} positions to draw in these dates.`;
  else if (absN && resN) drawn = `${count(pageN)} ${d.mover} positions drawn: ${count(absN)} measured on the page and ${count(resN)} placed from older visits.`;
  else drawn = `${count(pageN)} ${d.mover} ${pl(pageN, 'position', 'positions')} drawn, all ${resN ? 'placed from older visits' : 'measured on the page'}.`;
  const left = [];
  if (Number(data?.fixedN) > 0) left.push(`${count(data.fixedN)} over parts that stay put while you scroll, like a sticky bar`);
  if (Number(data?.legacyN) > 0) left.push(`${count(data.legacyN)} recorded before we stored where on the page they were`);
  const leftOff = left.length ? ` Left off: ${left.join(', and ')}.` : '';
  // Master's fix (depth below the peak) kept: the first quiet band BELOW the busiest one.
  const fold = typeof data?.foldDepthPct === 'number' ? ` ${d.Mover} movement thins out around ${data.foldDepthPct}% down the page.` : '';
  // QA-105 (Pane 5): the daily limit stops movement positions only; clicks and taps are counted from the events.
  const stopped = data?.movement_stopped_today ? ' Mouse and finger movement stopped recording for today at the daily limit; clicks and taps are still counted.' : '';
  return `${drawn}${leftOff} These are movements, not ${d.nouns}.${fold}${stopped}`;
}

export function moveCardCaption(n, d) {
  const from = `from all ${count(n)} ${d.mover} ${pl(n, 'position', 'positions')}`;
  return d.key === 'phone'
    ? `Where the finger rested, by element, ${from}. On a phone most of this is scrolling, so photos and long blocks collect the most.`
    : `Where the mouse rested, by element, ${from}. These are movements, not clicks.`;
}

/** The photo's place when there is no photo: why, when the next run is, and why no dots. */
export function noPhotoLines({ shot, path, d, n, fixedN }) {
  const why = captureState({ screenshot: shot ?? null }, { path, device: d.param });
  const ask = !shot || shot.status === 'failed';
  const nn = Number(n) || 0;
  const fx = Number(fixedN) || 0;
  const dots = nn > 0
    ? `We don’t draw the ${count(nn)} ${d.mover} ${pl(nn, 'position', 'positions')} without a photo, because dots on a blank page can’t be read.${fx > 0 ? ` ${count(fx)} of them were over parts that stay put on screen, like a sticky bar or a photo viewer.` : ''}`
    : '';
  return { why, when: ask ? run() : '', dots, ask };
}

/** G: what a visit is. */
export function footLine(short) {
  const a = `A visit is one stay on your site that opened ${short ? 'the' : 'this'} page.`;
  const b = ' Finger and mouse movement is split by screen width, not by device, so a tablet held wide counts as a computer there. Taps count links and buttons; a tap on anything else shows up only when nothing happened, as “did nothing”.';
  return short ? a : `${a}${b}`;
}

/* ---------- the start list and the picker (GET /heatmap-list) ---------- */

/** Which device a row opens on: the busier one, phones on a tie. */
export const busier = (row) => ((Number(row?.phone) || 0) >= (Number(row?.computer) || 0) ? 'mobile' : 'desktop');

export function photoWord(row) {
  const ph = row?.photoPhone === 'captured';
  const co = row?.photoComputer === 'captured';
  return ph && co ? 'Both' : ph ? 'Phone only' : co ? 'Computer only' : 'None yet';
}

export function startFoot(list, shown = (list?.pages ?? []).length) {
  const total = Number(list?.pagesTotal) || 0;
  if (shown >= total) return total === 1 ? '1 page listed.' : `All ${count(total)} pages listed.`;
  return `${count(shown)} of ${count(total)} pages listed. Search finds the other ${count(total - shown)}.`;
}

export function pickerFoot(list) {
  const total = Number(list?.pagesTotal) || 0;
  const len = (list?.pages ?? []).length;
  return len < total
    ? `${count(len)} of ${count(total)} pages, busiest first. Type to search all ${count(total)}.`
    : `All ${count(total)} ${pl(total, 'page', 'pages')}, busiest first.`;
}

export const optionNote = (row) =>
  `${visits(row?.visits)}${!row?.photoPhone && !row?.photoComputer ? ' · no photo yet' : ''}`;

/**
 * Which device a page opens on (master's fix #4, now counted in visits): the
 * one asked for when it has visits, else the busier one. A phone-only page
 * opens on the phone even when the link asked for a computer.
 */
export function deviceFor(row, prefer) {
  const ph = Number(row?.phone) || 0;
  const co = Number(row?.computer) || 0;
  if (DEVICE[prefer] && (prefer === 'mobile' ? ph : co) > 0) return prefer;
  if (!ph && !co) return DEVICE[prefer] ? prefer : 'mobile';
  return ph >= co ? 'mobile' : 'desktop';
}

/** The view the URL carries (&view=): reach (the default), taps or move. */
export const viewOf = (v) => (v === 'taps' || v === 'move' ? v : 'reach');
