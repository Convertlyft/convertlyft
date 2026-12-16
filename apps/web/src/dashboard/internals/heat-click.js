import { RESULTS } from '../../../../../packages/db/src/owner-words';
import { dayLabel } from './homeFormat';
import { channelName } from './analyticsModel';
import { isRecRecording, recHasPage } from './rec-player-view';
// F3 (SPEED-SCALE-BUILD) — the click map's words and reads. Pure, tested in heat-click-f3.test.ts.

/** The room's read for one page and device (server.mjs '/heat-click'). */
export const heatClickUrl = ({ ws, path, device, from, to, kind = 'click', segment = {} }) =>
  `/heat-click?${new URLSearchParams({ ws, path, device, kind, from, to, ...segmentQuery(segment) })}`;

const n = (v) => Number(v ?? 0).toLocaleString('en-US');
// A phone is tapped, a computer clicked (DEVICE in heatmapPage.js); the click words are the default.
const CLICK = { noun: 'click', nouns: 'clicks', verb: 'clicked' };
const TAP = { noun: 'tap', nouns: 'taps', verb: 'tapped' };

/** "N clicks from M sessions · snapshot from {day}" — every number from the read. */
/** QA-105: said instead of "0 clicks" while the site's tag sends no click positions (no heatmap lane yet). */
export const NOT_RECORDING = 'Heatmaps are not recording click positions on this site yet, so there is nothing to draw here.';

/** @param {any} data @param {string | null} [snapshotAt] @param {string | null} [rangeFrom] the range's first day @param {{ noun: string, nouns: string }} [d] a phone's taps or a computer's clicks */
export function clickStatus(data, snapshotAt, rangeFrom = null, d = CLICK) {
  // QA-105: a site with no click positions is not measured as 0 — its tag is not recording them. QA-111: a site that
  // stopped keeps the real counts of the range, and says when the positions stop.
  if (data && data.recording === false && !Number(data.clicks)) return NOT_RECORDING;
  if (!data || !Number(data.clicks)) return null;
  const stopped = data.recording === false && data.last_day ? ` · no new ${d.nouns} recorded since ${dayLabel(data.last_day)}` : '';
  // Owner bug 10-19: the map's clicks may start after the range does (the click rollups were first built 13 Oct and
  // never backfilled), so it says its own window: "since 13 Oct", never a silent shorter count beside the summary's.
  const since = data.since && rangeFrom && String(data.since) > String(rangeFrom).slice(0, 10) ? ` since ${dayLabel(data.since)}` : '';
  // QA-105: a sampled site keeps the click positions of 1 visit in K. The count is scaled and said as an estimate, and
  // the line says the sample, so the dots are never read as every click. (The daily limit stops movement positions
  // only, never these counts: moveCaption says it.)
  const sample = Number(data.sample);
  if (sample > 0 && sample < 1) {
    const scaled = data.clicks_scaled != null ? Number(data.clicks_scaled) : Math.round(Number(data.clicks) / sample);
    const some = Number(data.sample_max) >= 1 ? (Number(data.sample_days) === 1 ? ' in some hours' : ' on some days') : '';
    return `about ${n(scaled)} ${d.nouns}${since}, counted from about 1 in ${Math.round(1 / sample)} visits${some}${stopped}`;
  }
  const clicks = Number(data.clicks) === 1 ? `1 ${d.noun}` : `${n(data.clicks)} ${d.nouns}`;
  const sessions = Number(data.sessions) === 1 ? '1 visit' : `${n(data.sessions)} visits`;
  // F7: a segmented side has no session count (the sketch is per page, device and kind only).
  const from = data.segmented || data.sessions == null ? 'in this segment'
    : data.sessions_estimated ? `from about ${sessions} (estimated from a sample of them)` : `from ${sessions}`;
  const day = snapshotAt ? String(snapshotAt).slice(0, 10) : null;
  return (day ? `${clicks}${since} ${from} · snapshot from ${day}` : `${clicks}${since} ${from}`) + stopped;
}

