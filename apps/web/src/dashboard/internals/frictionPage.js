// The Friction page's numbers and sentences (app audit 2026-09-30, 03-fix/friction).
// Pure, so apps/web/tests/friction-page.test.ts can hold them; the components in
// components/friction/ only draw what these return. Every figure comes from the
// GET /friction payload (friction-sql.mjs); nothing here invents one.
//
// The words are the redesign's: "visits", "people", "clicks that did nothing",
// "repeated clicks" — never "dead", "rage" or "users" on the page. No colour on
// this page means good or bad: nothing on it is proven broken.
import { countryName, cutMiddle, dayLabel, fullNumber } from './homeFormat';
import { zoneWords } from './reportZone';
import { STUCK } from '../../../../../packages/db/src/owner-words';

const full = fullNumber;
const pl = (n, one, many) => (Number(n) === 1 ? one : many);
const count = (n, one, many) => `${full(n)} ${pl(n, one, many)}`;

/** Rows the list shows before "Show all"; rows per read past that (FRICTION_PAGE_ROWS). */
export const PREVIEW_ROWS = 12;
export const PAGE_ROWS = 50;

export const KINDS = ['dead_click', 'rageclick'];
export const KIND_NAME = { dead_click: STUCK.dead_click, rageclick: STUCK.rageclick };
/** The tile filter, as the URL carries it (&event=). Anything else is no filter. */
export const kindOf = (event) => (KINDS.includes(event) ? event : null);

/** A share of visits, one decimal: "2.4%". Never "0.0%" for something that happened. */
export function sharePct(part, whole) {
  const p = Number(whole) > 0 ? (Number(part) / Number(whole)) * 100 : null;
  if (p == null || !Number.isFinite(p)) return null;
  if (p > 0 && p < 0.05) return '<0.1%';
  return `${p.toFixed(1)}%`;
}

