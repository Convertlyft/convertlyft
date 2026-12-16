// The Swaps room's logic — pure, no fetch, no JSX, so the room's states, its
// captions and its sentences are vitest-seamed (apps/web/tests/swaps-logic.test.ts)
// and the components stay mechanical. Redesigned from the app audit of
// 2026-09-30 (05-grow/swaps); the panel's answers live in swaps-draft.js, and
// what the room reads from other answers (the homepage, recent visits) in
// swaps-reads.js.
//
// THE CATALOGUE IS SENT, NOT TYPED HERE. `/connect/swaps` answers with `terms`,
// `refusal_notes` and `cannot_offer`, for the same reason `billing-payload.ts`
// sends the tier table: this bundle cannot import `@convertlyft/db` (the barrel
// re-exports `./driver`, which would put `pg` in the browser), so a term list
// typed over here would be a second copy that nothing compares to the first —
// and the builder could then offer a condition the tag does not evaluate.
//
// WHAT IS TYPED HERE is only the small vocabulary the FORM needs and the server
// validates on the way in: how a page is matched, and what may be changed on
// it. Both are asserted against `swap-routes.ts` by the drift test, so neither
// can quietly grow a case the server would refuse.
import { siteClock, siteDay } from './reportZone';

/** Mirrors `PAGE_KINDS` in `apps/connect-server/lib/swap-routes.ts`. */
export const PAGE_KINDS = [
  { id: 'any', label: 'Every page' },
  { id: 'exact', label: 'One page' },
  { id: 'prefix', label: 'Pages that start with…' },
];

/** Mirrors `CHANGE_KINDS` in `apps/connect-server/lib/swap-routes.ts`. `field`
 *  names the box the new value goes in. */
export const CHANGE_KINDS = [
  { id: 'text', label: 'The words', field: 'New words' },
  { id: 'html', label: 'The words, with basic formatting', field: 'New words', help: 'Bold, italic, a line break and a link. Nothing else.' },
  { id: 'href', label: 'Where a link goes', field: 'New address', help: 'An ordinary web address, or a page on your own site.' },
  { id: 'image', label: 'Which image is shown', field: 'Address of the new image', help: 'The address of the image to show instead.' },
  { id: 'class', label: 'Its look, using a style your site already has', field: 'Name of the style', help: 'Whoever built your site can tell you the names of its styles.' },
];

/** Mirrors `TERM_OPS`. */
export const TERM_OPS = [
  { id: 'is', label: 'is' },
  { id: 'is_not', label: 'is not' },
  { id: 'contains', label: 'contains' },
  { id: 'starts_with', label: 'starts with' },
];

/** Mirrors `MAX_TERMS` — a rule with more terms is one nobody can read back. */
export const MAX_TERMS = 6;

/** How long a change takes to reach visitors: the keyed tag route answers
 *  `Cache-Control: public, max-age=300` (read off production 2026-10-06,
 *  /api/public/tracker?k=). A product fact, not a measurement of any one site. */
export const REACH_MINUTES = 5;

/** How long a preview link works: `PREVIEW_TTL_SECONDS` (packages/db/src/swap-preview.ts). */
export const PREVIEW_HOURS = 2;

/** A preview is for a switched-off swap on a site that is not paused — the
 *  route refuses the rest at the mint and at the read (swap-preview-route.ts). */
export const canPreview = (row, paused) => !paused && !row?.enabled;

const EN = new Intl.NumberFormat('en-US');
export const full = (n) => EN.format(Number(n) || 0);

/* ------------------------------------------------------------------------- *
 * What is actually running
 * ------------------------------------------------------------------------- */

/**
 * ENABLED IS WHAT THE OWNER ASKED FOR. `in_tag` IS WHAT IS IN THE FILE. THE
 * SITE CHECK IS WHETHER ANYBODY LOADS THAT FILE. A swap is "Running" only when
 * all three agree; `siteOk` null (not read yet, or unreadable) claims nothing.
 */
export function swapState(row, paused, siteOk) {
  if (paused) return 'paused';
  if (!row?.enabled) return 'off';
  if (row.refused_because) return 'refused';
  if (!row.in_tag) return 'place';
  if (siteOk === true) return 'running';
  if (siteOk === false) return 'site';
  return 'on';
}

/** Running is neutral: a swap that runs is not a win until something shows it
 *  helped. Amber is waiting, red is refused. Nothing here is green. */
export const SWAP_CHIP = {
  running: { label: 'Running', sev: null },
  site: { label: 'Waiting for your site', sev: 'warn' },
  place: { label: 'Waiting for a place', sev: 'warn' },
  refused: { label: 'Refused', sev: 'broken' },
  off: { label: 'Off', sev: null },
  paused: { label: 'Paused', sev: null },
  on: { label: 'Switched on', sev: null },
};

export const placeLine = (maxLive) =>
  `Only ${full(maxLive)} changes can run at once, oldest first. Switch one of the ${full(maxLive)} above off and the oldest one here takes its place.`;

/** Why a switched-on swap is not running, said beside it. The site check's
 *  reason is the card at the top, so the row does not repeat it. */
export function whyNotLive(row, state, maxLive) {
  if (state === 'refused') return row?.refused_because ?? null;
  if (state === 'place') return placeLine(maxLive);
  return null;
}

/** Bytes a person can picture. */
export function weightWords(bytes) {
  return bytes < 1024 ? `${full(bytes)} bytes` : `${(bytes / 1024).toFixed(1)} KB`;
}

/** "1 switched on · 1 of 10 places used", and the weight only when the site
 *  actually loads the file it would weigh. */
