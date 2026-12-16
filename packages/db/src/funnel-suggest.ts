/**
 * SUGGESTED FUNNELS, BUILT FROM THE SITE'S OWN SHAPE.
 *
 * The owner's words: "it should not be a 'one size fits all' aspect, it should
 * be funnels that are 'smart' that makes sense based on my website structure".
 * The test of that is simple and this module is built to pass it: THERE IS NOT
 * ONE PATH STRING IN THIS FILE. Nothing here knows what `/products` is. Every
 * pattern a suggestion names came out of the workspace's own `events_v2.path`
 * via `autoconfig.ts`'s prefix clustering, and every number quoted came out of
 * a count over that workspace's rows.
 *
 * WHAT IS ALREADY BUILT AND IS REUSED RATHER THAN REDONE (`autoconfig.ts`):
 *   `pathCandidates`      — prefix clustering; a section is a prefix with a
 *                           variable child, a constant leaf is a candidate too,
 *                           `/` never is.
 *   `candidatePeople`     — distinct people and sessions per candidate, under
 *                           the matcher's own predicate.
 *   `survivingCandidates` — the counting floors.
 *   `candidateIntentLift` — the measured join: of the sessions that saw this
 *                           pattern, how many reached this workspace's Intent
 *                           stage.
 *   `assignCandidates`    — interest / consideration / ignore, from that
 *                           evidence and depth alone.
 *
 * WHAT THIS MODULE ADDS: the step composition, the ending step, the owner-facing
 * sentence, and the refusals.
 *
 * THE HONEST LIMIT, and it is on every suggestion rather than in a footnote: a
 * funnel built from a fortnight of one site's paths is MODELLED, not measured.
 * The steps are a proposal about what is worth watching. The numbers the
 * Funnels page then draws for those steps are measured — but nobody has
 * confirmed that these are the right steps, so a suggested funnel is stored as
 * `source = 'suggested'` and stays that way until a person keeps it.
 */

import {
  AUTOCONFIG_MIN_PATTERN_CHILDREN,
  AUTOCONFIG_MIN_PATTERN_SESSIONS,
  AUTOCONFIG_MIN_SESSIONS,
  AUTOCONFIG_WINDOW_DAYS,
  assignCandidates,
  candidateIntentLift,
  candidatePeople,
  pathCandidates,
  pageviewPathCounts,
  survivingCandidates,
  windowSessionCount,
  WINDOW_VISIT_PATHS,
  type AssignedCandidate,
} from './autoconfig';
import {
  CONTACT_METHODS,
  CONTACT_METHOD_EVENT,
  CONTACT_METHOD_WORDS,
  MAX_FUNNEL_NAME,
  type ContactMethod,
} from './funnels';
import { EVENT_LADDERS, ladderIndex, ladderRank } from './stage-rules';
import { coldStartSuggestions, type ColdStartInput } from './funnel-suggest-cold';
import { intentFormSessions } from './page-types/form-store';
import { meaningChain } from './event-meaning';
import { meaningChainInput } from './event-meaning-store';

/** How many suggestions are offered at once. A list nobody reads to the end is
 *  a list that hid its best row; three is what fits on the card without
 *  scrolling, and the sections are offered busiest-first. */
export const MAX_SUGGESTED_FUNNELS = 3;

/**
 * PT14 — THE FEWEST SESSIONS A STEP MAY END A SUGGESTION ON.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * suggestions ended on a `purchase` recorded one time in 30 days, with no
 * session — a last step that reads as "nobody buys". One session is one
 * person's visit and two can be the same person retrying; three is the least
 * we call a step people take.
 *
 * Ruling (PT14 build, 2026-10-14): the epic text says "≥ the per-candidate
 * session floor" (25), but its own acceptance names endings of 3 sessions
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export const SUGGEST_MIN_ENDING_SESSIONS = 3;

export interface SuggestedStep {
  eventKey: string;
  pathContains: string | null;
  /** CVL-821 (owner, 7 Nov): every suggested page step matches its section (the page or a page under it), so it
   *  counts what its section counted; absent on a step with no page. */
  pathMatch?: 'section';
  /** PT16: how the person got in touch, on a contact_click ending; null on
   *  every other step ("any way"). */
  method: string | null;
  /** Distinct sessions that did this step in the window, counted on its own
   *  (not "after the step before" — the funnel itself counts that). Measured. */
  sessions: number | null;
}

export interface SuggestedFunnel {
  name: string;
  steps: SuggestedStep[];
  /** What in the owner's own data this came from, with the real counts. */
  basis: string;
  /** Never 'measured'. See the module note. */
  evidenceClass: 'modelled';
  windowDays: number;
  /** PT17: 'pages' when built from the site's typed pages below the traffic floors
   *  (funnel-suggest-cold.ts); every step's `sessions` is then null. Absent otherwise. */
  builtFrom?: 'pages';
}

/** PT17: on a cold start, `builtFrom` is 'pages', `belowFloor` names the refusal the pages
 *  answered (the UI says "no visits yet" only for not_enough_traffic), and `notCounted` counts the
 *  Needs-you pages it could not use; a refusal carries `notCounted` when there are any. */
export type SuggestResult =
  | {
      status: 'ok'; funnels: SuggestedFunnel[]; windowDays: number;
      builtFrom?: 'pages'; belowFloor?: 'not_enough_traffic' | 'no_structure'; notCounted?: number;
    }
  | { status: 'not_enough_traffic'; reason: string; windowDays: number; notCounted?: number }
  | { status: 'no_structure'; reason: string; windowDays: number; notCounted?: number };

