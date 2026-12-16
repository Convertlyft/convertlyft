// REPLAYS, REDESIGNED (app audit 2026-09-30, 04-understand/replays, critic round 2).
// One recording played from the moment a link points at, in plain words. Every
// sentence and decision the player page makes, from /replay, /session, /flags and
// /insights as they answer — pure, so apps/web/tests/replays-redesign.test.ts pins
// each one without a DOM. The components only render what these return.
import { REPLAY_RETENTION_DAYS } from '../../../../../packages/db/src/replay-retention';
import { channelName } from './analyticsModel';
import { clickIdLabel } from './pathInsights';
import { findNode, frameAt, frictionMoments } from './replay-frames';
import { jumpTo } from './replay-room';
import { wallMs, zoneIso } from './reportZone';

/** The tracker waits this long for the page to answer before it sends a dead click
 *  (packages/tracker/src/tracker.ts DEAD_CLICK_MS; the test holds the two equal). */
export const DEAD_CLICK_MS = 2_500;
/** A link opens this long before the moment it names, so the owner sees it coming. */
export const LEAD_IN_MS = 3_000;
/** A dead click snaps to a tap the recording holds within this much of it. */
const SNAP_MS = 1_000;
export const RETENTION_DAYS = REPLAY_RETENTION_DAYS;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;
const full = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many) => `${full(n)} ${n === 1 ? one : many}`;