/** Said under the map when some clicked elements are not on the snapshot page. */
export function missingLine(found, total) {
  if (!total || found >= total) return null;
  const missing = total - found;
  return `${missing === 1 ? '1 clicked element is' : `${n(missing)} clicked elements are`} not on this snapshot (a menu or popup that was closed, or a part of the page that changed). Another snapshot may show ${missing === 1 ? 'it' : 'them'}.`;
}

/** F4: the map types, in the order the room offers them. Scroll draws the reach read instead of clicks. */
export const MAP_MODES = [
  { key: 'click', label: 'All clicks' },
  { key: 'rage', label: 'Rage' },
  { key: 'dead', label: 'Dead' },
  { key: 'error', label: 'Error' },
  { key: 'first', label: 'First' },
  { key: 'scroll', label: 'Scroll' },
];

/** CVL-473: the map's heading (and the section's accessible name) names the map on screen; the Scroll map read "Taps on
 *  the page". The scroll map counts visits, so it says visits. `d` is a DEVICE entry. */
export function mapHeading(mode, d) {
  if (mode === 'scroll') return 'How far down the page each visit scrolled';
  if (mode === 'error') return `${d.Nouns} an error followed`;
  const kind = { rage: 'Rage ', dead: 'Dead ', first: 'First ' }[mode];
  return kind ? `${kind}${d.nouns} on the page` : `${d.Nouns} on the page`;
}

/** The scroll map's line: visits that opened the page, and the average screen bottom. */
export function scrollStatus(reach) {
  if (!reach || !Number(reach.opened)) return null;
  const opened = Number(reach.opened) === 1 ? '1 visit opened this page' : `${n(reach.opened)} visits opened this page`;
  return reach.fold ? `${opened} · the average screen ends ${n(reach.fold)} px down` : opened;
}

/** The hover readout: a share the player read off the reach curve. */
export const hoverLine = (share) => (share == null ? null : `${share}% of visits got this far down`);

const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);

/**
 * F5: the ranked list's rows, every number with its denominator. `labels` are the element's words on
 * the snapshot (from the player), keyed by the key's beta hash; null = not on this snapshot.
 */
export function listRows(list, labels, totalClicks, d = CLICK) {
  return (list ?? []).map((r) => {
    const hash = String(r.el).split('.')[1] ?? '';
    const label = labels && hash in labels ? labels[hash] : undefined;
    return {
      el: r.el,
      hash,
      label: label === '' ? 'A box with no words' : label ?? null,
      hidden: label === null,
      clicksLine: `${n(r.clicks)} ${Number(r.clicks) === 1 ? d.noun : d.nouns} · ${pct(r.clicks, totalClicks)}% of ${n(totalClicks)} on this page`,
      convLine: r.converted == null
        ? `${n(r.visitors)} ${Number(r.visitors) === 1 ? 'visitor' : 'visitors'} ${d.verb} it; at this volume we can’t yet say how many ${RESULTS.unknown.did}`
        : `${n(r.converted)} of the ${n(r.visitors)} ${Number(r.visitors) === 1 ? 'visitor' : 'visitors'} who ${d.verb} it ${RESULTS.unknown.did} (${pct(r.converted, r.visitors)}%)`,
      sessions: Number(r.sessions ?? 0),
      watchLine: Number(r.sessions) === 1 ? `Watch the 1 visit that ${d.verb} this` : `Watch the ${n(r.sessions)} visits that ${d.verb} this`,
    };
  });
}

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** F7: two weeks either side of a change marker's day: before ends the day before, after starts on it. */
export function aroundMarker(at) {
  return { before: { from: addDays(at, -14), to: addDays(at, -1) }, after: { from: at, to: addDays(at, 13) } };
}

/** CVL-642: the click map's channel segment, in Traffic's rows and words (channel-sql.mjs TRAFFIC_SOURCES): the two AI
 *  codes are one row (heat-sql.mjs reads 'ai_tools' as both). Free shopping listings and "We couldn't tell" are left
 *  out: Traffic shows the first only where a site has such visits, and the click rollup keeps no count to say so. */