export interface SuggestInput {
  candidates: readonly AssignedCandidate[];
  /** The deepest step this workspace records in enough sessions, or null when
   *  none did. Chosen by the caller from the workspace's OWN mappings
   *  (`chooseEnding`). */
  conversion: Ending | null;
  /** Deeper mapped steps that fired in the window, but in too few sessions to
   *  end on. Named in the basis so a funnel that stops short says why. */
  passedOver?: readonly PassedOver[];
  /** PT15 — event chains (`eventChains`), each its own suggestion. */
  chains?: readonly EventChain[];
  /** PT16: sessions per contact method in the window (`contactMethodSessions`).
   *  Read only when `conversion` is contact_click: each method with at least
   *  `SUGGEST_MIN_ENDING_SESSIONS` sessions becomes its own ending. */
  contactMethods?: readonly ContactMethodCount[];
  windowDays: number;
  totals: { sessions: number; pageviews: number; distinctPaths: number };
}

/** One way of getting in touch and how many sessions used it in the window. */
export interface ContactMethodCount {
  method: string;
  sessions: number;
}

/**
 * PT16 — A CONTACT ENDING, SAID AS WHAT IT IS. `label` names the funnel
 * ("/services → WhatsApp tap"); `phrase` goes in the basis ("a WhatsApp tap").
 * The words never say how a click was sorted, only what the person tapped.
 * Null for anything that is not one of the five methods.
 */
function contactEndingWords(method: string | null | undefined): { label: string; phrase: string } | null {
  if (!method || !(CONTACT_METHODS as readonly string[]).includes(method)) return null;
  const label = `${CONTACT_METHOD_WORDS[method as ContactMethod]} tap`;
  // "WhatsApp" is a name and keeps its capital; the rest are ordinary words.
  const noun = method === 'whatsapp' ? label : label.toLowerCase();
  return { label, phrase: `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}` };
}

const count = (n: number): string => n.toLocaleString('en-US');

/** The pattern, verbatim. It is deliberately not prettified: the owner has to
 *  be able to match the name against a page they can visit, and "Products" is
 *  not a page. */
export const sectionLabel = (pattern: string): string => pattern;

/** "42 in 100 of those visits" — the same shape `headline` uses on the funnel
 *  itself, because two places in one product should not count differently. */
const inHundred = (rate: number): string => `${Math.round(rate * 100)} in 100`;

function nameFor(pattern: string, ending: string): string {
  const full = `${sectionLabel(pattern)} → ${ending}`;
  if (full.length <= MAX_FUNNEL_NAME) return full;
  // Trim the pattern, never the ending: the ending is the point of the funnel.
  const room = MAX_FUNNEL_NAME - ` → ${ending}`.length - 1;
  return `${pattern.slice(0, Math.max(room, 1))}… → ${ending}`;
}

function basisFor(
  candidate: AssignedCandidate,
  conversion: SuggestInput['conversion'],
  passedOver: readonly PassedOver[],
  windowDays: number,
  role: 'section' | 'consideration',
  strongest: boolean,
): string {
  const parts: string[] = [];
  const window = `the last ${windowDays} days`;
  // CVL-759: visits, the section's own distinct count (`candidatePeople`). Its path counts are visits per page now, and
  // adding them up would count a visit once per page it read under the section.
  if (role === 'section') {
    parts.push(
      `${sectionLabel(candidate.pattern)} is one of your site's own sections — ` +
        `${count(candidate.children)} pages under it, ${count(candidate.sessions)} visits in ${window}.`,
    );
  } else {
    parts.push(
      `${sectionLabel(candidate.pattern)} had ${count(candidate.sessions)} visits in ${window}.`,
    );
  }
  // NULL IS NOT ZERO. A candidate nobody measured lift for gets no lift
  // sentence at all, rather than "0%" — which would read as a fact.
  //
  // THE SUPERLATIVE IS SOURCED, OR IT IS NOT SAID. It used to be attached to
  // whichever candidate `assignCandidates` labelled `consideration`, and that
  // was wrong twice:
  //
  //   * that function picks the highest-lift candidate AMONG THE ONES INTEREST
  //     DID NOT ALREADY TAKE, so a section card sitting beside it could be
  //     showing a bigger number — "10 in 100 ... the strongest" next to
  //     "90 in 100" was reachable, and was reached;
  //   * it accepts ANY non-null rate, zero included, and a page nobody
  //     progressed from is not a pull towards anything.
  //
  // So `strongest` is computed by the caller across EVERY measured candidate,
  // and a rate of zero never earns the claim whatever it is compared with.
  if (candidate.intentRate !== null) {
    const rounded = Math.round(candidate.intentRate * 100);
    if (candidate.intentRate <= 0) {
      parts.push(`None of the visits to it went on to a step towards a lead or sale in ${window}.`);
    } else if (rounded < 1) {
      // A real rate that rounds to nothing is not zero, and printing "0 in 100"
      // for it would report the rounding rather than the measurement.
      parts.push('Fewer than 1 in 100 visits to it went on to a step towards a lead or sale.');
    } else if (strongest) {
      parts.push(
        `${inHundred(candidate.intentRate)} visits to it went on to a step towards a lead or sale — ` +
          `the most of any page we measured, which is why it is here.`,
      );
    } else {
      parts.push(`${inHundred(candidate.intentRate)} visits to it went on to a step towards a lead or sale.`);
    }
  }
  const method = contactEndingWords(conversion?.method);
  if (conversion && method) {
    // PT16: a WhatsApp tap is not "your Purchase stage", whatever stage the
    // workspace mapped contact_click to. Say what the person did; its count is
    // on the card's measured line, so it is not said twice.
    parts.push(`It ends at ${method.phrase}, the deepest step your site records in enough visits.`);
  } else if (conversion) {
    parts.push(
      `It ends at ${stepWords(conversion.eventKey)}, the deepest step your site records in enough visits.`,
    );
  } else if (passedOver.length === 0) {
    parts.push(
      `We found no event that counts as a sale or enquiry firing on this site in ${window}, so this funnel ends at ` +
        `the page step. Map an event to a later stage and we can extend it.`,
    );
  } else {
    parts.push(
      `No later step was recorded in at least ${SUGGEST_MIN_ENDING_SESSIONS} visits in ${window}, ` +
        `so this funnel ends at the page step.`,
    );
  }
  if (passedOver.length > 0) parts.push(passedOverSentence(passedOver, window));
  return parts.join(' ');
}

