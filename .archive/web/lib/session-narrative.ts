import type { TimelineStep } from '@convertlyft/db';

/**
 * CVL-156 S5 — the narrative, and the two laws it lives under.
 *
 * LAW 1: report what was observed and in what order; never assert why.
 * Forbidden: "they left because the page was slow." Required: "they reached
 * /checkout; the page reported a largest paint of 4200 ms; they left." The
 * difference is not stylistic. The first is a causal claim this product cannot
 * support from a single session, and an owner who acts on it is acting on our
 * guess. Correlated signals are listed alongside, never as cause.
 *
 * LAW 2: every figure the narrative states is one a stored event row carries.
 * `licensedNarrative` is the gate, and it runs before the payload is returned,
 * so an unlicensed numeral is a 500 in our own logs rather than a confident
 * lie on someone's dashboard. There is no exemption in it, and no sentence
 * needs one: see `shortfallNarrative` for why the only count this module
 * states is spelled as a word.
 *
 * Identifiers — paths and element labels — are quoted verbatim from the steps,
 * so digits inside them ("/checkout/2", a button reading "Save 20%") are data,
 * not claims. The gate removes those verbatim spans before checking what is
 * left, which is exactly the set of numerals the narrative itself asserts.
 */

/** Below this, there is not enough of a session to narrate honestly. */
const MIN_STEPS_FOR_NARRATIVE = 3;

const CAUSAL_PHRASES = [
  'because', 'caused', 'due to', 'which is why', 'as a result',
  'led to', 'made them', 'the reason', 'resulted in',
];

export class UnlicensedFigureError extends Error {}

function lastWithUrl(steps: TimelineStep[]): string | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const url = steps[i]!.url;
    if (url) return url;
  }
  return null;
}

function firstWithUrl(steps: TimelineStep[]): string | null {
  for (const step of steps) if (step.url) return step.url;
  return null;
}

/**
 * The observations that ride alongside the drop-out step. Capped at two: a
 * timeline that lists every signal it holds stops being a reading and becomes
 * the event log the owner already could not read.
 */
function observations(steps: TimelineStep[]): string[] {
  const out: string[] = [];

  const slow = [...steps].reverse().find((s) => typeof s.figures.lcp === 'number');
  if (slow) out.push(`the page reported a largest paint of ${slow.figures.lcp} ms`);

  // Only a stamped interactive dead_click is assertable. An UNSTAMPED row is
  // pre-CVL-141, when a classified CTA still armed the dead timer — opening
  // WhatsApp mutates nothing in-session, so those rows call the click that
  // [removed when published: a note that named a real site or a private business detail]
  // every CTA among them). A row stamped `false` is honest but not friction:
  // the person clicked something that was never interactive, and "no captured
  // change" is the expected outcome of clicking a background, not a finding.
  const dead = [...steps]
    .reverse()
    .find((s) => s.event_key === 'dead_click' && s.target_interactive === true);
  if (dead) {
    out.push(
      dead.element_chain
        ? `a click on ${dead.element_chain} was followed by no captured change on the page`
        : 'a click was followed by no captured change on the page',
    );
  }

  if (out.length < 2 && steps.some((s) => s.event_key === 'exception')) {
    out.push('the page reported an error');
  }

  if (
    out.length < 2 &&
    steps.some((s) => s.event_key === 'form_start') &&
    !steps.some((s) => s.event_key === 'form_submit')
  ) {
    out.push('a form was started and no submit was captured');
  }

  if (out.length < 2) {
    const inp = [...steps].reverse().find((s) => typeof s.figures.inp === 'number');
    if (inp) out.push(`its slowest interaction took ${inp.figures.inp} ms`);
  }

  return out.slice(0, 2);
}

/**
 * The shortfall state. It is a normal 200 carrying the same shape: a session
 * too thin to read is a fact about the session, not an error, and rendering it
 * as a failure would teach owners to distrust a working product.
 */
