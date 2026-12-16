// CVL-916 — "AI at work", the room's logic (no React, no fetch).
//
// The room starts and reads what the SEO room already starts and reads: GET /seo/flow (the automatic chain's steps
// with their counts), /seo/overview and /seo/opportunities. This file turns those answers into what the desk shows.
// NO NUMBER IS MADE HERE: every figure in a line or a card is one the read returned, and a step whose count the read
// did not give gets no line at all.
//
// WHICH RUN A STEP BELONGS TO. /seo/flow's audit step is always the newest audit's, but its other steps are the last
// chain run's, and the chain picks a finished audit up on its own clock. So for a job followed here (`run`, the id of
// the audit it started) the other steps count only once the read says they are that audit's (`crawlRunId`). The run
// is told by the reads' own ids, never by a clock.
import { DAILY_LIMIT, DESK, EVIDENCE, GROUPS } from '../../../../../packages/db/src/owner-words';
import { pathOf } from '../seo/room/format';
import { todoTitle } from './todoView';

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const count = (n, one, many) => `${Number(n).toLocaleString('en-US')} ${Number(n) === 1 ? one : many}`;
const U = DESK.units;

/** A job followed here is watched this long, from when its audit ends, for the chain to pick that audit up. */
export const WATCH_MS = 30 * 60_000;

/**
 * Each step of the chain: the pane it belongs to, its own count, and the label that count has ONE clear source for.
 * Three counts are of things Convertlyft itself made (the searches list, the to-dos, the briefs): none of the five
 * labels would be true of them, so they carry none.
 */
const STEPS = {
  crawl: { pane: 'audit', n: (c) => c?.pages, unit: [U.page, U.pages], label: EVIDENCE.indexedScan },
  enrich: { pane: 'google', n: (c) => c?.keywords, unit: [U.search, U.searches], label: null },
  competitors: { pane: 'google', n: (c) => c?.found, unit: [U.site, U.sites], label: EVIDENCE.indexedGoogle },
  opportunities: { pane: 'google', n: (c) => c?.total, unit: [U.todo, U.todos], label: null },
  briefs: { pane: 'google', n: (c) => c?.ready, unit: [U.brief, U.briefs], label: null },
};
/** Neither stopped nor waiting. */
const FINE = ['done', 'running', 'not-started'];
/** A chain run that will not move again (apps/web/seo-flow-chain.mjs). */
const RUN_ENDED = ['done', 'failed', 'waiting-for-cap', 'superseded'];

/** Every pane, in the order a new desk shows them (the mockup's: Main funnel, Pages on Google, the visits that stopped). */
// Persona round 2 (17 Nov): This week (plan) takes the Overview's third place; Visits that stopped is one press away.
export const PANES = ['funnel', 'google', 'plan', 'visits', 'audit', 'traffic'];
/** Off the desk until asked for ("Add a pane", or a job that reads them): the site audit and where visits came from. */
export const PANES_OFF = ['visits', 'audit', 'traffic'];

/** The steps this desk may show for `run`: all on file when no job is followed; else the audit, and the rest once they are that audit's. */
function stepsOf(flow, run) {
  const mine = run == null || flow?.crawlRunId === run;
  return (flow?.steps ?? []).filter((s) => STEPS[s.step] && (s.step === 'crawl' || mine));
}

/**
 * A step in words. Finished: its own count. Running: what it is doing. Stopped: its name and its own plain reason
 * (the SEO room shows the same). Waiting: what it waits for, in OUR words: the stored reason of a waiting step names a
 * tool or is a log line, and is never shown.
 */
function words(s, d) {
  const step = DESK.steps[s.step];
  if (s.status === 'done') return fill(DESK.lines[s.step], { n: count(d.n(s.counts), ...d.unit) });
  if (s.status === 'running') {
    const pages = Number(s.counts?.pages);
    return s.step === 'crawl' && pages > 0 ? fill(DESK.now.crawlPages, { n: count(pages, U.page, U.pages) }) : DESK.now[s.step];
  }
  if (s.status === 'failed') return fill(DESK.stopped, { step, reason: s.reason && !/cvl_/.test(s.reason) ? s.reason : DESK.noReason });
  if (s.status === 'waiting-for-cap') return `${fill(DESK.waitingLimit, { step })} ${DAILY_LIMIT.comesBack}`;
  return fill(DESK.waitingYou, { step });
}

/**
 * "What they did": one line per step of /seo/flow, in the order the chain runs, then Search Console's own.
 * @param {{ steps?: any[], searchConsole?: any, crawlRunId?: string | null } | null | undefined} flow
 * @param {string | null} [run] the audit run a job started here belongs to; none reads the steps on file as they are
 * @returns {{ key: string, pane: string, state: 'done' | 'working' | 'stopped' | 'waiting', text: string, label: string | null, at: string | null }[]}
 */