/** Steps in the owner's words — the names the Funnels page shows
 *  (apps/web/src/dashboard/internals/eventNames.js). A key with no name here is
 *  quoted as itself rather than given a guessed one. */
const STEP_NAMES: Record<string, string> = {
  add_to_cart: 'Added to cart',
  checkout_start: 'Started checkout',
  checkout: 'Started checkout',
  payment_info: 'Entered payment details',
  purchase: 'Completed a purchase',
  contact_click: 'Clicked to contact',
  form_start: 'Started a form',
  form_submit: 'Sent a form',
};
const stepWords = (key: string): string => (STEP_NAMES[key] ? `“${STEP_NAMES[key]}”` : key);

/** "We did not end at “Completed a purchase”: it was recorded only once in the last 14 days, …" */
function passedOverSentence(passedOver: readonly PassedOver[], window: string): string {
  const each = passedOver.map((p) =>
    p.events === 1
      ? `${stepWords(p.eventKey)}: it was recorded only once`
      : `${stepWords(p.eventKey)}: it was recorded ${count(p.events)} times, in ${count(p.sessions)} ` +
        `${p.sessions === 1 ? 'visit' : 'visits'}`,
  );
  return (
    `We did not end at ${each.join('; or at ')} in ${window}, too few to show a real number ` +
    `(we need ${SUGGEST_MIN_ENDING_SESSIONS} visits).`
  );
}

function funnelFor(
  candidate: AssignedCandidate,
  conversion: SuggestInput['conversion'],
  passedOver: readonly PassedOver[],
  windowDays: number,
  siteSessions: number,
  role: 'section' | 'consideration',
  strongest: boolean,
): SuggestedFunnel {
  const steps: SuggestedStep[] = [
    // Step 1 is every page view on the site: the honest denominator. Without it
    // the funnel would start at the section and the drop we most want to show —
    // people who arrived and never reached it — would be invisible.
    { eventKey: 'pageview', pathContains: null, method: null, sessions: siteSessions },
    // Null here: suggestFunnels fills it with the step's own count (`pageStepSessions`): visits in the
    // section, as the candidate was counted (CVL-821).
    { eventKey: 'pageview', pathContains: candidate.pattern, pathMatch: 'section', method: null, sessions: null },
  ];
  if (conversion) {
    steps.push({
      eventKey: conversion.eventKey,
      pathContains: null,
      method: conversion.method ?? null,
      sessions: conversion.sessions,
    });
  }
  const methodLabel = contactEndingWords(conversion?.method)?.label;
  return {
    // With no conversion event the funnel is "everyone -> the people who
    // reached this section", and its name is the section. It used to render the
    // pattern on BOTH sides of the arrow — "/blog -> /blog" — a funnel from a
    // page to itself, which is not a thing that can be measured or wanted.
    name: conversion
      ? nameFor(candidate.pattern, methodLabel ?? conversion.eventKey)
      : sectionLabel(candidate.pattern),
    steps,
    basis: basisFor(candidate, conversion, passedOver, windowDays, role, strongest),
    evidenceClass: 'modelled',
    windowDays,
  };
}

/**
 * Turn measured candidates into suggested funnels, or say why there are none.
 *
 * ONE FUNNEL PER THING WE ACTUALLY FOUND. The interest sections each get their
 * own, busiest first. The consideration candidate — the one page whose sessions
 * most often reach Intent — gets its own too, rather than being bolted onto
 * every section funnel: three suggestions that differ by one middle step are
 * one suggestion pretending to be three.
 */