export function listCaption(state, rows, siteOk) {
  const max = state?.max_live;
  if (typeof max !== 'number') return null;
  const on = (rows ?? []).filter((r) => r.enabled).length;
  const used = state?.baked_items ?? 0;
  const bytes = state?.baked_bytes;
  const weight = siteOk === true && typeof bytes === 'number' && bytes > 0
    ? ` · Changes add ${weightWords(bytes)} to each page of your site.`
    : '';
  return `${full(on)} switched on · ${full(used)} of ${full(max)} places used${weight}`;
}

/** Said once under "Your swaps": the visit share is history, never reach. */
export const REACH_LIMIT = 'We cannot count how many people saw a swap: the tag does not report it yet.';

/** Whether the whole site's swaps are switched off. One press, everything, and
 *  reversible — each row keeps its own `enabled`. */
export const isPaused = (state) => Boolean(state?.paused_at);

/* ------------------------------------------------------------------------- *
 * Dates, hosts, and the delay
 * ------------------------------------------------------------------------- */

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Sep 20" — the calendar day as written (a YYYY-MM-DD or a UTC timestamp). */
export function dayLabel(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  return m ? `${MONTH[Number(m[2]) - 1]} ${Number(m[3])}` : '';
}

/** "Oct 5 at 08:35", on the site's clock (TZ-1). */
export function stamp(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${dayLabel(siteDay(d.getTime()))} at ${siteClock(d.getTime())}`;
}

export function hostOf(url) {
  try {
    return new URL(url).host.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** What a switch or a save does for visitors, and when. Nothing before the
 *  site check has answered. */
export function reachLine({ on, siteOk, host, it = 'it' }) {
  if (siteOk === true) {
    return on
      ? `${it === 'it' ? 'It reaches' : 'They reach'} visitors within ${REACH_MINUTES} minutes.`
      : `Visitors stop seeing ${it} within ${REACH_MINUTES} minutes.`;
  }
  if (siteOk === false) {
    return on
      ? `${host} cannot show ${it} until its line is changed (see the top of the page).`
      : `Nobody on ${host} was seeing ${it}: the site cannot show changes yet.`;
  }
  return '';
}

/** The paused card's sentence: since when, that nothing is changed, and what
 *  happens to a swap saved now. */
export function pausedBody(state, count) {
  const since = state?.paused_at ? `Since ${stamp(state.paused_at)}.` : 'Since just now.';
  const tail = count === 0
    ? 'There are no changes saved yet; a change you save while paused stays off until you resume.'
    : 'Each swap keeps its own switch, so resuming puts back exactly what was on.';
  return `${since} Nothing is being changed for anyone. ${tail}`;
}

/* ------------------------------------------------------------------------- *
 * When the list cannot be read
 * ------------------------------------------------------------------------- */

/** Copy that fits the status. The read needs `member` (swap-routes.ts), so a
 *  403 names membership — never "sign in as its owner" for every answer. */
export function loadErrorCopy(status, wsName) {
  if (status === 403) {
    return { text: `You are not a member of ${wsName}, so you cannot see its changes. Ask its owner to invite you.`, retry: false, newSwap: false };
  }
  if (status === 0) {
    return {
      text: 'We cannot reach the part of Convertlyft that keeps your changes, so this page cannot show or change them right now. Whatever is on your site stays as it is.',
      retry: true,
      newSwap: false,
    };
  }
  if (status === 404) return { text: 'We cannot find this site. It may have been removed.', retry: false, newSwap: false };
  return { text: `We could not read this site’s changes (error ${status}). Nothing on your site changed.`, retry: true, newSwap: false };
}

/* ------------------------------------------------------------------------- *
 * The catalogue, as the builder reads it
 * ------------------------------------------------------------------------- */

/** The conditions the tag can actually check, as sent. Never a list typed here. */
export const termsOf = (state) => state?.terms ?? [];

export function termById(state, id) {
  return termsOf(state).find((t) => t.id === id) ?? null;
}

/** A term with `options: null` takes free text; one with options takes a choice
 *  from them, and offering a free-text box for it would let somebody type a
 *  value the tag can never match. */
export const termIsFreeText = (term) => term?.options == null;

/** What we will not swap — folded into the panel, where a refusal can happen. */
export const refusalNotes = (state) => state?.refusal_notes ?? [];

/** And what a rule cannot look at, with the reason (§3.2). */
export const cannotOffer = (state) => state?.cannot_offer ?? [];

/** Refusals the route can answer with, in the room's words. The server's own
 *  sentence wins whenever it sent one — re-wording a refusal here would put the
 *  rule in two places and the second one would drift. */
export const SWAP_REFUSALS = {
  refused: 'That swap was refused.',
  bad_page_kind: 'That is not a way we can match a page.',
  bad_change_kind: 'That is not something we can change on a page.',
  missing_audience: 'Say who this swap is for: everyone on that page, or only some people.',
  bad_swap: 'That swap is not one we can act on.',
  not_found: 'That swap is not here any more — someone may have removed it.',
  unknown_action: 'That is not something this page can do.',
  bad_workspace: 'That site is not one this account can change.',
  forbidden: 'This account can look at these changes but not change them.',
  preview_unavailable: 'We cannot make a preview link just now. Nothing was changed.',
  preview_switched_on: 'This swap is switched on, so there is nothing to preview. Switch it off to see it on its own first.',
  preview_paused: 'Changes are paused on this site, so there is nothing to preview until you resume them.',
  no_site_url: 'This workspace has no site address, so there is nowhere to open a preview.',
  part_of_test: 'This is one version of a test. It is switched, changed and removed with its test.',
  not_a_draft: 'This test has already been launched.',
  not_running: 'This test is not running, so there is nothing to pause.',
  bad_test: 'That test is not one we can act on.',
};

export const swapRefusal = (body) =>
  body?.reason ?? SWAP_REFUSALS[body?.error] ?? 'That could not be saved. Nothing was changed.';