export const HEAT_CHANNELS = ['paid', 'direct', 'organic_search', 'social', 'campaign', 'ai_tools', 'referral', 'email']
  .map((value) => ({ value, label: channelName(value) }));

/** F7: a side's optional segments as query parameters (only the ones set). */
export function segmentQuery(seg = {}) {
  const out = {};
  for (const k of ['channel', 'campaign', 'visitor', 'country']) if (seg[k]) out[k] = seg[k];
  return out;
}

/**
 * F8: a plain-English summary across devices, built by code from the two devices' reads. Every
 * sentence carries its count and its denominator, and `figures` holds every number it uses under the
 * name the sentence says, so cvl_check_claim can certify each sentence against them (tested).
 */
export function summarize(phone, computer) {
  const figures = {};
  const lines = [];
  const side = (key, word, d, w) => {
    if (!d || !Number(d.clicks)) return null;
    figures[`${key}_clicks`] = Number(d.clicks);
    if (d.sessions != null && !d.segmented) figures[`${key}_sessions`] = Number(d.sessions);
    const top = (d.list ?? d.elements ?? [])[0];
    const s = d.sessions != null && !d.segmented ? ` from ${n(d.sessions)} ${Number(d.sessions) === 1 ? 'visit' : 'visits'}` : '';
    lines.push(`On ${word}, this page had ${n(d.clicks)} ${Number(d.clicks) === 1 ? w.noun : w.nouns}${s}.`);
    if (top && Number(top.clicks) > 0) {
      const share = pct(top.clicks, d.clicks);
      figures[`${key}_top_element_clicks`] = Number(top.clicks);
      figures[`${key}_top_element_share`] = share;
      lines.push(`On ${word}, the top element took ${n(top.clicks)} of the ${n(d.clicks)} ${w.nouns} (${share}%).`);
      if (top.converted != null && Number(top.visitors) > 0) {
        figures[`${key}_top_element_visitors`] = Number(top.visitors);
        figures[`${key}_top_element_converted`] = Number(top.converted);
        lines.push(`On ${word}, ${n(top.converted)} of the ${n(top.visitors)} visitors who ${w.verb} the top element ${RESULTS.unknown.did}.`);
      }
    }
    return true;
  };
  const p = side('phone', 'phones', phone, TAP);
  const c = side('computer', 'computers', computer, CLICK);
  if (!p && !c) return null;
  if (!p) lines.unshift('No phone taps in these dates.');
  if (!c) lines.push('No computer clicks in these dates.');
  return { lines, figures };
}

/**
 * CVL-388 (cro.cold-cta's Show me): the page's ways to act, outlined on the map, and what they got.
 * `actions` is the player's list ([{ label, clicks }]); `read` the /heat-click answer. Every number comes from that one
 * read, so the counts share one window (#1059 PRE-PASS: click data can start later than the range — prod's from
 * 2026-10-13 — so the evidence's visit count is never set against them). `since` (Pane 1, #1056) names that start when
 * it is after the range's; `recording` and `sample` (#1056/#1057) are honoured once the server sends them.
 */