export function composeSuggestions(input: SuggestInput): SuggestResult {
  const { candidates, conversion, windowDays, totals } = input;
  const passedOver = input.passedOver ?? [];

  // PT14 — THE FLOOR IS PEOPLE, NOT PAGE VIEWS. The 500 page-view floor was set
  // for the dead-rule detector, where "matched zero" needs volume. Small
  // [removed when published: a note that named a real site or a private business detail]
  // session floor six times over and was still refused on page views. The
  // session floor is autoconfig's, so the product holds ONE opinion about what
  // "enough people" means.
  if (totals.sessions < AUTOCONFIG_MIN_SESSIONS) {
    return {
      status: 'not_enough_traffic',
      windowDays,
      reason:
        `We cannot suggest funnels from your pages yet. In the last ${windowDays} days this site had ` +
        `${count(totals.sessions)} visits; we start at ${count(AUTOCONFIG_MIN_SESSIONS)} visits. ` +
        `Nothing is wrong — there is just not enough yet to tell a section of the site from a one-off page. ` +
        `You can build a funnel by hand in the meantime.`,
    };
  }

  const sections = candidates
    .filter((c) => c.stage === 'interest')
    .slice()
    .sort((a, b) => b.pageviews - a.pageviews || a.pattern.localeCompare(b.pattern));
  const consideration = candidates.find((c) => c.stage === 'consideration') ?? null;
  const chains = (input.chains ?? []).map((c) => chainFunnel(c, windowDays, totals.sessions));

  if (sections.length === 0 && consideration === null && chains.length === 0) {
    return {
      status: 'no_structure',
      windowDays,
      reason:
        `We looked at ${count(totals.distinctPaths)} pages from the last ${windowDays} days and could not ` +
        `find a part of the site big enough to build a funnel from. We count a section when at least ` +
        `${AUTOCONFIG_MIN_PATTERN_CHILDREN} pages sit under one path and it drew at least ` +
        `${count(AUTOCONFIG_MIN_PATTERN_SESSIONS)} visits. You can still build a funnel by hand.`,
    };
  }

  // THE ONE RATE THAT MAY CARRY A SUPERLATIVE, across every candidate we
  // measured — sections included. `assignCandidates` compares only the
  // candidates Interest did not take, so its winner is not the site's winner
  // and cannot be described as one. A rate of zero is excluded outright: it
  // would otherwise become "the strongest" on a site where nothing was
  // measured above zero.
  const measuredRates = candidates
    .map((c) => c.intentRate)
    .filter((r): r is number => r !== null && r > 0);
  const bestRate = measuredRates.length > 0 ? Math.max(...measuredRates) : null;
  const isStrongest = (c: AssignedCandidate): boolean =>
    c.intentRate !== null && c.intentRate > 0 && bestRate !== null && c.intentRate >= bestRate;

  // Sections lead: they are what an owner recognises. The consideration
  // candidate is the interesting one, so it keeps its place if it is the only
  // thing we found.
  const roles: Array<[AssignedCandidate, 'section' | 'consideration']> = [
    ...sections.map((c) => [c, 'section'] as [AssignedCandidate, 'section']),
    ...(consideration ? [[consideration, 'consideration'] as [AssignedCandidate, 'consideration']] : []),
  ];
  // PT16: a contact ending splits into one ending per method with volume,
  // busiest first, so a WhatsApp tap and a phone tap are separate funnels.
  // Candidate-major: the first candidate's endings all come before the next
  // candidate, so a second method is not crowded out by a third page.
  const endings = contactEndings(conversion, input.contactMethods ?? []);
  const ordered: SuggestedFunnel[] = [];
  for (const [candidate, role] of roles) {
    for (const ending of endings) {
      ordered.push(
        funnelFor(candidate, ending, passedOver, windowDays, totals.sessions, role, isStrongest(candidate)),
      );
    }
  }
  // PT15 — the event chain fills the third slot, and keeps one when the pages
  // would take all three: it is the funnel a shop owner expects, and the page
  // funnels already cover the sections.
  // One slot is reserved; a second chain only takes a slot the pages left empty.
  const pageRoom = MAX_SUGGESTED_FUNNELS - Math.min(chains.length, 1);
  return {
    status: 'ok',
    windowDays,
    funnels: [...ordered.slice(0, pageRoom), ...chains].slice(0, MAX_SUGGESTED_FUNNELS),
  };
}

// ── PT15: funnels from the site's own events ──────────────────────────────

export interface ChainStep {
  eventKey: string;
  /** Distinct sessions with this event in the window. Measured. */
  sessions: number;
  /* [removed when published: a note that named a real site or a private business detail]
   *  payment_info): it is on the chain because it sits between two mapped
   *  steps on the same ladder, and the sentence says so. */
  mapped: boolean;
}

export interface EventChain {
  steps: ChainStep[];
  /** Later rungs of the same ladder that fired, but in too few sessions. */
  passedOver: PassedOver[];
  /** PT26: built from the site's own events that read as an intent step or a conversion
   *  (event-meaning.ts meaningChain), in the order its visitors took them. */
  fromMeanings?: true;
}

/**
 * EVERY VISIT → EACH STEP ON A LADDER THIS SITE MAPS AND RECORDS, in ladder
 * order (`EVENT_LADDERS`: add_to_cart → checkout_start → checkout →
 * payment_info → purchase; form_start → form_submit).
 *
 * A ladder is used only when the workspace maps at least one of its steps to a
 * [removed when published: a note that named a real site or a private business detail]
 * newsletter) and maps neither, so its forms stay out. PT25 (research W6/E8): the
 * form rungs count only forms that are intent — a lead, contact or sign-up form,
 * or one not read yet — never a newsletter or a search box (eventSessions). On a
 * mapped ladder, a rung the site sends but maps nowhere is
 * [removed when published: a note that named a real site or a private business detail]
 * one mapped step.
 *
 * A CHAIN NEVER SKIPS A RUNG IT SAW. Rungs that never fired are not part of
 * this site's flow (`checkout` beside `checkout_start`) and are left out; the
 * chain is the run of fired rungs from the first, each in at least
 * `SUGGEST_MIN_ENDING_SESSIONS` sessions, and it stops at the first thin one,
 * which is named as passed over. A chain needs two steps: one event is a
 * conversion rate, not a funnel.
 */
