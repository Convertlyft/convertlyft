// Ask: turning a route into what the page shows, on the DETERMINISTIC lane.
//
// Ask has two lanes since 2026-08-25. The other one asks a model on the
// owner-locked roster to narrate over a typed payload, and holds the same
// invariant by a different mechanism — a citation gate on the token stream
// (apps/connect-server/lib/ask-gate.ts) withholds any answer containing a
// numeral the model produced itself. This file is what answers when no model is
// configured, and what answers a question about a surface nobody ever measured.
//
// THE INVARIANT, HERE: this module authors no numbers. Every figure an owner reads
// here is a field of the row the insight engine computed, copied across without
// arithmetic and without rounding. The only strings written in this file are
// fixed ones, and tests/chatAnswer.test.ts fails if any of them contains a
// digit — which is a cheap, mechanical way to keep the promise that the page
// cannot invent a number. It is not a prompt asking a model to behave; it is an
// arrangement in which there is nothing to invent with.
//
// The second invariant is that a limit is never dropped. Voice law says the
// limit goes in the same breath as the finding, and the row already knows what
// its limit is: `laneState` records what the lane could actually see. A finding
// whose lane refused every row it had is removed entirely rather than shown
// without its number — a title with no reading behind it invites the owner to
// act on something we declined to measure.
//
// Pure — no fetch, no JSX. Seam-tested in tests/chatAnswer.test.ts.

import { SURFACE_LABEL } from './chatRouter';
import { EVIDENCE_CLASSES, evidenceSentence } from './evidence';
import { WORK } from '../../../../../packages/db/src/owner-words';

/** How the number was come by, in the owner's words. Provenance travels with
 *  the claim because a modelled number read as a measured one is the specific
 *  way this product would lose trust. */
const EVIDENCE_WORDS = {
  // The closed three are derived from `evidence.js`, not retyped. This copy
  // said `indexed` meant "Read from what the search index reports", which is
  // wrong for our own crawler's facts — and those are in this class (G2-Q6).
  ...Object.fromEntries(EVIDENCE_CLASSES.map((c) => [c, evidenceSentence(c)])),
  // The rest are this surface's own: only the digest lane can produce them.
  'platform-reported': 'Reported by the ad or search platform, not counted by us.',
  'DDA-modelled': 'Data-driven attribution: an estimate, not a count.',
  'GA4-imported': 'Imported from GA4, which applies its own sampling.',
};

/** For the test that pins all three copies to one definition. */
export const evidenceWordsForTest = EVIDENCE_WORDS;

/** What each lane state forbids, said plainly. `ok` has no limit to state;
 *  `refused` never reaches here because such a row is dropped. */
const LANE_LIMIT = {
  broken:
    'The instrument behind this number is on the known-broken register. Treat it as broken rather ' +
    'than something to optimise around.',
  below_floor:
    'Every row behind this is under the sample floor, so this is direction only — the size is not proven.',
  absent:
    'The lane could not measure this, so treat it as missing data rather than a clean result.',
};

const text = (value) => (typeof value === 'string' ? value.trim() : '');

const label = (surface) => SURFACE_LABEL[surface] ?? surface ?? 'this site';

/** One finding, ready to render. Returns null for a row there is nothing honest
 *  to say about. */
function toBlock(item) {
  if (!item || typeof item !== 'object') return null;
  const title = text(item.title);
  const body = text(item.body);
  // Nothing names the problem — the same fail-closed rule internals/fixPrompt.js
  // applies, for the same reason.
  if (!title && !body) return null;
  if (item.laneState === 'refused') return null;

  const limit = LANE_LIMIT[item.laneState] ?? (item.belowFloor === true ? LANE_LIMIT.below_floor : null);
  const params = {};
  if (item.subjectKind === 'page' && text(item.subject)) params.path = text(item.subject);

  return {
    stableKey: text(item.stableKey) || null,
    severity: text(item.severity) || null,
    title,
    body,
    fix: text(item.fix) || null,
    evidence: Array.isArray(item.evidence) ? item.evidence : [],
    provenance: EVIDENCE_WORDS[item.evidenceClass] ?? null,
    limit,
    link: { page: text(item.surface) || null, params },
  };
}

/** The whole-answer caveat on any answer that carries findings. */
const FINDINGS_LIMIT =
  'Only to-dos Convertlyft could measure are shown here. Anything it could not see is not in this answer.';

const LEAD = {
  unknown:
    'I can only answer from what Convertlyft has already measured on this site. ' +
    'Try one of the questions below, or name a page.',
  empty: 'Ask about a page, a funnel, or what to fix first.',
};

/**
 * Build what the page renders for a route.
 *
 * Returns `{ lead, blocks, limit }`. `lead` and `limit` are fixed strings — the
 * numbers all live inside `blocks`, copied from the rows.
 */
export function buildAnswer(route) {
  const kind = route && typeof route === 'object' ? route.kind : null;
  const surface = route?.surface ?? null;

  if (kind === 'absent') {
    return {
      lead:
        `We have not measured ${label(surface)} on this site yet, so there is nothing to report. ` +
        'That is missing data, not a clean result.',
      blocks: [],
      limit: null,
    };
  }

  if (kind === 'clean') {
    // Naming the scope matters here. Someone who asked for a number and is told
    // "nothing is open" has been answered truthfully and unhelpfully, and the
    // gap between the two is where a surface starts feeling evasive. Say what
    // Ask covers, and point at the page that holds the rest.
    return {
      lead:
        `Nothing is open on ${label(surface)} from the latest review. Ask answers from what that ` +
        `review found, so open ${label(surface)} for the underlying numbers.`,
      blocks: [],
      limit: null,
    };
  }

  if (kind === 'findings') {
    const items = Array.isArray(route.items) ? route.items : [];
    const blocks = items.map(toBlock).filter(Boolean);
    if (!blocks.length) {
      return {
        lead:
          'There is nothing here we can report honestly — every reading behind this question was ' +
          'refused by a quality gate.',
        blocks: [],
        limit: null,
      };
    }
    return {
      lead: surface
        ? `This is what we have measured on ${label(surface)}.`
        : `These are the open ${WORK.items}, ${WORK.order.toLowerCase()}.`,
      blocks,
      limit: FINDINGS_LIMIT,
    };
  }

  if (kind === 'empty') return { lead: LEAD.empty, blocks: [], limit: null };

  return { lead: LEAD.unknown, blocks: [], limit: null };
}