/** @param {any[] | null} actions @param {any} d @param {any} read @param {string | null} [rangeFrom] the range's first day */
export function actionsLine(actions, d, read, rangeFrom = null) {
  if (!actions) return null;
  if (actions.length === 0) return 'We found no buy, book or contact button on this snapshot of the page.';
  const pageClicks = Number(read?.clicks) || 0;
  // No clicks recorded on the page at all (or none kept): a zero on its buttons says nothing about people.
  if (pageClicks <= 0) return `These are the page’s ways to act. No ${d.nouns} are recorded on this page ${d.on} in these dates, so we can’t say how many reached them.`;
  const total = actions.reduce((s, a) => s + (Number(a.clicks) || 0), 0);
  // As clickStatus says it: only when the click data starts after the range does.
  const since = read?.since && rangeFrom && String(read.since) > String(rangeFrom).slice(0, 10) ? ` since ${dayLabel(read.since)}` : '';
  // QA-111 (Pane 5): a site that stopped recording counted only up to its last day; the zeros cover those days only.
  const upTo = read?.recording === false && read?.last_day ? ` up to ${dayLabel(read.last_day)}` : '';
  const sample = Number(read?.sample);
  if (sample > 0 && sample < 1) {
    const one = Math.round(1 / sample);
    return total === 0
      ? `None of the ${d.nouns} we counted on this page${since}${upTo} landed on these (counted from about 1 in ${one} visits ${d.on}).`
      : `These got ${pct(total, pageClicks)}% of the ${d.nouns} we counted on this page${since}${upTo} (counted from about 1 in ${one} visits ${d.on}).`;
  }
  const visits = Number(read?.sessions) || 0;
  const from = visits > 0 && !read?.segmented ? `, from ${n(visits)} ${visits === 1 ? 'visit' : 'visits'}` : '';
  const of = `${n(pageClicks)} ${pageClicks === 1 ? d.noun : d.nouns} ${d.on}${since}${upTo ? ` counted${upTo}` : ''}${from}`;
  if (total === 0) return `No one ${d.verb === 'tapped' ? 'taps' : 'clicks'} these: 0 of the page’s ${of}.`;
  return `These got ${n(total)} of the page’s ${of}.`;
}

/** One outlined way to act: its words and its clicks ("Add to cart · 0 taps"). */
export const actionRow = (a, d) => `${a.label} · ${n(a.clicks)} ${Number(a.clicks) === 1 ? d.noun : d.nouns}`;

/** QA-118: the share of the clicks a snapshot shows (by clicks when the player counts them, else by elements); 1 = all. */
const shown = (score) => (score.tapsTotal ? score.taps / score.tapsTotal : score.total ? score.found / score.total : 1);

/**
 * CVL-526: the most different snapshots the click map draws while it is choosing on its own. Each one is one /replay read
 * (live 10-27: five reads on one open, none showing every click): the server's first choice (heat-sql.mjs: the
 * recordings of most uploads, newest first) and, when that misses clicks, one more. A recording with no page is read but
 * never drawn (skipEmpty scores it -1), so it adds a read and does not use up a try. Change snapshot and the search for
 * one element (readyStep's seek) still reach every snapshot kept.
 */
export const AUTO_TRIES = 2;

/**
 * Owner bug 10-19, part 2: which snapshot the click map shows next while it is choosing on its own. `scores` maps each
 * snapshot tried to the share of the CLICKS found on it (QA-118: a drawer-open snapshot showing only the cookie button
 * had scored like the page itself when elements were counted). Missing some, with an untried snapshot left and fewer
 * than AUTO_TRIES drawn: try that one; otherwise settle on the best and stop choosing. On a tie it stays on the snapshot
 * just drawn, so nothing is rebuilt for no gain; between two older ones, the earlier.
 * @param {Map<number, number>} scores @param {number} pick @param {number} count
 * @param {{ found: number, total: number, taps?: number, tapsTotal?: number }} score
 * @returns {{ pick: number, done: boolean }}
 */
export function nextSnapshot(scores, pick, count, score) {
  scores.set(pick, shown(score));
  let untried = -1;
  for (let i = 0; i < count; i++) if (!scores.has(i)) { untried = i; break; }
  const drawn = [...scores.values()].filter((v) => v >= 0).length;
  if (shown(score) < 1 && untried >= 0 && drawn < AUTO_TRIES) return { pick: untried, done: false };
  const best = [...scores.entries()].sort((a, b) => b[1] - a[1] || Number(b[0] === pick) - Number(a[0] === pick) || a[0] - b[0])[0]?.[0] ?? pick;
  return { pick: best, done: true };
}

/**
 * CVL-517 (owner, 10-27: the page flickered on open): the click map's ONE frame is mounted again only for another map
 * type or a page stopped at an element, never for another snapshot (each one tried had mounted a new frame).
 * @param {{ mode: string, stopAt: string | null }} v
 */