export function eventChains(
  mappedRows: readonly MappedStepEvent[],
  sentRows: ReadonlyArray<{ eventKey: string; sessions: number; events: number }>,
): EventChain[] {
  const mappedKeys = new Set(mappedRows.map((r) => r.eventKey));
  const sentBy = new Map(sentRows.map((r) => [r.eventKey, r]));
  const chains: EventChain[] = [];
  for (const ladder of EVENT_LADDERS) {
    if (!ladder.some((key) => mappedKeys.has(key))) continue;
    const rungs = ladder.map((key) => ({
      eventKey: key,
      sessions: sentBy.get(key)?.sessions ?? 0,
      events: sentBy.get(key)?.events ?? 0,
      mapped: mappedKeys.has(key),
    }));
    const fired = rungs.filter((r) => r.events > 0);
    const thin = fired.findIndex((r) => r.sessions < SUGGEST_MIN_ENDING_SESSIONS);
    const run = thin < 0 ? fired : fired.slice(0, thin);
    const steps = run.map(({ eventKey, sessions, mapped }) => ({ eventKey, sessions, mapped }));
    if (steps.length < 2 || !steps.some((s) => s.mapped)) continue;
    const passedOver = (thin < 0 ? [] : fired.slice(thin))
      .filter((r) => r.sessions < SUGGEST_MIN_ENDING_SESSIONS)
      .map(({ eventKey, sessions, events }) => ({ eventKey, sessions, events }));
    chains.push({ steps, passedOver });
  }
  return chains;
}

/** The ladder rungs in the owner's words — the same names the Funnels page
 *  shows (apps/web/src/dashboard/internals/eventNames.js), lower-cased. A
 *  closed list: the ladders are. */
const LADDER_WORDS: Record<string, string> = {
  add_to_cart: 'added to cart',
  checkout_start: 'started checkout',
  checkout: 'started checkout',
  payment_info: 'entered payment details',
  purchase: 'completed a purchase',
  form_start: 'started a form',
  form_submit: 'sent a form',
};

function chainFunnel(chain: EventChain, windowDays: number, siteSessions: number): SuggestedFunnel {
  const window = `the last ${windowDays} days`;
  const first = chain.steps[0]!.eventKey;
  const last = chain.steps.at(-1)!.eventKey;
  const done = (key: string) => LADDER_WORDS[key] ?? key;
  const parts = [
    `Built from steps your site records, in the order a visitor takes them: ` +
      `${chain.steps.map((s) => done(s.eventKey)).join(', ')}. Each was recorded in at least ` +
      `${SUGGEST_MIN_ENDING_SESSIONS} visits in ${window}. It starts from every visit, so the first drop is ` +
      `visits that never ${LADDER_WORDS[first] ?? `reached ${first}`}.`,
  ];
  // Equal counts are measured, and still worth saying: they usually mean the
  // first step only fires together with the last.
  if (chain.steps.every((s) => s.sessions === chain.steps[0]!.sessions)) {
    parts.push(`Each of these steps was recorded in the same number of visits (${count(chain.steps[0]!.sessions)}).`);
  }
  if (chain.fromMeanings) {
    parts.push('These are events your own site sends that read as a step towards a sale or enquiry, or as one; their order is the one most visits took.');
  }
  if (chain.passedOver.length > 0) parts.push(passedOverSentence(chain.passedOver, window));
  const full = `${first} → ${last}`;
  return {
    name: full.length <= MAX_FUNNEL_NAME ? full : full.slice(0, MAX_FUNNEL_NAME),
    steps: [
      { eventKey: 'pageview', pathContains: null, method: null, sessions: siteSessions },
      ...chain.steps.map((s) => ({ eventKey: s.eventKey, pathContains: null, method: null, sessions: s.sessions })),
    ],
    basis: parts.join(' '),
    evidenceClass: 'modelled',
    windowDays,
  };
}

/** Distinct sessions and rows per event key over the window. PT25: a form key counts intent forms only. */
export async function eventSessions(
  db: SuggestDriver,
  workspaceId: string,
  keys: readonly string[],
  opts?: { windowDays?: number; now?: string },
): Promise<Array<{ eventKey: string; sessions: number; events: number }>> {
  if (keys.length === 0) return [];
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  const rows = await db.query<{ eventKey: string; sessions: number; events: number }>(
    `SELECT e.event_key AS "eventKey",
            count(DISTINCT e.session_id)::int AS sessions,
            count(*)::int AS events
       FROM events_v2 e
      WHERE e.workspace_id = $1
        AND e.event_key = ANY($4::text[])
        AND e.is_internal = false
        AND e.occurred_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval
        AND e.received_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval - interval '5 minutes'
        AND e.occurred_at <= COALESCE($3::timestamptz, now())
      GROUP BY e.event_key`,
    [workspaceId, String(windowDays), opts?.now ?? null, [...keys]],
  );
  const forms = await intentFormSessions(db, workspaceId, keys, { windowDays, now: opts?.now ?? null });
  if (!forms) return rows;
  const formBy = new Map(forms.map((r) => [r.eventKey, r]));
  return rows
    .map((r) => (FORM_KEYS.has(r.eventKey) ? formBy.get(r.eventKey) ?? { eventKey: r.eventKey, sessions: 0, events: 0 } : r))
    .filter((r) => r.events > 0);
}

const FORM_KEYS: ReadonlySet<string> = new Set(['form_start', 'form_submit', 'form_abandon']);

/**
 * PT16 — the endings one suggestion pass offers. A contact_click ending with
 * methods that each clear `SUGGEST_MIN_ENDING_SESSIONS` becomes one ending per
 * such method, busiest first; with none clearing it, the plain contact ending
 * stays (it counted enough sessions as a whole). Any other ending, or none, is
 * passed through as PT14 chose it.
 */