/** "Aug 8 – Oct 4", or one day "Oct 4"; a range across years names both. */
export function rangeText(from, to) {
  if (!from || !to) return '';
  if (from === to) return dayLabel(from);
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${dayLabel(from)}, ${from.slice(0, 4)} – ${dayLabel(to)}, ${to.slice(0, 4)}`;
  return `${dayLabel(from)} – ${dayLabel(to)}`;
}

/** A2, the line under the title. Dates only until the data answers. */
export function headLine({ from, to, data }) {
  const dates = `${rangeText(from, to)}, ${zoneWords()}`;
  if (!data) return dates;
  const s = Number(data.sessions) || 0;
  if (s === 0) return `${dates} · 0 visits`;
  return `${dates} · ${count(s, 'visit', 'visits')} · updated ${data.at}. Visits from devices you’ve marked as yours are left out.`;
}

/** Nothing reached us at all in the range: not an all-clear (PR #332, PR #358). */
export const nothingArrived = (data) =>
  (Number(data?.sessions) || 0) === 0 && !(data?.totals?.dead > 0) && !(data?.totals?.rage > 0);

/** A3, the reach sentence. `clean` when visits arrived and none hit either kind. */
export function reach(data, range) {
  const t = data?.totals ?? {};
  const s = Number(data?.sessions) || 0;
  const dead = Number(t.dead) || 0;
  const rage = Number(t.rage) || 0;
  if (!dead && !rage) {
    return { clean: true, text: `No clicks that did nothing and no bursts of repeated clicks in ${count(s, 'visit', 'visits')} from ${range}.` };
  }
  const what = dead && rage ? 'a click that did nothing or a burst of repeated clicks' : dead ? 'a click that did nothing' : 'a burst of repeated clicks';
  const any = Number(t.visitsAny) || 0;
  // The sessions table can trail the events by a moment; a share over 100% is not one.
  const pct = s >= any ? sharePct(any, s) : null;
  const text = pct
    ? `${full(any)} of ${count(s, 'visit', 'visits')} (${pct}) hit ${what}.`
    : `${count(any, 'visit', 'visits')} hit ${what}.`;
  const vd = Number(t.visitsDead) || 0;
  const vr = Number(t.visitsRage) || 0;
  // Critic round 1: 2.2% + 0.3% reads as 2.5% against 2.4% unless this is said.
  const overlap = vd > 0 && vr > 0 && vd + vr > any && pct
    ? `Some visits had both, so the two shares add up to more than ${pct}.`
    : null;
  return { clean: false, text, overlap };
}

/** A4: the definitions, what was left out, and the limit of a small sample — beside the finding. */
export function limitLine(data) {
  const t = data?.totals ?? {};
  const s = Number(data?.sessions) || 0;
  const parts = ['A click did nothing when the page didn’t change within 2.5 seconds.'];
  if (Number(t.rage) > 0) parts.push('A burst is 3 or more clicks on one spot within a second; each burst counts once.');
  const left = Number(t.answeredDead) || 0;
  if (left > 0) parts.push(`We left out ${count(left, 'click', 'clicks')} that opened a call, a message, a download or another site.`);
  if (s > 0 && s < 100) parts.push(`${count(s, 'visit is', 'visits is')} not many, so a problem that hits few people may not show up yet.`);
  return parts.join(' ');
}

/** B: one tile. `none` when the kind did not happen; the tile is then not a button. */
export function tile(kind, data) {
  const t = data?.totals ?? {};
  const s = Number(data?.sessions) || 0;
  const n = Number(kind === 'dead_click' ? t.dead : t.rage) || 0;
  const v = Number(kind === 'dead_click' ? t.visitsDead : t.visitsRage) || 0;
  const name = KIND_NAME[kind];
  if (!n) return { kind, name, none: true };
  const unit = kind === 'dead_click' ? count(n, 'click', 'clicks') : count(n, 'burst', 'bursts');
  const pct = s >= v ? sharePct(v, s) : null;
  return pct
    ? { kind, name, value: pct, caption: `of visits · ${count(v, 'visit', 'visits')} · ${unit}` }
    : { kind, name, value: full(v), caption: `${pl(v, 'visit', 'visits')} · ${unit}` };
}

/** C1: the list's caption, which says the order and, when filtered, the filter. */
export function listCaption(kind) {
  if (kind === 'dead_click') return 'Pages with clicks that did nothing, most visits hit first.';
  if (kind === 'rageclick') return 'Pages with repeated clicks, most visits hit first. We don’t record what was clicked in a burst yet.';
  return 'Most visits hit first.';
}

/** Row line 2: "28 clicks did nothing · 1 burst of repeated clicks · in 2,008 page views". */
export function countsCaption(page) {
  const parts = [];
  if (page?.dead) parts.push(`${full(page.dead.n)} ${pl(page.dead.n, 'click did nothing', 'clicks did nothing')}`);
  if (page?.rage) parts.push(count(page.rage.n, 'burst of repeated clicks', 'bursts of repeated clicks'));
  parts.push(`in ${count(page?.pageviews ?? 0, 'page view', 'page views')}`);
  return parts.join(' · ');
}

/** The element's kind, in words, from its tag (mockup_spec WORDS). */
export function elementWord(tag) {
  const t = String(tag ?? '').toLowerCase();
  if (t === 'a') return 'Link';
  if (t === 'button') return 'Button';
  if (t === 'img' || t === 'picture') return 'Picture';
  if (t === 'video') return 'Video';
  if (t === 'svg') return 'Icon';
  if (['input', 'select', 'textarea'].includes(t)) return 'Form field';
  if (/^(p|h[1-6]|span)$/.test(t)) return 'Text';
  return 'Section';
}

/**
 * The element label: quoted words only for a link, button or form field; any
 * other kind is the word alone, with its text (if any) kept for hover — a
 * section's text is the whole navigation bar, never shown inline.
 */
export function elementLabel(top) {
  const sig = top?.sig ?? '';
  const word = sig ? elementWord(sig.split(/[.#]/)[0]) : 'Something we could not name';
  const text = top?.text ? String(top.text) : '';
  if (text && ['Link', 'Button', 'Form field'].includes(word)) {
    let short = text;
    if (text.length > 40) {
      // At most 40 characters, cut at a word when one ends in the last 16.
      short = text.slice(0, 40);
      const sp = short.lastIndexOf(' ');
      short = `${(sp > 24 ? short.slice(0, sp) : short).trimEnd()}…`;
    }
    return { label: `“${short}” ${word === 'Form field' ? 'field' : word.toLowerCase()}`, title: text };
  }
  // CVL-562: no text, but its markup names it ("the url box", "the section #hero"); a bare kind stays the word.
  const name = !text && /^the /.test(top?.name ?? '') ? String(top.name) : '';
  if (name) return { label: name[0].toUpperCase() + name.slice(1), title: null };
  return { label: word, title: text || null };
}

/** The selector to copy, or null when it is a bare tag ("img" finds every picture on the site). */
export const selectorOf = (top) => (top?.sig && /[.#]/.test(top.sig) ? top.sig : null);

/** "19 of 28 were on links or buttons." — dead clicks only; null when the tracker did not say. */
export function controlLine(dead) {
  if (!dead || !(dead.n > 0) || Number(dead.unknownControls) === Number(dead.n)) return null;
  const on = dead.onControls > 0 && dead.onControls >= dead.offControls;
  const c = on ? dead.onControls : dead.offControls;
  const tail = on
    ? pl(c, 'was on a link or button.', 'were on links or buttons.')
    : pl(c, 'was on something that isn’t a link or button.', 'were on things that aren’t links or buttons.');
  return { on, text: `${full(c)} of ${full(dead.n)} ${tail}` };
}

/** What the control line means for the fix, said without claiming more than it shows (critic round 1). */
export const controlMeaning = (ctl) =>
  !ctl ? null : ctl.on ? 'A link or button that does nothing may be slow, or may not work.' : 'People may have expected it to open or to go somewhere.';

/**
 * The "What was clicked" cell. `limit` on a burst-only page: the tracker sends no
 * element with a burst, so the gap is said rather than drawn as a dash.
 */
/** @param {any} page @param {string | null} [kind] */
export function whatClicked(page, kind = null) {
  const dead = kind === 'rageclick' ? null : page?.dead;
  if (!dead) return kind === 'rageclick' ? { blank: true } : { limit: 'We don’t record what was clicked in a burst yet.' };
  const top = dead.topElement ?? { sig: null, text: null, n: 0 };
  const ctl = controlLine(dead);
  if (top.n === 1 && dead.distinctElements > 1) {
    return { label: `${full(dead.distinctElements)} different things, 1 click each`, control: ctl?.text ?? null };
  }
  const { label, title } = elementLabel(top);
  return {
    label,
    title,
    of: ` · ${full(top.n)} of ${count(dead.n, 'click', 'clicks')}`,
    selector: selectorOf(top),
    control: ctl?.text ?? null,
  };
}

/** "24 visits": the row's visits, which follow the filter (the server cut them). */
export const visitsHit = (page) => ({ n: full(page?.visits ?? 0), unit: pl(page?.visits, 'visit', 'visits') });

/**
 * Watch: the kind with more clicks on the page first (dead clicks on a tie), its
 * most recent recorded visit; otherwise the other kind's. null = nothing recorded.
 * The samples are recorded visits only (friction-sql.mjs, Replays #8).
 */
/** @param {any} page @param {string | null} [kind] */
export function watchTarget(page, kind = null) {
  const nD = page?.dead?.n ?? 0;
  const nR = page?.rage?.n ?? 0;
  let order = nD >= nR ? ['dead_click', 'rageclick'] : ['rageclick', 'dead_click'];
  if (kind) order = order.filter((k) => k === kind);
  for (const k of order) {
    const part = k === 'dead_click' ? page?.dead : page?.rage;
    const session = part?.samples?.[0];
    if (session) return { session, at: k };
  }
  return null;
}

/** #/replays?ws=…&session=…&at=dead_click|rageclick — the moment, not 0:00. */
export const replayHref = (ws, session, at) =>
  `#/replays?${new URLSearchParams({ ws, session, at }).toString()}`;

/** The heatmap, as a text link in the open row, with no device (iPhones were filed as tablets). */
export const heatmapHref = (ws, path) => `#/heatmaps?${new URLSearchParams({ ws, path }).toString()}`;

export const watchLabel = (path, at) =>
  `Watch a recorded visit to ${path} at the ${at === 'dead_click' ? 'click that did nothing' : 'burst'}`;

export const notRecordedTip = (page) =>
  Number(page?.visits) === 1 ? 'The only visit here was not recorded.' : `None of the ${full(page?.visits ?? 0)} visits here were recorded.`;

/** The path on one line at a desk: the middle cut on word edges, both ends kept. */
export const shortPath = (path, siblings = []) => cutMiddle(path, 60, siblings);

// ------------------------------------------------------------- the open row ---

/** D1, as segments so the selector can be set in mono: [{ t } | { code }]. */
export function deadDetail(dead) {
  if (!dead) return null;
  const top = dead.topElement ?? { sig: null, text: null, n: 0 };
  const segs = [{ t: `${full(dead.n)} in ${count(dead.visits, 'visit', 'visits')}.` }];
  const { label } = elementLabel(top);
  const sig = selectorOf(top);
  const named = (lead, tail) => {
    segs.push({ t: `${lead}${label}` });
    if (sig) segs.push({ t: ' ' }, { code: sig });
    segs.push({ t: tail });
  };
  if (dead.distinctElements > 1 && top.n > 1) {
    named(` ${full(dead.distinctElements)} different things were clicked; the most clicked was `, ` (${full(top.n)} of ${full(dead.n)}).`);
  } else if (dead.distinctElements > 1) {
    segs.push({ t: ` ${full(dead.distinctElements)} different things were clicked, 1 click each.` });
  } else {
    named(dead.n > 1 ? ' Every click was on ' : ' It was on ', '.');
  }
  const ctl = controlLine(dead);
  if (ctl) segs.push({ t: ` ${ctl.text} ${controlMeaning(ctl)}` });
  return segs;
}

export const rageDetail = (rage) =>
  rage ? `${count(rage.n, 'burst', 'bursts')} in ${count(rage.visits, 'visit', 'visits')}. We don’t record what was clicked in a burst yet.` : null;

/** "Tablet 21 · Mobile 4 · Desktop 2 · Unknown 1", top 5 by count then name, then "and N more". */
export function splitLine(obj, name) {
  const list = Object.entries(obj ?? {})
    .map(([k, v]) => [name(k), Number(v) || 0])
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (!list.length) return null;
  const shown = list.slice(0, 5).map(([k, v]) => `${k} ${full(v)}`).join(' · ');
  return list.length > 5 ? `${shown} · and ${full(list.length - 5)} more` : shown;
}

export const deviceName = (k) => (k === 'unknown' ? 'Unknown' : `${k.charAt(0).toUpperCase()}${k.slice(1)}`);
export const countryLabel = (k) => countryName(k);

/**
 * D5, one kind's recorded visits: what share of its visits were recorded, then the
 * links. Counts recorded visits, never samples, and never calls a sample a visit.
 */
export function recordedLine(part) {
  if (!part) return null;
  const v = Number(part.visits) || 0;
  const r = Number(part.recorded) || 0;
  const shown = (part.samples ?? []).length;
  if (r === 0) return { text: v === 1 ? 'The only visit was not recorded.' : `None of the ${full(v)} visits ${pl(v, 'was', 'were')} recorded.`, samples: [] };
  let lead;
  if (r >= v) lead = v === 1 ? 'The only visit was recorded' : `All ${full(v)} visits were recorded`;
  else lead = `${full(r)} of ${count(v, 'visit', 'visits')} ${pl(r, 'was', 'were')} recorded`;
  const tail = shown < r ? (shown === 1 ? '. The most recent:' : `. The ${full(shown)} most recent:`) : ':';
  return { text: `${lead}${tail}`, samples: part.samples ?? [] };
}

// ------------------------------------------------------------------ footer ---

/** How many rows the next press shows: all of a short list, else the first 50, then 50 more. */
export function nextCount(shown, total) {
  if (total <= PAGE_ROWS) return total;
  return Math.min(total, shown < PAGE_ROWS ? PAGE_ROWS : shown + PAGE_ROWS);
}

/** Rows to ask the server for, to show `n` (multiples of 50). */
export const rowsFor = (n) => Math.max(PAGE_ROWS, Math.ceil(n / PAGE_ROWS) * PAGE_ROWS);

/** C4: the list states its own size, and how to see the rest. */
export function footer(shown, total) {
  if (total <= shown) return { text: total === 1 ? '1 page shown.' : `All ${full(total)} pages shown.`, more: null };
  const next = nextCount(shown, total);
  const more = total <= PAGE_ROWS ? `Show all ${full(total)}` : `Show ${full(next - shown)} more`;
  return { text: `Showing ${full(shown)} of ${full(total)} pages`, more };
}

// ------------------------------------------------------------------- trend ---

const DAY_MS = 86_400_000;
const isoDays = (from, to) => {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
};

/**
 * The per-day series (PR #358's frictionDaily, kept): both kinds, cut from the
 * same clicks as the tiles and the list. null when nothing happened in the range.
 */
export function trendModel(daily, from, to) {
  const of = (k) => (daily ?? []).find((d) => d.key === k)?.daily ?? null;
  const dead = of('dead_click');
  const rage = of('rageclick');
  const len = Math.max(dead?.length ?? 0, rage?.length ?? 0);
  if (!len) return null;
  const days = from && to ? isoDays(from, to) : [];
  const labels = days.length === len ? days.map(dayLabel) : Array.from({ length: len }, (_, i) => String(i + 1));
  const fill = (a) => Array.from({ length: len }, (_, i) => Number(a?.[i]) || 0);
  return { labels, dead: fill(dead), rage: fill(rage), hasRage: Boolean(rage) };
}