export function shortfallNarrative(steps: TimelineStep[]): string {
  // Spelled as a word, and that is load-bearing rather than a style choice.
  // The threshold is 3, so 0, 1 and 2 are the only counts this sentence can
  // ever state — writing them as words means the sentence asserts no numeral
  // and needs no figure to license it. The alternative was stamping a derived
  // count onto the first step's figures, which would have put a number in the
  // payload that no event row carried, to satisfy a gate one layer up.
  const seen = steps.length === 0 ? 'no events' : steps.length === 1 ? 'one event' : 'two events';
  return `We can see ${seen} on this session — not enough to say what this person did.`;
}

export function buildNarrative(steps: TimelineStep[], truncated = false): string {
  if (steps.length < MIN_STEPS_FOR_NARRATIVE) return shortfallNarrative(steps);

  const first = firstWithUrl(steps);
  const last = lastWithUrl(steps);
  const clauses: string[] = [];

  if (first) clauses.push(`They arrived on ${first}`);
  if (last && last !== first) clauses.push(`they reached ${last}`);
  clauses.push(...observations(steps));

  // How it ENDED is only knowable when we read to the end. On a truncated
  // session the last step we hold is wherever the cap fell, so "they left"
  // would be a claim about a step we never looked at — the same shape of
  // dishonesty as inventing a figure, and it would read as a complete story.
  clauses.push(
    truncated
      ? 'this session ran longer than we can show here, so how it ended is not in view'
      : steps[steps.length - 1]!.event_key === 'pageleave'
        ? 'they left'
        : 'the session ended',
  );

  return `${clauses.join('; ')}.`;
}

/**
 * The narrative with every identifier it quotes from a step removed — what is
 * left is what the narrative says in its OWN words.
 *
 * Both gates run against this, not against the raw string, and that matters in
 * both directions. A customer path is arbitrary text we did not write: a page
 * at `/why-carts-fail-because-shipping`, or a button reading "Due to high
 * demand, back soon", contains a listed causal phrase without the narrative
 * asserting anything. Checking the raw string would throw on those sessions and
 * [removed when published: a note that named a real site or a private business detail]
 */
function stripVerbatim(narrative: string, steps: TimelineStep[]): string {
  const verbatim = new Set<string>();
  for (const step of steps) {
    if (step.url) verbatim.add(step.url);
    if (step.element_chain) verbatim.add(step.element_chain);
  }
  let stripped = narrative;
  // Longest first, so "/checkout/shipping" is removed before "/checkout".
  for (const span of [...verbatim].sort((a, b) => b.length - a.length)) {
    stripped = stripped.split(span).join(' ');
  }
  return stripped;
}

/** Every numeral the narrative asserts, minus the identifiers quoted from steps. */
export function assertedNumerals(narrative: string, steps: TimelineStep[]): string[] {
  return stripVerbatim(narrative, steps).match(/\d+(?:\.\d+)?/g) ?? [];
}

/**
 * The gate. Returns the narrative when everything it asserts in its own words
 * is licensed by the steps; throws otherwise.
 */
export function licensedNarrative(narrative: string, steps: TimelineStep[]): string {
  const stripped = stripVerbatim(narrative, steps);

  // Licensed by the DIGIT RUNS of each figure, not by its whole rendering. The
  // extractor reads bare digit runs, so a figure rendering with any non-digit
  // character would otherwise fail to license its own numeral: an lcp of -1
  // renders "-1 ms", the extractor yields "1", and a set holding "-1" would
  // reject it — permanently 500ing that one session over a figure it does carry.
  const licensed = new Set<string>();
  for (const step of steps) {
    for (const v of Object.values(step.figures)) {
      for (const run of String(v).match(/\d+(?:\.\d+)?/g) ?? []) licensed.add(run);
    }
  }

  for (const numeral of stripped.match(/\d+(?:\.\d+)?/g) ?? []) {
    if (!licensed.has(numeral)) {
      throw new UnlicensedFigureError(
        `narrative asserts ${numeral}, which no step figure carries`,
      );
    }
  }

  const lower = stripped.toLowerCase();
  for (const phrase of CAUSAL_PHRASES) {
    if (lower.includes(phrase)) {
      throw new UnlicensedFigureError(`narrative asserts cause ("${phrase}")`);
    }
  }
  return narrative;
}