/** The player's own clock: m:ss, h:mm:ss past an hour. */
export function clock(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const s = String(total % 60).padStart(2, '0');
  const m = Math.floor(total / 60);
  return m < 60 ? `${m}:${s}` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${s}`;
}

const dayOf = (iso) => {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};
/** The site's wall clock "YYYY-MM-DD HH:MM" (as /session and /replay send it, K2) as a UTC-read Date. */
const wall = (s) => {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/.exec(String(s ?? ''));
  return m ? Date.parse(`${m[1]}T${m[2]}:00Z`) : NaN;
};

/** "2026-09-26 06:18" → "Sep 26, 06:18" (the site's time, as stored). */
export function shortWhen(s) {
  const t = wall(s);
  return Number.isNaN(t) ? '' : `${dayOf(t)}, ${String(s).slice(11, 16)}`;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function visitTitle(startedAt, paths) {
  const list = (paths ?? []).filter(Boolean);
  const route = list.length > 1 && list[list.length - 1] !== list[0] ? `${list[0]} → ${list[list.length - 1]}` : (list[0] ?? '');
  return [shortWhen(startedAt), route].filter(Boolean).join(' · ');
}

// [removed when published: a note that named a real site or a private business detail]
// before it, every iPhone was stored as a tablet (782b5cb4).
const DEVICE_FIX_AT = Date.parse('2026-10-04T09:42:00Z');

export function deviceWords(session) {
  const d = session?.device;
  if (d === 'tablet' && wallMs(session?.started_at ?? '') < DEVICE_FIX_AT) return { words: 'Phone or tablet', touch: true };
  const words = { desktop: 'Computer', mobile: 'Phone', tablet: 'Tablet' }[d] ?? 'Device not known';
  return { words, touch: d === 'mobile' || d === 'tablet' };
}

/** The channel as Analytics names it, and which ad click brought them. */
export function channelWords(session) {
  const name = session?.channel ? channelName(session.channel) : 'Not recorded';
  const click = session?.channel === 'paid' ? clickIdLabel(session?.clickIdKind) : null;
  return click ? `${name}, ${click}` : name;
}

/** Recordings are deleted REPLAY_RETENTION_DAYS after they end (packages/db/src/replay.ts sweeps on last_at). */
export function keptUntil(meta) {
  const t = wall(meta?.started_at);
  if (!meta || Number.isNaN(t)) return null;
  return dayOf(t + (Number(meta.seconds) || 0) * 1000 + RETENTION_DAYS * DAY_MS);
}

/** A text the tracker cut at `n` characters, cut back to its last whole word. */
export function trimWords(s, n = 80) {
  const text = String(s ?? '').trim();
  if (text.length < n) return text;
  const cut = text.slice(0, n);
  const space = cut.lastIndexOf(' ');
  return `${(space > 0 ? cut.slice(0, space) : cut).trim()}…`;
}

// ------------------------------------------------------------------ the recording ---

/** Every page load in the recording, with the screen it was drawn on. */
export function pagesOf(timeline) {
  const out = [];
  (timeline?.events ?? []).forEach((ev, i) => {
    if (ev.k === 'full') out.push({ t_ms: timeline.offsets[i], url: ev.url ?? null, w: ev.w ?? null, h: ev.h ?? null });
  });
  return out;
}

/** The page on screen at `t`. */
export const pageAt = (pages, t) => [...(pages ?? [])].reverse().find((p) => p.t_ms <= t) ?? pages?.[0] ?? null;

/** Every tap, with the element it landed on as the page had it at that moment. */
function clicksOf(timeline) {
  const out = [];
  (timeline?.events ?? []).forEach((ev, i) => {
    if (ev.k !== 'click') return;
    const t = timeline.offsets[i];
    const node = ev.i == null ? null : findNode(frameAt(timeline, t).tree, ev.i);
    out.push({ t_ms: t, x: ev.x, y: ev.y, tag: node?.tag ?? null });
  });
  return out;
}

/** A control is named by its kind; anything else a tap lands on is an area. */
const KIND = (tag) => {
  const t = String(tag ?? '');
  if (t === 'a') return 'a link';
  if (t === 'button') return 'a button';
  if (t === 'img' || t === 'picture') return 'a picture';
  if (['input', 'select', 'textarea'].includes(t)) return 'a form field';
  if (/^(p|span|h[1-6])$/.test(t)) return 'a line of text';
  return null;
};
const AREA = (tag) => {
  const t = String(tag ?? '');
  if (!t) return null;
  if (/header$/.test(t)) return 'the header bar';
  if (t === 'nav') return 'the menu bar';
  if (t === 'li') return 'a list item';
  return 'the page';
};

const hms = (ms) => zoneIso(ms).slice(11, 19);
/** A /session clock string ("HH:MM:SS", the site's time) as a signed offset into the recording, nearest day. */
function offsetOf(t, startMs) {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(String(t ?? ''));
  if (!m) return null;
  let o = (Number(m[1]) * 3_600 + Number(m[2]) * 60 + Number(m[3])) * 1000 - ((Date.parse(`${zoneIso(startMs)}Z`) % DAY_MS) + DAY_MS) % DAY_MS;
  if (o > DAY_MS / 2) o -= DAY_MS;
  else if (o < -DAY_MS / 2) o += DAY_MS;
  return o;
}

/**
 * One row of What happened, and the mark it puts on the timeline.
 * @typedef {{ kind: string, t_ms: number, words: string, why?: string[], event_key?: string,
 *   chip?: { label: string, tone: string | null }, issue?: string, detail?: string, title?: string,
 *   click?: { x: number, y: number } }} HappenedRow
 */

/** @type {Record<string, { chip: (touch: boolean) => string, anchor: boolean }>} */
const PROBLEM = {
  dead_click: { chip: (touch) => (touch ? 'Tap did nothing' : 'Click did nothing'), anchor: true },
  dead_swipe: { chip: () => 'Swipe did nothing', anchor: true },
  // Friction's words (frictionPage.js): never 'dead' or 'rage' on a page an owner reads.
  rageclick: { chip: () => 'Repeated clicks', anchor: false },
  exception: { chip: () => 'Page error', anchor: false },
};

/**
 * "What happened": the page loads, the taps and typing the recording holds, and the
 * problems the visit's steps logged, in time order. A dead click is folded into the
 * tap it was about (logged DEAD_CLICK_MS after it, snapped to a tap within 1 s); when
 * none is near and it lands just past the end, it sits at the end and says so.
 * Rage clicks and errors keep their logged time.
 * @param {{ timeline: any, events: any[] | null, touch: boolean }} args
 * @returns {HappenedRow[]}
 */
export function happened({ timeline, events, touch }) {
  if (!timeline || !timeline.events?.length) return [];
  const verb = touch ? 'Tapped' : 'Clicked';
  const start = timeline.start_ms;
  const dur = timeline.duration_ms;
  const steps = events ?? [];
  const rows = pagesOf(timeline).map((p) => ({ kind: 'page', t_ms: p.t_ms, words: `Opened ${p.url ?? 'a page'}`, url: p.url }));
  const clicks = clicksOf(timeline).map((c) => {
    const auto = steps.find((e) => e.key === 'autocapture' && e.detail && e.t === hms(start + c.t_ms));
    return { kind: 'click', t_ms: c.t_ms, click: { x: c.x, y: c.y }, tag: c.tag, auto: auto?.detail ?? null };
  });
  // Typing bursts in a row are one moment, as keyMoments counts them.
  let typing = null;
  timeline.events.forEach((ev, i) => {
    if (ev.k === 'input') {
      if (typing) typing.n += 1;
      else rows.push((typing = { kind: 'typing', t_ms: timeline.offsets[i], n: 1 }));
    } else if (ev.k === 'full' || ev.k === 'click') typing = null;
  });
  for (const r of rows) if (r.kind === 'typing') r.words = r.n > 1 ? `Typing (${r.n} bursts)` : 'Typing';

  // One step at a time through frictionMoments (master's clock and dead-click shift), so
  // each keeps its own page. Sent up to DEAD_CLICK_MS after the gesture, a dead click can
  // be logged past the end, so the window reaches that far.
  for (const e of steps) {
    const kind = PROBLEM[e?.key];
    const m = kind ? frictionMoments([e], start, dur + DEAD_CLICK_MS)[0] : null;
    if (!m) continue;
    const problem = { event_key: m.event_key, chip: { label: kind.chip(touch), tone: m.tone === 'info' ? null : m.tone }, detail: m.detail, issue: m.issue ?? null, path: e.path ?? null };
    let t = m.t_ms;
    if (kind.anchor) {
      const near = clicks.filter((c) => Math.abs(c.t_ms - t) <= SNAP_MS).sort((a, b) => Math.abs(a.t_ms - t) - Math.abs(b.t_ms - t) || a.t_ms - b.t_ms)[0];
      if (near && !near.problem) {
        near.problem = problem;
        continue;
      }
    }
    if (t > dur && !kind.anchor) continue; // never in the recording
    const late = t > dur;
    if (late) t = dur;
    rows.push({ kind: 'problem', t_ms: t, ...problem, late });
  }

  const all = [...rows, ...clicks].sort((a, b) => a.t_ms - b.t_ms || (a.kind === 'page' ? -1 : b.kind === 'page' ? 1 : 0));
  return all.map((r) => describe(r, { verb, touch, dur, steps, start }));
}

/**
 * @param {any} r
 * @param {{ verb: string, touch: boolean, dur: number, steps: any[], start: number }} ctx
 * @returns {HappenedRow}
 */
function describe(r, { verb, touch, dur, steps, start }) {
  if (r.kind === 'page' || r.kind === 'typing') return { kind: r.kind, t_ms: r.t_ms, words: r.words };
  const p = r.kind === 'problem' ? r : r.problem;
  /** @type {HappenedRow & { why: string[] }} */
  const out = { kind: r.kind, t_ms: r.t_ms, words: '', why: [] };
  if (p) Object.assign(out, { event_key: p.event_key, chip: p.chip, ...(p.issue ? { issue: p.issue } : {}), ...(p.detail ? { detail: p.detail } : {}) });
  if (r.kind === 'click') {
    out.click = r.click;
    const kind = KIND(r.tag);
    const area = r.auto ? null : kind ? null : AREA(r.tag);
    if (r.auto) out.words = `${verb} “${r.auto}”`;
    else if (area) {
      out.words = `${verb} ${area}, not a button or link.`;
      // An area's words are everything inside it, so they are never quoted as the thing pressed.
      if (p?.detail) out.title = `Words in this area: ${trimWords(p.detail)}`;
    } else if (kind && p?.detail) out.words = `${verb} ${kind} “${trimWords(p.detail, 40)}”`;
    else out.words = `${verb} ${kind ?? 'the page'}`;
  } else if (p.event_key === 'exception') {
    out.words = p.detail ? trimWords(p.detail, 60) : 'The browser sent no message with it.';
  } else {
    out.words = p.detail ? `“${trimWords(p.detail, 60)}”` : '';
  }
  if (!p) return out;
  if (p.event_key === 'dead_click' || p.event_key === 'dead_swipe') {
    out.why.push(`Nothing on the page responded for ${DEAD_CLICK_MS / 1000} s.`);
    if (r.kind === 'problem' && r.late) out.why.push('Logged just after the recording stopped.');
    if (r.kind === 'click' && r.t_ms + DEAD_CLICK_MS > dur) {
      const gap = `${((dur - r.t_ms) / 1000).toFixed(1)} s`;
      // The clock is cut to the second, so a leave in the tap's own second can read up to 999 ms early.
      const leave = steps.find((e) => e.key === 'pageleave' && e.path === p.path && (offsetOf(e.t, start) ?? -Infinity) + 999 >= r.t_ms);
      out.why.push(`The recording stops ${gap} after this ${touch ? 'tap' : 'click'}, so it cannot show the wait.${leave ? ` This visit’s steps show they left the page at ${leave.t}.` : ''}`);
    }
  } else if (p.event_key === 'rageclick') {
    out.why.push(`3 or more ${touch ? 'taps' : 'clicks'} on one spot within a second.`);
  } else if (p.event_key === 'exception' && !p.chip.tone) {
    out.why.push('The Errors page has not placed this error in your site’s own code.');
  }
  return out;
}

/**
 * Where `?at=` opens the player: undefined while the visit's steps are still loading
 * (the markers come from them), else LEAD_IN_MS before the first marker of that kind,
 * or 0:00 with `missed` when the recording never saw it.
 */
/** @param {HappenedRow[]} rows @param {string | undefined} at @param {boolean} stepsLoaded */
export function openAt(rows, at, stepsLoaded) {
  if (!stepsLoaded) return undefined;
  if (!at) return { t: 0, row: null, missed: false };
  // Master's ?at= rule (replay-room.js jumpTo): the first marker of that kind, or none.
  const to = jumpTo(rows, at, true);
  if (to == null) return { t: 0, row: null, missed: true };
  return { t: Math.max(0, to - LEAD_IN_MS), row: rows.findIndex((r) => r.event_key === at), missed: false };
}

const noStop = (s) => String(s ?? '').replace(/\.$/, '');

/** The timeline's marks: a tick per page, a dot per tap, the problems in their colour. */
/** @param {HappenedRow[]} rows */
export function marksOf(rows) {
  return (rows ?? [])
    .map((r, row) => ({ r, row }))
    .filter(({ r }) => r.kind !== 'typing')
    .map(({ r, row }) => ({
      row,
      kind: r.kind,
      t_ms: r.t_ms,
      tone: r.chip?.tone ?? null,
      problem: Boolean(r.chip),
      label: [clock(r.t_ms), r.chip?.label, noStop(r.words)].filter(Boolean).join(' · '),
    }));
}

/** The amber rings on the stage: a problem tap stays marked while the page failed to answer. */
/** @param {HappenedRow[]} rows @param {number} t */
export function clickRings(rows, t) {
  return (rows ?? [])
    .filter((r) => r.click && r.chip && t >= r.t_ms && t - r.t_ms <= DEAD_CLICK_MS)
    .map((r) => ({ x: r.click.x, y: r.click.y, label: r.chip.label, tone: r.chip.tone }));
}

/** The one caption under the stage (brief change 7). */
export function stageCaption({ visual, durationMs, truncated = false, cut = false, missed = false }) {
  return [
    missed ? 'This recording did not catch the moment the link points to.' : '',
    visual
      ? 'Typed text is never recorded, so fields show as dots. Icons are not recorded either, so they show as empty space. Pictures load from your site as it is today, so a picture you have changed since shows the new one.'
      : '',
    truncated ? `This recording reached its size limit, so it stops at ${clock(durationMs)}. The visit went on after that.` : '',
    !truncated && cut ? `This recording is too long to load in full, so it stops at ${clock(durationMs)}.` : '',
  ].filter(Boolean).join(' ');
}

// Settings words a switch that is on with nothing recorded this way (settingsPage.js
// recordingLine and TAG_LIMIT, Settings redesign): the two pages say it alike.
const NOTHING_YET = 'Nothing has been recorded yet.';
const TAG_LIMIT = 'The tag on your site has to allow it too, and the one on the Install page doesn’t allow it yet.';

/**
 * The visit has no recording to play, or the read failed. One true sentence and one
 * next step (brief change 10). `flags` is /flags; `replayLast` (the day of the newest
 * recording, null when nothing ever arrived) is read when the server sends it.
 */
/** @param {{ status: number, flags?: any, session?: any, wsName?: string, now?: number }} args */
export function missingCopy({ status, flags = null, session = null, wsName = 'this site', now = Date.now() }) {
  // A bad link's way out is the page's own Back, under the heading.
  if (status === 400) return { tone: 'info', title: null, body: 'This link does not point to a recording.', actions: [] };
  if (status !== 200) return { tone: 'info', title: null, body: 'We could not load this recording just now.', actions: ['retry'] };
  const base = { title: 'This visit was not recorded', actions: ['settings', 'steps'] };
  if (flags?.replay === false) {
    return { ...base, tone: 'info', body: `Recording is off for ${wsName}, so this visit was not recorded. Switching it on records visits from then on, never earlier ones.` };
  }
  if (flags?.replay === true && flags && 'replayLast' in flags && !flags.replayLast) {
    return { ...base, tone: 'warn', chip: 'No recording', body: `Recording is on for this site, but ${NOTHING_YET.charAt(0).toLowerCase()}${NOTHING_YET.slice(1)} ${TAG_LIMIT}` };
  }
  const visit = wall(session?.started_at);
  if (!Number.isNaN(visit) && visit + RETENTION_DAYS * DAY_MS < Date.parse(`${zoneIso(now)}Z`)) {
    return { ...base, tone: 'info', actions: ['steps'], body: `We keep recordings for ${RETENTION_DAYS} days, and this visit was on ${dayOf(visit)}, so any recording of it was deleted after ${dayOf(visit + RETENTION_DAYS * DAY_MS)}.` };
  }
  return { ...base, tone: 'info', actions: ['steps'], body: 'We hold no recording of this visit, and we cannot tell why from what was sent.' };
}

/** A visit with no recording still has its steps: the problems they logged, by kind and page. */
export function stillSee(events) {
  const ev = events ?? [];
  const dead = ev.filter((e) => e.key === 'dead_click');
  const rage = ev.filter((e) => e.key === 'rageclick');
  const swipe = ev.filter((e) => e.key === 'dead_swipe');
  const chips = [
    dead.length ? plural(dead.length, 'click that did nothing', 'clicks that did nothing') : null,
    swipe.length ? plural(swipe.length, 'swipe that did nothing', 'swipes that did nothing') : null,
    rage.length ? plural(rage.length, 'burst of repeated clicks', 'bursts of repeated clicks') : null,
  ].filter(Boolean);
  const by = new Map();
  for (const e of dead) by.set(e.path ?? 'a page we could not name', (by.get(e.path ?? 'a page we could not name') ?? 0) + 1);
  const parts = [...by.entries()].sort((a, b) => b[1] - a[1]).map(([p, n]) => `${full(n)} on ${p}`);
  const joined = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return {
    chips,
    where: dead.length > 1 && parts.length ? `Clicks that did nothing: ${joined}.` : null,
    // Friction's definition, word for word (frictionPage.js).
    gloss: rage.length ? 'A burst is 3 or more clicks on one spot within a second.' : null,
  };
}

/** The finding a link came from, and where this recording sits among its others. */
export function findingContext(insights, finding, session) {
  const item = (insights?.items ?? []).find((x) => x?.stableKey === finding);
  if (!item) return null;
  // [removed when published: a note that named a real site or a private business detail]
  const ids = [...new Set((item.evidence ?? []).filter((e) => /^Session \d+$/.test(e?.name ?? '') && e.value).map((e) => String(e.value)))];
  const i = ids.indexOf(session);
  if (i < 0) return null;
  return { title: item.title, pos: i + 1, total: ids.length, prev: ids[i - 1] ?? null, next: ids[i + 1] ?? null };
}
