// The Funnels redesign's page model (app audit 2026-09-30, 04-understand/funnels,
// critic round 2 passed). Every sentence and every number the page shows is
// composed here, pure, from what /connect/funnels and /funnel really return —
// apps/web has no DOM harness, so apps/web/tests/funnel-page.test.ts holds it.
//
// KEPT FROM THE FIX BATCH (PRs 364 and 368), not redone to match the mockup:
// one whole-percent rounding for the headline and every step (shareLabel —
// "8 in 100", "8%", never "0%" over someone), the "was N in 100" chip, the
// broken-step sentence (funnelStore.brokenLine) and its "Edit it".

import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';
import { toCsv } from '../seo/labels';
import { EVENT_NAMES, didText, stepName } from './eventNames';
import { humanizeSeconds, inHundred, mostLost, shareLabel } from './funnelInsights';
import { isStageModel, isSuggested, unsentSteps } from './funnelStore';
import { reportZone, zoneWords } from './reportZone';
import { COMPARE_FAILED_LINE } from './analyticsModel';

const full = (n) => Number(n ?? 0).toLocaleString('en-US');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8, 10))}`;
const DAY_MS = 86_400_000;

/** The editor's rows from a saved funnel's steps. */
const asRows = (steps) => steps.map((s) => ({
  event: s.eventKey,
  path: s.pathContains ?? '',
  ...(s.pathContains && s.pathMatch === 'section' ? { match: 'section' } : {}),
  method: s.method ?? null,
  pageType: s.pageType ?? null,
  or: s.orEventKeys ?? null,
}));

/** CVL-388 S16: the site's main funnel, set up for its site type. */
export const isMainFunnel = (funnel) => Boolean(funnel?.defaultFor);
/** A funnel the server says can never count anyone (it names something the site never sent). */
export const needsFixing = (funnel) => Boolean(funnel?.needsFixing);

const quoteAll = (keys) => {
  const q = keys.map((k) => `“${k}”`);
  return q.length < 2 ? q[0] : `${q.slice(0, -1).join(', ')} and ${q[q.length - 1]}`;
};
/** The funnels under "Needs fixing", each with its line in plain words. */
export function needsFixingFunnels(funnels = []) {
  return (funnels ?? []).filter(needsFixing).map((f) => ({
    id: f.id,
    name: f.name,
    line: `Uses ${quoteAll(f.needsFixing.keys)}, which your site has never sent, so it can’t count anyone.`,
  }));
}

/** Under the tabs, beside "Edit steps", and under the table. */
// CVL-388 S16 (owner 2026-10-18): a funnel counts visits, each visit's own journey.
export const LIMIT_LINE = `${FUNNEL_WORDS.perVisit} Pages without our code aren’t seen.`;
export const ONE_STEP_LINE = 'Add a second step to see where people drop out.';
export const KEEP_CAPTION = 'Keeping this makes it your own funnel. Nothing about its numbers changes.';
export const DIRTY_LINE = 'Not saved yet. The numbers below are for the steps on screen.';
/** Beside the device buttons when one is pressed (explore-sql.mjs buildFunnelSql). */
export const DEVICE_STEP1_NOTE = 'Each visit counts under the device it started on.';

// ── PT17: suggestions built from the site's pages, before there are visits ──

/** The label on a suggestion built from the site's typed pages (funnel-suggest-cold.ts). "No
 *  visits yet" only where the traffic refused (not_enough_traffic); a site at or above the session
 *  floor whose pages showed no section has visits, and its label says only where it came from. */
export const COLD_START_LABEL = 'Built from your site’s pages — no visits yet';
export const PAGES_LABEL = 'Built from your site’s pages';
/** In place of counts on such a suggestion: nothing was counted, so no number and no 0%. */
export const COLD_START_WAITING = 'Waiting for visits: each step gets its number once people arrive.';
export const PAGES_NOT_COUNTED_YET = 'No numbers yet: keep it, and each step is counted from your visits.';
/** The link after the not-counted line; it opens the Needs you lane of Page types. */
export const NOT_COUNTED_ACTION = 'sort them →';
/** After the not-counted line where there is no Page types room to link to. */
export const NOT_COUNTED_WHY = 'we could not tell what kind of page they are yet';

/** The label for a suggestions view built from pages, or null for a measured one. */
export const pagesLabel = (view) =>
  view?.builtFrom !== 'pages' ? null : view.belowFloor === 'no_structure' ? PAGES_LABEL : COLD_START_LABEL;
/** The line in place of counts on a page-built suggestion. */
export const pagesWaiting = (view) => (view?.belowFloor === 'no_structure' ? PAGES_NOT_COUNTED_YET : COLD_START_WAITING);

/** The steps a suggestion from pages uses; the contact tap it ends on is recorded by our code. */
const PAGE_BUILT_EVENTS = ['pageview', 'contact_click'];

/**
 * A SAVED FUNNEL SHAPED LIKE A PAGE-BUILT SUGGESTION, read from the funnel ALONE (never from the
 * live suggestions, which load, fail, change after a re-crawl and give way to measured ones): kept
 * as suggested, only page views and contact taps, ending on a contact tap. A funnel the owner built
 * or kept as their own never qualifies — "waiting" must not hide a real tracking problem there. A
 * measured suggestion of the same shape qualifies harmlessly: its contact tap is already sent.
 */
export function pageBuiltFunnel(funnel) {
  const steps = funnel?.steps ?? [];
  return Boolean(funnel) && isSuggested(funnel) && steps.length > 0
    && steps.every((s) => PAGE_BUILT_EVENTS.includes(s.eventKey)) && steps[steps.length - 1].eventKey === 'contact_click';
}

/** On a page-built funnel, a contact tap the site has not sent yet is waiting for visits, not
 *  broken — but only once the site sends page views (our code is on it). A page view is never
 *  added: a site that sent none still reads as never sent. */
export const sentOrWaiting = (sent, pageBuilt) =>
  pageBuilt && Array.isArray(sent) && sent.includes('pageview') ? [...new Set([...sent, 'contact_click'])] : sent;

/** The device buttons, except on a funnel nobody is in yet (unless a device is already picked,
 *  so it can be put back). */
export const showDevices = (shown, counts, device) =>
  Boolean(shown) && !(device === 'all' && Array.isArray(counts) && counts.length > 0 && counts.every((n) => !n));

/** "3 pages not counted" — Needs-you pages a suggestion could not use; null at zero. */
export function notCountedText(n) {
  const count = Number(n);
  if (!Number.isFinite(count) || count <= 0) return null;
  return `${count.toLocaleString('en-US')} ${count === 1 ? 'page' : 'pages'} not counted`;
}

/** A funnel with no one in any step, kept from a page-built suggestion: the wait for people, not a
 *  wrong event name — "Waiting for visits" only where the site is below the session floor; a site
 *  with visits (or one we cannot tell about) gets the plain words. Null for any other funnel: the
 *  room keeps its own sentence (FunnelsGrid; polish-guard holds it there). */
export function allZeroLine({ waiting, belowFloor }) {
  if (!waiting) return null;
  if (belowFloor === 'not_enough_traffic') return 'Waiting for visits — no one has done these steps in this range yet. The counts appear here as people arrive.';
  return 'No one has done these steps in this range yet. The counts appear here as people do.';
}

// ── The tabs ────────────────────────────────────────────────────────────────

/**
 * A suggester's name ("/products → add_to_cart", funnel-suggest.ts nameFor)
 * shows its last step in words; a name the owner typed shows as typed. Only a
 * name that is exactly that signature for these steps is changed.
 */
export function tabLabel(funnel) {
  const steps = funnel?.steps ?? [];
  const j = steps.findIndex((s) => s.pathContains);
  const last = steps[steps.length - 1]?.eventKey;
  // PT15: an event chain ("add_to_cart → payment_info", chainFunnel) — every
  // visit, then events only. Both ends in words when both are named.
  const first = steps[1]?.eventKey;
  if (j < 0 && steps.length >= 3 && steps[0]?.eventKey === 'pageview' && funnel.name === `${first} → ${last}`) {
    return EVENT_NAMES[first] && EVENT_NAMES[last] ? `${EVENT_NAMES[first].name} → ${EVENT_NAMES[last].name}` : funnel.name;
  }
  if (j < 0 || !EVENT_NAMES[last] || funnel.name !== `${steps[j].pathContains} → ${last}`) return funnel?.name ?? '';
  return `${steps[j].pathContains} → ${EVENT_NAMES[last].name}`;
}

/**
 * One tab per step funnel: the owner's first, then the suggested ones, each in
 * the order the workspace holds them. The stage model is not listed — nothing
 * on this page can count it (open question 1). `sent` null = we do not know
 * what the site sends, so nothing is called "can't count".
 */
/**
 * @param {Array<{ id: string, name: string, kind?: string, source?: string, steps: Array<{ eventKey: string, pathContains?: string | null }> }>} [funnels]
 * @param {string[] | null} [sent]
 */
export function funnelTabs(funnels = [], sent = null) {
  // CVL-388 S16: the main funnel first; a funnel that can never count is under "Needs fixing", not a tab.
  const list = (funnels ?? []).filter((f) => !isStageModel(f)).filter((f) => !needsFixing(f));
  const rest = list.filter((f) => !isMainFunnel(f));
  return [...list.filter(isMainFunnel), ...rest.filter((f) => !isSuggested(f)), ...rest.filter(isSuggested)].map((f) => {
    const label = isMainFunnel(f) ? FUNNEL_WORDS.mainFunnel : tabLabel(f);
    return {
      id: f.id,
      label,
      main: isMainFunnel(f),
      title: label === f.name ? null : f.name,
      suggested: isSuggested(f),
      cantCount: unsentSteps(f.steps.map((s) => s.eventKey), sentOrWaiting(sent, pageBuiltFunnel(f))).length > 0,
      recent: f.recent ?? null,
    };
  });
}

/** The tabs' step summary in words, and the same for a saved funnel.
 *  @param {Array<{ event: string, path?: string | null }>} rows */
export const stepNames = (rows) => rows.filter((r) => r.event).map(stepName);
export const savedStepNames = (funnel) => stepNames(asRows(funnel?.steps ?? []));

// ── The head ────────────────────────────────────────────────────────────────

export function windowCaption(from, to) {
  return `${day(from)} – ${day(to)}, ${zoneWords()}. Each visit counts once per step, and only if it did the steps before it, in order.`;
}

const DEVICE_WHO = { phones: 'started on a phone', computers: 'started on a computer', mobile: 'started on a phone', tablet: 'started on a tablet', desktop: 'started on a computer' };

/* [removed when published: a note that named a real site or a private business detail] */
export function finishSentence(counts, rows, device = 'all') {
  if (!counts || counts.length < 2 || !((counts[0] ?? 0) > 0)) return null;
  const names = stepNames(rows);
  const first = counts[0];
  const last = counts[counts.length - 1] ?? 0;
  // [removed when published: a note that named a real site or a private business detail]
  const who = DEVICE_WHO[device] ?? (rows.find((r) => r.event)?.event === 'visit' ? null : didText(names[0]));
  const of = who ? `visits that ${who}` : 'visits';
  const to = names[counts.length - 1]?.to ?? '';
  return last > 0
    ? `${full(last)} of ${full(first)} ${of} went on to ${to}.`
    : `None of the ${full(first)} ${of} went on to ${to}.`;
}

/** The amber line: the one move that lost the biggest share of its people. */
export function mostLostSentence(counts, rows) {
  const m = mostLost(counts);
  if (!m) return null;
  const names = stepNames(rows);
  const from = counts[m.index];
  return (
    `Most visits were lost between “${names[m.index]?.text}” and “${names[m.index + 1]?.text}”: ` +
    `${full(m.lost)} of ${full(from)} (${shareLabel(m.lost, from)}) did not go on.`
  );
}

/**
 * The prior window, in people, beside the "was N in 100" chip. Never coloured:
 * nothing here tests whether a change is real, so a small one says so.
 */
export const CHANCE_MIN_FINISHERS = 100;

/** CVL-921 S16: `failed`, the window before did not load: said, not silently no comparison. */
export function compareLine({ counts, prior, priorFrom, priorTo, failed = false }) {
  if (failed) return COMPARE_FAILED_LINE;
  if (!counts || !prior || prior.length !== counts.length || !((prior[0] ?? 0) > 0)) return null;
  const days = Math.round((Date.parse(`${priorTo}T00:00:00Z`) - Date.parse(`${priorFrom}T00:00:00Z`)) / DAY_MS) + 1;
  const was = prior[prior.length - 1] ?? 0;
  const now = counts[counts.length - 1] ?? 0;
  const chance = Math.min(was, now) < CHANCE_MIN_FINISHERS ? ' With this few visits finishing, a change this size can be chance.' : '';
  return `In the ${days} days before, ${day(priorFrom)} – ${day(priorTo)}, ${full(was)} of ${full(prior[0])} visits finished.${chance}`;
}

// ── The steps ───────────────────────────────────────────────────────────────

/**
 * One row per step: people, the share of those who started (the one rounding),
 * who did not go on to the next step and their share, the typical time to get
 * here, and the prior window's figures when there is one.
 */
/**
 * @param {number[]} counts
 * @param {Array<{ event: string, path?: string | null }>} rows
 * @param {Array<number | null>} [medianSeconds]
 * @param {number[] | null} [prior]
 */
export function stepRows(counts, rows, medianSeconds = [], prior = null) {
  const first = counts?.[0] ?? 0;
  const most = mostLost(counts);
  const names = stepNames(rows);
  const live = rows.filter((r) => r.event);
  return names.map((name, i) => {
    const n = counts?.[i] ?? 0;
    const next = counts?.[i + 1];
    const hasNext = i < names.length - 1 && n > 0;
    const p = prior && prior.length === names.length ? prior : null;
    return {
      number: i + 1,
      name,
      path: (live[i]?.path ?? '').trim() || null,
      // CVL-821: a section step says so beside its address.
      ...(live[i]?.match === 'section' && (live[i]?.path ?? '').trim() ? { match: 'section' } : {}),
      // CVL-388 S16: a page-group step ("Saw a product page") opens its type's busiest page (FunnelChart).
      pageType: live[i]?.pageType ?? null,
      people: n,
      ofStarted: shareLabel(n, first),
      width: first > 0 ? (n / first) * 100 : 0,
      lost: hasNext ? Math.max(n - (next ?? 0), 0) : null,
      lostShare: hasNext ? shareLabel(Math.max(n - (next ?? 0), 0), n) : null,
      most: Boolean(most) && most.index === i,
      time: i > 0 ? humanizeSeconds(medianSeconds?.[i]) : null,
      seconds: i > 0 && Number.isFinite(medianSeconds?.[i]) ? Math.round(medianSeconds[i]) : null,
      was: p ? (p[i] ?? 0) : null,
      wasLostShare: p && i < names.length - 1 && p[i] > 0 ? shareLabel(Math.max(p[i] - (p[i + 1] ?? 0), 0), p[i]) : null,
    };
  });
}

/** "Of the 35 people who added to cart, 1 had a visit … reached your sale or lead step."
 *  Hidden when it says nothing new: every finisher converted, or nobody finished. */
export function convertedLine(counts, rows, convertedEnd) {
  const last = counts?.[counts.length - 1] ?? 0;
  if (!(last > 0) || convertedEnd == null || convertedEnd === last) return null;
  const name = stepNames(rows)[counts.length - 1];
  return `Of the ${full(last)} visits that ${didText(name)}, ${full(convertedEnd)} reached your sale or lead step.`;
}

/** Export CSV: full numbers, one row per step (seo/labels.toCsv guards formula injection). */
export function funnelCsv(rows) {
  return toCsv(rows, [
    { label: 'Step', value: (r) => r.number },
    { label: 'What they did', value: (r) => r.name.text },
    { label: 'Event', value: (r) => r.name.key },
    { label: 'Page address contains', value: (r) => r.path ?? '' },
    { label: 'Visits', value: (r) => r.people },
    { label: 'Of those who started', value: (r) => r.ofStarted },
    { label: 'Did not go on', value: (r) => r.lost ?? '' },
    { label: 'Typical seconds to get here', value: (r) => r.seconds ?? '' },
  ]);
}

// ── A funnel that can't count ───────────────────────────────────────────────

const squash = (k) => k.toLowerCase().replace(/[^a-z0-9]/g, '');
const andList = (xs) => (xs.length < 2 ? `${xs[0]}` : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * The one-press repair: a key the site has never sent whose only near twin it
 * does send (page_view → pageview). Nothing when there is no single match, or
 * when we do not know what the site sends. Pressing it changes the steps on
 * screen; nothing is saved until Save.
 */
export function repairFor(rows, sent) {
  if (!Array.isArray(sent)) return null;
  const bad = unsentSteps(rows.map((r) => r.event), sent);
  for (const { eventKey } of bad) {
    const twins = sent.filter((s) => squash(s) === squash(eventKey));
    if (twins.length !== 1) continue;
    const steps = bad.filter((b) => b.eventKey === eventKey).map((b) => b.step);
    return {
      from: eventKey,
      to: twins[0],
      steps,
      label: `Use “${twins[0]}” for step${steps.length > 1 ? 's' : ''} ${andList(steps)}`,
    };
  }
  return null;
}

export const applyRepair = (rows, repair) => rows.map((r) => (r.event === repair.from ? { ...r, event: repair.to } : r));

// ── Small things ────────────────────────────────────────────────────────────

/**
 * The page a filtered step's heatmap link opens: Heatmaps selects an exact
 * address (HeatmapGrid), so this is the exact page when there is one, else
 * the busiest page whose address contains the filter, counted over devices.
 */
export function busiestContaining(pages, filter) {
  if (!Array.isArray(pages) || !filter) return null;
  const sum = new Map();
  for (const p of pages) if (p.path.includes(filter)) sum.set(p.path, (sum.get(p.path) ?? 0) + Number(p.n ?? 0));
  if (sum.size === 0) return null;
  if (sum.has(filter)) return filter;
  return [...sum.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

const HM = (zone) => new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const countedAt = (date) => `Counted at ${HM(reportZone()).format(date)}`;

/** The list of funnels would not load: whose fault it is not, and what to press. */
export function loadFailure(outcome) {
  if (outcome === 'unauthorized') {
    return { text: 'This browser isn’t signed in to this workspace any more. Sign in again to see your funnels.', action: 'signin' };
  }
  return { text: 'We couldn’t load your funnels just now. Nothing you did caused it, and nothing was changed.', action: 'retry' };
}

/**
 * CVL-769: the too-big card's line. A saved funnel, as saved, whose days the night run stores (the route's `pending`)
 * is told when that run starts; anything else (steps being edited, a device split, days older than those stored) why
 * it cannot be counted live.
 */
export function tooBigLine(read, savedAsIs) {
  const p = read?.pending;
  if (!savedAsIs || !p) return FUNNEL_WORDS.tooBig;
  return (p.day === 'today' ? FUNNEL_WORDS.pendingToday : FUNNEL_WORDS.pendingTomorrow).replace('{time}', p.time);
}

/**
 * CVL-388 Funnels left list: one row's rate over its last 14 full days (the route's `recent`, from the days
 * stored once a night), said as the card says it, and its trend; "counted tonight" before its days are stored.
 */
export function listRow(tab) {
  const r = tab?.recent;
  if (!r) return { rate: null, note: FUNNEL_WORDS.countedTonight, points: [] };
  const to = new Date(`${r.to}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  return { rate: r.rate == null ? '—' : inHundred(r.finished, r.started), note: `${r.days} ${r.days === 1 ? FUNNEL_WORDS.dayTo : FUNNEL_WORDS.daysTo} ${to}`, points: r.trend.map((d) => d.rate) };
}