export function deskLines(flow, run) {
  const out = [];
  for (const s of stepsOf(flow, run)) {
    const d = STEPS[s.step];
    if (s.status === 'not-started') continue;
    const done = s.status === 'done';
    if (done && !Number.isFinite(d.n(s.counts))) continue; // no count from the read, no claim from us
    const state = done ? 'done' : s.status === 'running' ? 'working' : s.status === 'failed' ? 'stopped' : 'waiting';
    out.push({ key: s.step, pane: d.pane, state, text: words(s, d), label: done ? d.label : null, at: done ? s.finishedAt ?? null : null });
  }
  const sc = flow?.searchConsole;
  if (sc?.status === 'done' && Number.isFinite(sc.keywords)) {
    out.push({ key: 'searchConsole', pane: 'google', state: 'done', text: fill(DESK.lines.searchConsole, { n: count(sc.keywords, U.search, U.searches) }), label: EVIDENCE.indexedConsole, at: sc.dataThrough ?? null });
  }
  return out;
}

/** A job is running while any step runs. */
export const deskWorking = (flow) => (flow?.steps ?? []).some((s) => s.status === 'running');

/**
 * A job following audit `run` has nothing more to show: its audit stopped, or one of its own steps stopped or waits,
 * or its run has ended as the read says (`runStatus`). Not "its to-dos are chosen": the chain moves on its own clock,
 * and between two of its turns the next step reads as not started. A brief still being made reads as running by itself.
 * @param {{ steps?: any[], crawlRunId?: string | null, runStatus?: string | null } | null | undefined} flow
 * @param {string | null} [run]
 */
export function deskSettled(flow, run) {
  const steps = flow?.steps ?? [];
  if (steps.some((s) => s.step === 'crawl' && !FINE.includes(s.status))) return true;
  if (run == null || flow?.crawlRunId !== run) return false; // the chain has not picked this audit up yet
  return steps.some((s) => STEPS[s.step] && !FINE.includes(s.status)) || RUN_ENDED.includes(flow.runStatus);
}

/**
 * Whether the room asks for news: while something runs, or while a job started here (`job`: when, and its audit run
 * once known; the room restarts `at` when the audit ends) waits for the chain to pick its audit up, and that for
 * WATCH_MS at most. Otherwise never.
 * @param {{ steps?: any[], crawlRunId?: string | null, runStatus?: string | null } | null | undefined} flow
 * @param {{ crawlRunning?: boolean, job?: { at: number, run: string | null } | null, now?: number }} [o]
 */
export function deskAsking(flow, { crawlRunning = false, job = null, now = Date.now() } = {}) {
  if (crawlRunning || deskWorking(flow)) return true;
  return Boolean(job) && !deskSettled(flow, job.run) && now - job.at < WATCH_MS;
}

/**
 * Found unlocks: with no job followed, at once; for a job, when the to-dos of ITS run are chosen.
 * @param {{ steps?: any[], crawlRunId?: string | null, runStatus?: string | null } | null | undefined} flow
 * @param {string | null} [run]
 */
export function deskChosen(flow, run) {
  if (run == null) return true;
  return flow?.crawlRunId === run && (flow?.steps ?? []).some((s) => s.step === 'opportunities' && s.status === 'done');
}

/**
 * The name tag: 'here' on the pane of the running step, 'was' on a pane whose steps are done, null on one not reached.
 * @param {{ steps?: any[], crawlRunId?: string | null, runStatus?: string | null } | null | undefined} flow
 * @param {string | null} [run]
 */
export function deskPresence(flow, run) {
  const out = { audit: null, google: null };
  for (const s of stepsOf(flow, run)) {
    const pane = STEPS[s.step].pane;
    if (s.status === 'running') out[pane] = 'here';
    else if (s.status === 'done' && !out[pane]) out[pane] = 'was';
  }
  return out;
}

/** The sentence at the top: working, or else the read's own sentence (the SEO Overview's), or else nothing yet. */
export const deskAnswer = (working, sentence) => (working ? DESK.answerWorking : sentence || DESK.answerIdle);

/**
 * Where a ranked row's reason came from, by the kinds the list writes (apps/web/seo-flow-opportunities.mjs): a Search
 * Console near-miss, a check of Google's results (gap), or the data source's estimate (expansion, question). A row the
 * owner added, or a kind this does not know, carries no label: none would be known to be true. The list also appends
 * "; hard to win now (difficulty N, …)" to a row of any kind: that figure is the data source's, so such a row is an
 * Estimate whatever its kind.
 */
const LABELS = { 'near-miss': EVIDENCE.indexedConsole, gap: EVIDENCE.indexedGoogle, expansion: EVIDENCE.modelled, question: EVIDENCE.modelled };

/**
 * Found: the top three rows of /seo/opportunities, in the list's own words. `todo` is the title "Add to What to do"
 * would add and `key` makes a second add the same to-do (POST /connect/todos/add).
 */