export const clickFrameKey = ({ mode, stopAt }) => `${mode}|${stopAt ?? ''}`;

/**
 * CVL-517: what the click map does with the player's report on the snapshot it just drew in its one, hidden frame:
 * draw `pick` next in the same frame, or show this one (`final`). `done` ends the auto search (nextSnapshot); `found`
 * says whether the element looked for (`seek`) is on the snapshot shown.
 * @param {{ auto: boolean, seek: string | null, pick: number, count: number, scores: Map<number, number>,
 *   score: { found: number, total: number, taps?: number, tapsTotal?: number }, labels: Record<string, string | null> }} v
 * @returns {{ pick: number | null, final: boolean, done: boolean, found?: boolean }}
 */
export function readyStep({ auto, seek, pick, count, scores, score, labels }) {
  if (seek) {
    if (labels[seek] != null) return { pick: null, final: true, done: false, found: true };
    return pick + 1 < count ? { pick: pick + 1, final: false, done: false } : { pick: null, final: true, done: false, found: false };
  }
  if (!auto) return { pick: null, final: true, done: false };
  const next = nextSnapshot(scores, pick, count, score);
  return next.pick !== pick ? { pick: next.pick, final: false, done: next.done } : { pick: null, final: true, done: next.done };
}

/**
 * CVL-517 review: whether the player's report is on the draw the map sent last (`seq`), never an earlier one that
 * finished late after the map moved on.
 * @param {{ type?: string, seq?: unknown }} msg @param {number} seq
 */
export const isCurrentReady = (msg, seq) => Number(msg?.seq) === seq;

/**
 * CVL-473: the snapshot at `pick` holds no page (its visit left before the page was recorded), so it scores below any
 * other and the map moves on: to the next untried one, else the best one scored, else null (none holds the page).
 * @param {Map<number, number>} scores @param {number} pick @param {number} count
 */
export function skipEmpty(scores, pick, count) {
  scores.set(pick, -1);
  for (let i = 1; i < count; i++) if (!scores.has((pick + i) % count)) return (pick + i) % count;
  const best = [...scores.entries()].filter(([, v]) => v >= 0).sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return best ? best[0] : null;
}

/**
 * CVL-473: what the map does with a fetched snapshot's /replay body: draw it (`rec`, null when it is no /rec.js recording
 * with uploads), move on to `next` when it holds no page, or stop (`none`) when no snapshot holds the page.
 * @param {any} body @param {Map<number, number>} scores @param {number} pick @param {number} count
 */
export function snapshotOutcome(body, scores, pick, count) {
  const rec = isRecRecording(body) && (body.uploads ?? []).length > 0;
  if (rec && !recHasPage(body.uploads)) {
    const next = skipEmpty(scores, pick, count);
    return next == null ? { none: true } : { next };
  }
  return { rec: rec ? body : null };
}

/**
 * QA-118: said when the snapshot shown holds under half of the clicks counted, so an empty-looking map is never read as
 * "no one clicked here". #1900 review: "no kept recording" only when every kept one was looked at (the search stops at
 * AUTO_TRIES), else how many were.
 * @param {{ taps: number, tapsTotal: number } | null} score @param {number} count snapshots kept
 * @param {{ nouns: string }} d @param {number} looked snapshots looked at (all of them when not given)
 */
export function fewTapsLine(score, count, d, looked = count) {
  if (!score || !score.tapsTotal || score.taps / score.tapsTotal >= 0.5) return null;
  const share = pct(score.taps, score.tapsTotal);
  if (looked < count) return `This one shows where ${share}% of these ${d.nouns} landed. We checked ${looked} of the ${count} kept recordings: Change snapshot to look at the others.`;
  return count > 1
    ? `No kept recording of this page shows most of these ${d.nouns} as people saw them: this one shows where ${share}% of them landed. Change snapshot to look at the others.`
    : `The only kept recording of this page shows where ${share}% of these ${d.nouns} landed; the rest were on parts of the page it does not show.`;
}