function contactEndings(
  conversion: Ending | null,
  methods: readonly ContactMethodCount[],
): Array<Ending | null> {
  if (!conversion || conversion.eventKey !== CONTACT_METHOD_EVENT) return [conversion];
  const split = methods
    .filter(
      (m) =>
        (CONTACT_METHODS as readonly string[]).includes(m.method) && m.sessions >= SUGGEST_MIN_ENDING_SESSIONS,
    )
    .slice()
    .sort((a, b) => b.sessions - a.sessions || a.method.localeCompare(b.method));
  if (split.length === 0) return [conversion];
  return split.map((m) => ({ ...conversion, method: m.method, sessions: m.sessions }));
}

/** The two-method seam, same as `funnels.ts` — the connect service's driver has
 *  no `transaction` and nothing reached from here needs one. */
export interface SuggestDriver {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

/** One mapped event past the entry stage, and how much of it the window saw. */
export interface MappedStepEvent {
  eventKey: string;
  stageName: string;
  /** The stage's position in the workspace's own stage model. */
  position: number;
  /** Distinct sessions with this event in the window. A row with no session
   * [removed when published: a note that named a real site or a private business detail] */
  sessions: number;
  /** Rows, session or not. Said out loud when a step is passed over. */
  events: number;
}

export interface Ending {
  eventKey: string;
  stageName: string;
  sessions: number;
  /** PT16: set only on a contact ending split by method; `sessions` is then
   *  that method's sessions. */
  method?: string | null;
}

export interface PassedOver {
  eventKey: string;
  sessions: number;
  events: number;
}

/** Deeper first: stage position, then place on its ladder (checkout_start
 *  beats add_to_cart, whatever the alphabet says), then volume, then the key
 *  so the answer is stable. */
const deeperFirst = (a: MappedStepEvent, b: MappedStepEvent): number =>
  b.position - a.position ||
  ladderRank(b.eventKey) - ladderRank(a.eventKey) ||
  b.sessions - a.sessions ||
  a.eventKey.localeCompare(b.eventKey);

/**
 * PT14 — THE ENDING HAS REAL VOLUME. The deepest stage with a mapped step
 * recorded in at least `SUGGEST_MIN_ENDING_SESSIONS` sessions; inside it, a
 * ladder speaks through its deepest member with volume (checkout_start, not
 * add_to_cart), and between steps that share no ladder the busier one wins —
 * the ladder orders its own rungs, not the rest of the stage.
 *
 * Every deeper step that FIRED, but in fewer sessions, comes back as passed
 * over so the sentence can say why the funnel stops where it does. A step that
 * never fired is not news.
 */
export function chooseEnding(rows: readonly MappedStepEvent[]): {
  ending: Ending | null;
  passedOver: PassedOver[];
} {
  // [removed when published: a note that named a real site or a private business detail]
  // mapping speaks for it.
  const byKey = new Map<string, MappedStepEvent>();
  for (const row of rows) {
    const had = byKey.get(row.eventKey);
    if (!had || row.position > had.position) byKey.set(row.eventKey, row);
  }
  const all = [...byKey.values()];
  const enough = (r: MappedStepEvent) => r.sessions >= SUGGEST_MIN_ENDING_SESSIONS;
  const qualifying = all.filter(enough);

  let ending: MappedStepEvent | null = null;
  if (qualifying.length > 0) {
    const top = Math.max(...qualifying.map((r) => r.position));
    const stage = qualifying.filter((r) => r.position === top);
    const standing = stage.filter((r) => {
      const ladder = ladderIndex(r.eventKey);
      return (
        ladder < 0 ||
        !stage.some(
          (o) => ladderIndex(o.eventKey) === ladder && ladderRank(o.eventKey) > ladderRank(r.eventKey),
        )
      );
    });
    ending = standing.sort((a, b) => b.sessions - a.sessions || a.eventKey.localeCompare(b.eventKey))[0]!;
  }

  const deeper = (r: MappedStepEvent): boolean => {
    if (!ending) return true;
    if (r.position !== ending.position) return r.position > ending.position;
    const ladder = ladderIndex(ending.eventKey);
    return ladder >= 0 && ladderIndex(r.eventKey) === ladder && ladderRank(r.eventKey) > ladderRank(ending.eventKey);
  };
  const passedOver = all
    .filter((r) => r.events > 0 && !enough(r) && deeper(r))
    .sort(deeperFirst)
    .map((r) => ({ eventKey: r.eventKey, sessions: r.sessions, events: r.events }));

  return {
    ending: ending ? { eventKey: ending.eventKey, stageName: ending.stageName, sessions: ending.sessions } : null,
    passedOver,
  };
}

/**
 * Every event this workspace maps past its entry stage, counted over the
 * window, from its OWN mappings — not a constant, and not `purchase`.
 *
 * The entry stage (position 1, where `pageview` lives) is excluded: it is
 * already step 1 of every suggestion. So is any mapping a funnel step cannot
 * reproduce — a page view staged by a path rule, or `autocapture` staged by an
 * href rule. A funnel step is an event key and a page filter, so it would count
 * every page view or every click, not what the stage counts.
 */
export async function mappedStepEvents(
  db: SuggestDriver,
  workspaceId: string,
  opts?: { windowDays?: number; now?: string },
): Promise<MappedStepEvent[]> {
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  return db.query<MappedStepEvent>(
    `WITH mapped AS (
       SELECT m.event_key, s.name AS stage_name, s.position
         FROM event_mappings m
         JOIN stages s   ON s.id = m.stage_id
         JOIN funnels f  ON f.id = s.funnel_id
                        AND f.workspace_id = $1
                        AND f.kind = 'stage_model'
        WHERE m.workspace_id = $1
          AND s.position > 1
          AND m.event_key <> 'pageview'
          AND (m.rule IS NULL
               OR COALESCE(m.rule->>'type', '') NOT IN ('path_pattern', 'session_lookback', 'href_pattern'))
     ), counted AS (
       SELECT e.event_key,
              count(DISTINCT e.session_id)::int AS sessions,
              count(*)::int AS events
         FROM events_v2 e
        WHERE e.workspace_id = $1
          AND e.event_key IN (SELECT event_key FROM mapped)
          AND e.is_internal = false
          AND e.occurred_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval
          AND e.received_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval - interval '5 minutes'
          AND e.occurred_at <= COALESCE($3::timestamptz, now())
        GROUP BY e.event_key
     )
     SELECT m.event_key AS "eventKey", m.stage_name AS "stageName", m.position,
            COALESCE(c.sessions, 0)::int AS sessions, COALESCE(c.events, 0)::int AS events
       FROM mapped m LEFT JOIN counted c ON c.event_key = m.event_key`,
    [workspaceId, String(windowDays), opts?.now ?? null],
  );
}

/** The deepest step this workspace records in enough sessions, or null. */
export async function deepestRecordedStep(
  db: SuggestDriver,
  workspaceId: string,
  opts?: { windowDays?: number; now?: string },
): Promise<Ending | null> {
  return chooseEnding(await mappedStepEvents(db, workspaceId, opts)).ending;
}

/**
 * The whole suggestion pass for one workspace: cluster, measure, assign,
 * compose. Every query underneath is autoconfig's own.
 */
export async function suggestFunnels(
  db: SuggestDriver,
  workspaceId: string,
  opts?: {
    windowDays?: number;
    now?: string;
    /** PT17: the site's typed pages (`coldStartInput`), read only when the traffic refuses. */
    coldStart?: () => Promise<ColdStartInput>;
  },
): Promise<SuggestResult> {
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  const sub = { windowDays, now: opts?.now };
  // autoconfig's readers are typed against the full driver but only ever call
  // `query`; the cast is the seam, not a shortcut around one.
  const wide = db as unknown as Parameters<typeof pageviewPathCounts>[0];

  const paths = await pageviewPathCounts(wide, workspaceId, sub);
  const sessions = await windowSessionCount(wide, workspaceId, sub);
  const pageviews = paths.reduce((sum, row) => sum + row.pageviews, 0);
  const totals = { sessions, pageviews, distinctPaths: paths.length };

  // Suggestion floors (PT14): sessions, not page views, and the main section
  // kept even when it is most of the site.
  const clustered = pathCandidates(paths, {
    minPatternPageviews: AUTOCONFIG_MIN_PATTERN_SESSIONS,
    exemptMainSection: true,
  });
  const patterns = clustered.map((c) => c.pattern);
  const people = await candidatePeople(wide, workspaceId, patterns, sub);
  const measured = survivingCandidates(clustered, people);
  const lift = await candidateIntentLift(
    wide,
    workspaceId,
    measured.map((c) => c.pattern),
    sub,
  );
  const assigned = assignCandidates(measured, lift);
  const mapped = await mappedStepEvents(db, workspaceId, sub);
  const { ending, passedOver } = chooseEnding(mapped);
  // PT26: the site's own events, by what they mean, take the chain slot first: they are its own steps.
  const own = await meaningChainInput(db, workspaceId, { windowDays, now: opts?.now ?? null });
  const ownChain = meaningChain(own.keys, own.order, SUGGEST_MIN_ENDING_SESSIONS, own.visits);
  const chains = [
    ...(ownChain ? [ownChain] : []),
    ...eventChains(mapped, await eventSessions(db, workspaceId, EVENT_LADDERS.flat(), sub)),
  ];

  // PT16: only read per-method counts when the ending is a contact click.
  const contactMethods =
    ending?.eventKey === CONTACT_METHOD_EVENT ? await contactMethodSessions(db, workspaceId, sub) : [];

  const result = composeSuggestions({
    candidates: assigned,
    conversion: ending,
    passedOver,
    chains,
    contactMethods,
    windowDays,
    totals,
  });
  if (result.status !== 'ok') {
    return opts?.coldStart && coldStartApplies(result) ? fromPages(result, await opts.coldStart()) : result;
  }
  // CVL-821 (Orch, 7 Nov): a section whose pages the site also serves under another one (Shopify's product at
  // /collections/x/products/y) is not all of its pages, so its step stays "address contains", as the platform serves it.
  // Read from the site's own visited paths, the ones the sections were clustered from.
  const nests = (pattern: string) => paths.some((row) => row.path.indexOf(`${pattern}/`) > 0);
  for (const funnel of result.funnels) {
    for (const step of funnel.steps) if (step.pathContains && step.pathMatch === 'section' && nests(step.pathContains)) delete step.pathMatch;
  }
  const pathSteps = result.funnels.flatMap((f) => f.steps).filter((s) => s.pathContains);
  const filters = [...new Set(pathSteps.filter((s) => s.pathMatch === 'section').map((s) => s.pathContains!))];
  const contains = [...new Set(pathSteps.filter((s) => s.pathMatch !== 'section').map((s) => s.pathContains!))];
  const counted = new Map((await pageStepSessions(db, workspaceId, filters, { ...sub, contains })).map((r) => [r.pattern, r.sessions]));
  for (const funnel of result.funnels) {
    for (const step of funnel.steps) {
      if (step.pathContains) step.sessions = counted.get(step.pathContains) ?? null;
    }
  }
  return result;
}

/**
 * PT17 / PT-Q9 — WHEN THE SITE'S PAGES ANSWER. The single predicate: behaviour (a), the pages
 * answer both refusals — below the session floor (`not_enough_traffic`) and at or above it with no
 * section to build from (`no_structure`). Behaviour (b), below the session floor only, is this one
 * line: `return result.status === 'not_enough_traffic';`. Measured suggestions are never replaced.
 */
export function coldStartApplies(result: SuggestResult): result is Exclude<SuggestResult, { status: 'ok' }> {
  return result.status === 'not_enough_traffic' || result.status === 'no_structure';
}

/**
 * PT17 (owner ruling F-Q1) — a refusal from the traffic is answered with the funnels the site's
 * typed pages make, when they make any; otherwise the refusal stands. A measured suggestion is
 * never shown beside one.
 */
function fromPages(refusal: Exclude<SuggestResult, { status: 'ok' }>, input: ColdStartInput): SuggestResult {
  const cold = coldStartSuggestions(input.pages, input.facts, input.platform, refusal.windowDays, input.siteType ?? null);
  if (cold.funnels.length === 0) return cold.notCounted > 0 ? { ...refusal, notCounted: cold.notCounted } : refusal;
  return {
    status: 'ok', windowDays: refusal.windowDays, funnels: cold.funnels, builtFrom: 'pages', belowFloor: refusal.status,
    notCounted: cold.notCounted,
  };
}

/**
 * PT16 — sessions per way of getting in touch: `contact_click` grouped by
 * `properties->>'method'`, over the same window and with the same
 * `received_at` lower bound as every other suggestion reader (partition
 * pruning; autoconfig-received-bound.test.ts). Only the five methods a funnel
 * step can filter on are returned. Measured: distinct sessions, a row with no
 * session is not one.
 */
export async function contactMethodSessions(
  db: SuggestDriver,
  workspaceId: string,
  opts?: { windowDays?: number; now?: string },
): Promise<Array<ContactMethodCount & { events: number }>> {
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  return db.query<ContactMethodCount & { events: number }>(
    `SELECT e.properties->>'method' AS method,
            count(DISTINCT e.session_id)::int AS sessions,
            count(*)::int AS events
       FROM events_v2 e
      WHERE e.workspace_id = $1
        AND e.event_key = $4
        AND e.is_internal = false
        AND e.properties->>'method' = ANY($5::text[])
        AND e.occurred_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval
        AND e.received_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval - interval '5 minutes'
        AND e.occurred_at <= COALESCE($3::timestamptz, now())
      GROUP BY 1
      ORDER BY sessions DESC, method ASC`,
    [workspaceId, String(windowDays), opts?.now ?? null, CONTACT_METHOD_EVENT, [...CONTACT_METHODS]],
  );
}

/**
 * Sessions per page filter, under THE FUNNEL STEP'S OWN predicate — a section step's (CVL-821): the normalised
 * path is the filter or under it, as `buildFunnelSql` (apps/web/explore-sql.mjs) runs it, and as the candidate
 * itself was counted (`candidatePeople`) — so the number beside a suggested step is the one that step counts.
 * [removed when published: a note that named a real site or a private business detail]
 *
 * CVL-759: over the window's visits and the raw page paths ingest wrote for them (WINDOW_VISIT_PATHS), not events_v2's
 * [removed when published: a note that named a real site or a private business detail]
 */
export async function pageStepSessions(
  db: SuggestDriver,
  workspaceId: string,
  filters: readonly string[],
  opts?: { windowDays?: number; now?: string; contains?: readonly string[] },
): Promise<Array<{ pattern: string; sessions: number }>> {
  const contains = opts?.contains ?? [];
  if (filters.length === 0 && contains.length === 0) return [];
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  const params: unknown[] = [workspaceId, String(windowDays), opts?.now ?? null];
  const branches = filters.map((filter) => {
    params.push(filter);
    const i = params.length;
    const p = `regexp_replace(split_part(split_part(lower($${i}), '?', 1), '#', 1), '/+$', '')`;
    return `SELECT $${i}::text AS pattern, count(DISTINCT w.session_id)::int AS sessions
              FROM win w WHERE w.path = ${p} OR starts_with(w.path, ${p} || '/')`;
  });
  // CVL-821: a step that stays "address contains" (its pages nest under another section) is counted as the funnel
  // counts it, on the raw path (buildFunnelSql's LIKE).
  for (const filter of contains) {
    params.push(filter);
    const i = params.length;
    branches.push(`SELECT $${i}::text AS pattern, count(DISTINCT w.session_id)::int AS sessions
              FROM win w WHERE w.raw LIKE '%' || $${i} || '%'`);
  }
  return db.query<{ pattern: string; sessions: number }>(
    `WITH win AS (
       SELECT s.session_id, sp.path AS raw, regexp_replace(split_part(split_part(lower(sp.path), '?', 1), '#', 1), '/+$', '') AS path
         FROM ${WINDOW_VISIT_PATHS}
     )
     ${branches.join(' UNION ALL ')}`,
    params,
  );
}