export function deskFound(opportunities) {
  return (opportunities?.rows ?? []).slice(0, 3).map((r) => ({
    key: `desk:${r.keyword}`,
    tag: GROUPS.grow,
    text: fill(DESK.found.search, { keyword: r.keyword, reason: String(r.reason ?? '').replace(/\.$/, '') }),
    label: /; hard to win now \(difficulty \d+/.test(String(r.reason ?? '')) ? EVIDENCE.modelled : LABELS[r.kind] ?? null,
    todo: todoTitle(r.pageUrl ? fill(DESK.found.todoImprove, { page: pathOf(r.pageUrl), keyword: r.keyword }) : fill(DESK.found.todoCreate, { keyword: r.keyword })),
  }));
}

/** Typed words to a job. One job for now; anything else is none, and nothing is sent anywhere. */
export const matchJob = (text) => (/traffic|visit|seo|google|rank|search/i.test(String(text ?? '')) ? 'traffic' : null);

// ---- the panes: which are shown, in what order, and whether one fills the desk ----

export const deskStart = () => ({ order: [...PANES], off: [...PANES_OFF], full: null, size: {} });

/** CVL-942: the owner sizes a pane, one way at a time: `{ w: 'half' | 'full' }` or `{ h: 'normal' | 'tall' }`. */
export const paneSize = (d, id, size) => ({ ...d, size: { ...d.size, [id]: { ...d.size?.[id], ...size } } });

/**
 * How big a pane is drawn. A size the owner set wins; unset, the desk as it was: one pane alone, or the third of
 * three, across both columns; `big` (a room opened as a pane) starts full width and tall.
 */
export function paneSpan(d, id, shown, big = false) {
  const set = d.size?.[id] ?? {};
  const across = big || shown.length === 1 || (shown.length === 3 && shown.indexOf(id) === 2);
  return { w: set.w ?? (across ? 'full' : 'half'), h: set.h ?? (big ? 'tall' : 'normal') };
}

/**
 * Owner, 17 Nov (persona review ui-5: adding a fourth pane turned the third from full width to half in one frame): the
 * panes showing, written down at the size they show, so a pane put on or taken off moves no other pane's size.
 */
export function keepSizes(d, bigOf = () => false) {
  const shown = panesShown(d);
  const size = { ...d.size };
  for (const id of shown) size[id] = paneSpan(d, id, shown, bigOf(id));
  return { ...d, size };
}

/** The panes on the desk now, in order. */
export const panesShown = (d) => (d.full ? [d.full] : d.order.filter((p) => !d.off.includes(p)));

export const paneOff = (d, id) => ({
  ...paneSeen(d, id), off: d.off.includes(id) ? d.off : [...d.off, id], full: d.full === id ? null : d.full,
});

/** A pane put back, or put on a worksheet that never had it (CVL-942), goes last. */
export const paneOn = (d, id) => (d.off.includes(id) || !d.order.includes(id) ? { ...d, off: d.off.filter((p) => p !== id), order: [...d.order.filter((p) => p !== id), id] } : d);

// Owner, 17 Nov ("add pane" automated; said when it happens): a pane Convertlyft put on itself is listed in `added`
// (absent until one is) and tagged until the owner uses it. One already showing is not put on again, so not tagged.
export const paneAdded = (d, id) => {
  const on = paneOn(d, id);
  return on === d ? d : { ...on, added: [...(d.added ?? []).filter((p) => p !== id), id] };
};
export const paneSeen = (d, id) => (d.added?.includes(id) ? { ...d, added: d.added.filter((p) => p !== id) } : d);

/**
 * CVL-942: the rows a worksheet needs for these sizes, placed in two columns as the grid places them (in order, each in
 * the first spot after the last placed that fits; never back-filled). Up to two rows fit the screen; more scroll.
 * @param {{ w: 'half' | 'full', h: 'normal' | 'tall' }[]} spans
 */
export function deskRows(spans) {
  const used = [];
  const free = (r, c, w, h) => {
    for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (used[y]?.[x]) return false;
    return true;
  };
  let r = 0;
  let c = 0;
  let rows = 0;
  for (const s of spans) {
    const w = s.w === 'full' ? 2 : 1;
    const h = s.h === 'tall' ? 2 : 1;
    for (;;) {
      if (c + w > 2) { r += 1; c = 0; continue; }
      if (free(r, c, w, h)) break;
      c += 1;
    }
    for (let y = r; y < r + h; y++) { used[y] ??= [false, false]; for (let x = c; x < c + w; x++) used[y][x] = true; }
    rows = Math.max(rows, r + h);
    c += w;
  }
  return rows;
}

export const paneFill = (d, id) => ({ ...d, full: d.full === id ? null : id });

export function paneSwap(d, a, b) {
  const shown = panesShown(d);
  if (a === b || !shown.includes(a) || !shown.includes(b)) return d;
  return { ...d, order: d.order.map((p) => (p === a ? b : p === b ? a : p)) };
}

/** The shown pane before (-1) or after (1) this one, or null at the edge. */
export function paneNext(d, id, dir) {
  const shown = panesShown(d);
  const at = shown.indexOf(id);
  return at < 0 ? null : shown[at + dir] ?? null;
}
