/**
 * THE READINGS THAT START BEFORE THE ROUTER SPEAKS.
 *
 * Measured on the deploy: the routing call takes seven to nine seconds. Until
 * it answers, the page holds exactly one line — the route step — so second two
 * and second five look identical. Read blind against a rival, that stretch is
 * the one the streaming state lost on, and no wording fixes it: the page needs
 * real work to show, sooner.
 *
 * WHAT CAN HONESTLY RUN THAT EARLY. Only a reading that (a) costs no vendor
 * call and no credit, (b) needs nothing the router decides, and (c) is one this
 * product would run for a question about the site anyway. The DETERMINISTIC
 * FLOOR below is all three: `ASK_DEFAULT_TOOLS` — "the three that describe a
 * site in one breath: how it is doing, what is broken, and whether the tag is
 * even sending" — plus `cvl_recall`, which `ask-turn.ts` appends to EVERY
 * substantive turn ("THE MIND IS PRESENT"). Four SQL queries against our own
 * database, with the arguments the engine would have used.
 *
 * IT STARTED AS ONE READING AND THAT WAS NOT ENOUGH, which is worth recording
 * because the measurement is the argument. With `cvl_recall` alone, the frames
 * were: status and route at 7ms, recall running at 8ms, recall done at 11ms —
 * and then nothing at all until the router answered at 8,022ms. A local query
 * finishes in milliseconds, so ONE of them buys milliseconds. The floor fills
 * the wait with three or four finished lines carrying real durations, and the
 * router's own picks then run against a warm sheet.
 *
 * WHEN THE FRAMES GO OUT, EXACTLY — the rule this module exists to fix in one
 * place. They go out IMMEDIATELY, the moment the reading starts, and the gate
 * is `shouldPrefetch`, checked before the routing call. Buffering them until
 * the router confirms the turn is substantive would hand back the seven to nine
 * seconds this change exists to win, so the promise "a conversational turn
 * grows no checklist" is kept at the GATE instead of after it: `shouldPrefetch`
 * refuses the whole conversational vocabulary both spines name, so a greeting
 * never starts a reading and therefore never shows one. If the router
 * nonetheless answers with no tools for a question that passed the gate, the
 * turn stays conversational and the prefetched outcome is simply unused — it
 * cost one local query — while the step frames that already went out stand,
 * because they are true: that reading really did run.
 */
import type { McpTool } from '../../mcp-server/lib/registry.ts';
import type { PgDriver } from './connections-store.ts';
import { COVERAGE_LINE } from './ask-copy.ts';
import {
  ASK_DEFAULT_TOOLS,
  MAX_TOOLS_PER_TURN,
  runAskTools,
  TOOL_WORDS,
  type AskAuthority,
  type AskStep,
  type AskToolOutcome,
  type AskToolRequest,
} from './ask-tools.ts';
import { RECALL_ROWS } from './ask-metrics.ts';
import { readingForPage } from './ask-page-map.ts';

/** The mind, with the standing arguments `ask-turn.ts` has always appended. */
const MIND: AskToolRequest = { name: 'cvl_recall', args: { limit: RECALL_ROWS } };

/**
 * WHAT STARTS EARLY, with the arguments the turn would have used anyway, so a
 * prefetched outcome is the one the turn was always going to get. Derived from
 * `ASK_DEFAULT_TOOLS` rather than typed out: the default readings and the floor
 * are the same idea — what this product reads when nothing has told it
 * otherwise — and two lists would drift.
 */
export const READING_FLOOR: readonly AskToolRequest[] = [
  ...ASK_DEFAULT_TOOLS.map((name) => ({ name, args: {} as Record<string, unknown> })),
  MIND,
];

/**
 * WORDS THAT ARE IN THE PRODUCT'S SENTENCES WITHOUT NAMING ANYTHING ON THE
 * SITE. Two kinds, and both are here rather than in the vocabulary because
 * counting them as evidence would make the gate say yes to a greeting:
 *
 *   - ordinary glue: the, your, what, can, you — a question about the assistant
 *     is made almost entirely of these.
 *   - the words that name ASK rather than the site: "ask", "reads", "readings",
 *     "assistant" (which reaches the vocabulary only through "AI-assistant
 *     mentions"). "Are you an assistant?" is a question about the assistant.
 */
export const NOT_THE_SITE: ReadonlySet<string> = new Set([
  // `that` and `got` joined 2026-08-31, and their absence was a latent bug
  // rather than an oversight this file could tolerate: `this` was already here,
  // `that` was not, so the first tool word written with "that" in it made every
  // sentence containing the word look like a question about the site. Caught by
  // `ask-prefetch.test.ts` on "thanks, that helps".
  'that', 'got',
  'the', 'and', 'you', 'your', 'who', 'one', 'what', 'this', 'can', 'take', 'are', 'for', 'from', 'its', 'with',
  'not', 'ask', 'read', 'reads', 'readings', 'assistant', 'never', 'spends', 'new', 'ones', 'cannot', 'yet',
  'past', 'pulls', 'stored', 'file', 'already', 'whether', 'keeping',
]);

/**
 * ONE WORD, ONE FORM. "funnel" and "funnels" are the same word about the same
 * reading, and a gate that knows only the plural reads "how is my funnel
 * doing?" as small talk — which it did, on production, 2026-08-31. A crude
 * fold is the right size of tool here: this is an allowlist of about sixty
 * words, not a language model, and the only word it can be wrong about is one
 * the product itself uses.
 */
const stem = (word: string): string => (word.length > 3 && word.endsWith('s') ? word.slice(0, -1) : word);

/**
 * THE PRODUCT'S OWN WORDS FOR WHAT IT READS, taken from the two places it
 * already says them: `TOOL_WORDS` (the word for each reading, shown on every
 * step frame) and `COVERAGE_LINE` (what Ask can and cannot see, shown under
 * every composer). Derived rather than typed, so a reading that joins the
 * allowlist brings its own vocabulary with it and this file does not become a
 * third list to keep in step.
 */
/**
 * THE WORDS THAT ASK ABOUT THE SITE'S STATE WITHOUT NAMING A READING.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * what needs to be done?" named nothing in `TOOL_WORDS`, so no reading started,
 * the router picked nothing, and the answer was "I don't have new readings on
 * [removed when published: a note that named a real site or a private business detail]
 * data. "What's the update" IS a question about the site. This is a short,
 * explicit list rather than a loosening of the rule, and every entry is a word
 * a greeting does not use — "doing" and "going" are deliberately absent.
 */
// "sessions": owners still type Shopify's word, though owner screens say visits (docs/GLOSSARY.md D2).
const SITUATION_WORDS = ['update', 'updates', 'status', 'happening', 'latest', 'summary', 'overview', 'report', 'sessions'];

const SITE_WORDS: ReadonlySet<string> = new Set(
  [...Object.values(TOOL_WORDS), COVERAGE_LINE, ...SITUATION_WORDS]
    .join(' ')
    .toLowerCase()
    .split(/[^a-z]+/)
    // THE EXCLUSIONS APPLY TO THE WORD AS WRITTEN, before the fold below, because
    // that is how they are written: "readings" is excluded there, and its stem
    // must not slip back in as "reading".
    .filter((word) => word.length >= 3 && !NOT_THE_SITE.has(word))
    .map(stem),
);

/**
 * WHAT A COMPOUND MAY END IN AND STILL BE ABOUT THE SITE. "website" ends in
 * [removed when published: a note that named a real site or a private business detail]
 * the word in the production question this gate refused. The three-letter
 * entries ("tag", "seo", "kpi") are left out on purpose: a three-letter tail
 * lands inside ordinary English and the cost of a yes on a greeting is the one
 * this file exists to avoid.
 */
const SITE_TAILS: readonly string[] = [...SITE_WORDS].filter((word) => word.length >= 4);

const namesAReading = (word: string): boolean =>
  SITE_WORDS.has(word) || SITE_TAILS.some((tail) => word.length > tail.length && word.endsWith(tail));

/**
 * IS THIS A QUESTION ABOUT THE SITE? A cheap deterministic test, and never a
 * model call — a second routing call to decide whether to beat the routing call
 * would be a joke at the owner's expense.
 *
 * IT IS ALSO THE TEST FOR WHETHER A TURN IS SMALL TALK, and that is a second
 * job it took on 2026-08-31 rather than a second gate being written. A turn
 * whose router asked for no readings is silent — no writing line, no
 * follow-ups — only when this line also fails to recognise the question; see
 * `ask-turn.ts`. So a no here is no longer free, and the match below is
 * forgiving about FORM while the allowlist stays exactly as narrow as it was.
 *
 * IT IS AN ALLOWLIST, AND CONSERVATIVE ON PURPOSE. A message counts as being
 * about the site when it uses at least one of the product's own words for
 * something it reads — that word, its stem, or a compound ending in it.
 * Everything else is no, including the whole conversational vocabulary both
 * spines name — a greeting, thanks, small talk, and a question about what the
 * assistant is or can do — none of which uses one of those words. That is the point of the shape: the exclusion is a PROPERTY of the
 * allowlist rather than a second list of hellos to keep current in every
 * language somebody might say hello in.
 *
 * THE COST OF EACH MISTAKE IS NOT SYMMETRIC, which is why it leans this way. A
 * no on a real question loses nothing — that turn behaves exactly as it does
 * today. A yes on a greeting would put a step on a page that promised none.
 */
export function shouldPrefetch(question: string): boolean {
  return question
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((word) => word.length >= 3)
    .map(stem)
    .some(namesAReading);
}

/** A reading already in flight: what it is, and what it found. */
export interface Prefetch {
  /** The readings started, in the order they run. */
  names: readonly string[];
  /** Their outcomes. Never rejects — a reading that fails is a failed outcome,
   *  which is what `runAskTools` returns for every other reading too. */
  outcomes: Promise<AskToolOutcome[]>;
}

/**
 * START THE READINGS THIS TURN WAS GOING TO RUN ANYWAY, now.
 *
 * `onStep` is the TURN'S OWN callback, so these frames are indistinguishable
 * from the ones the router's readings send later — same ids, same words, same
 * running/done pair with real milliseconds. The turn awaits `outcomes` after
 * the router answers; nothing here is fire-and-forget.
 *
 * NO LOCAL CATALOGUE IS PASSED, and that is not an omission: the one reading
 * this service builds itself is `cvl_github_access`, which needs a credential
 * and is never prefetched.
 */
/**
 * THE FLOOR OVER THE DASHBOARD'S OWN WINDOW (2026-09-01). `cvl_kpi` is the
 * one floor reading that takes a window; without this it read the default
 * thirty days while the person looked at a week, and "how many sessions this
 * week" was answered from whichever reading the router happened to pick. Only
 * that reading takes the window; the rest of the floor is what it always was.
 */
export function floorFor(
  window: { from: string; to: string } | null,
  page?: string | null,
): AskToolRequest[] {
  const floor = READING_FLOOR.map((r) =>
    r.name === 'cvl_kpi' && window ? { name: r.name, args: { ...window } } : r,
  );
  /**
   * D2 — THE PAGE SOMEBODY IS STANDING ON ADDS ONE READING, where the map says
   * a reading honestly answers what that page shows. It is added to the FLOOR
   * rather than left to the router, because the router is a model and this is
   * a fact: the person is on that page whether or not a model thinks it is
   * relevant. Never a duplicate — a page whose reading is already in the floor
   * adds nothing.
   */
  const extra = readingForPage(page);
  return extra !== null && !floor.some((r) => r.name === extra)
    ? [...floor, { name: extra, args: {} }]
    : floor;
}

export function startPrefetch(opts: {
  store: PgDriver;
  ws: string;
  question: string;
  onStep: (step: AskStep) => void;
  /** D2 — where the person is standing, so the floor can read that page. */
  page?: string | null;
  /** The dashboard's range, when the launcher reported one. */
  window?: { from: string; to: string } | null;
}): Prefetch | null {
  if (!shouldPrefetch(opts.question)) return null;
  const floor = floorFor(opts.window ?? null, opts.page ?? null);
  const names = floor.map((r) => r.name);
  const started = Date.now();
  const closed = new Set<string>();
  const outcomes = (async (): Promise<AskToolOutcome[]> => {
    try {
      return await runAskTools(opts.store, opts.ws, floor, {
        // ITS OWN LENGTH, not the router's cap. See `maxTools`: the floor is
        // fixed and local, and under the model's cap its last entry — the mind
        // — would be dropped the moment the floor grew.
        maxTools: floor.length,
        onStep: (step) => {
          if (step.state !== 'running') closed.add(step.id);
          opts.onStep(step);
        },
      });
    } catch {
      // A LINE IS NEVER LEFT SPINNING. `runAskTools` turns a reading's own
      // failure into a failed outcome, so reaching here means the runner itself
      // came apart — and a step opened by this module is closed by this module
      // either way. The turn then proceeds as if nothing had been prefetched.
      for (const name of names) {
        if (closed.has(name)) continue;
        opts.onStep({ id: name, label: TOOL_WORDS[name] ?? name, state: 'failed', ms: Date.now() - started });
      }
      return [];
    }
  })();
  return { names, outcomes };
}

/**
 * WHAT THIS TURN READS, from what the router asked for and what already ran.
 *
 * THE MIND IS PRESENT ON EVERY SUBSTANTIVE TURN. What this site already
 * concluded — decisions kept, preferences stated, findings the operators
 * recorded — rides into the brief whether or not the router thought to ask for
 * it. An agent that re-litigates a decision the owner made last week is an
 * agent without a memory, whatever its tables hold. That rule moved here from
 * `ask-turn.ts` when the same reading started arriving early, so there is one
 * place that decides what the turn reads.
 *
 * THE CEILING IS THE ROUTER'S PICKS, PLUS THE FLOOR — and the addition is the
 * one judgement call in this file, so here is the reason. `MAX_TOOLS_PER_TURN`
 * says "a question is not an audit": it exists to stop a MODEL deciding to run
 * eight readings because the question was vague. The floor is not a decision —
 * it is a fixed set, settled before the router speaks, identical on
 * every turn, all of it local SQL with no vendor call, no credit and no
 * per-reading cost that grows with how much it is asked. Counting it against
 * the router's allowance would mean a prefetched turn silently dropping a
 * reading the router DID choose for the question actually asked, which is the
 * one thing worth protecting. So the router still may not pick more than four,
 * the floor rides beside them, and the worst case is eight local queries.
 *
 * DEDUPED BY NAME, prefetched outcome kept — see `runReadings` for the one case
 * where it is not: a router that asks the same reading with different
 * arguments is asking a different question of it.
 */
export function mergeReadings(routed: readonly AskToolRequest[], ran: readonly string[]): AskToolRequest[] {
  const picks: AskToolRequest[] = [];
  for (const request of routed) {
    if (picks.length >= MAX_TOOLS_PER_TURN) break;
    if (picks.some((p) => p.name === request.name)) continue;
    picks.push(request);
  }
  const already = READING_FLOOR.filter((r) => ran.includes(r.name) && !picks.some((p) => p.name === r.name));
  const merged = [...picks, ...already];
  /**
   * THE MIND RIDES ON TOP OF THE CAP, LIKE THE REST OF THE FLOOR (T2.3).
   *
   * It used to yield: `merged.length < MAX_TOOLS_PER_TURN` meant that a router
   * naming a full slate of picks pushed the workspace ledger out of its own
   * turn — no step, no frame, no refusal, just an answer written without the
   * one reading that knows what has already been established.
   *
   * The asymmetry was invisible because it depended on the OTHER door. On a
   * prefetched turn `cvl_recall` has already run, so it arrives in `already`
   * above, which is appended with no reference to the cap at all. The same
   * reading was mandatory or optional depending on whether a prefetch happened
   * to fire — and `MAX_TOOLS_PER_TURN` governs what the ROUTER may ask for, not
   * what this product always reads.
   *
   * The router's own request still wins when it named the mind itself: the
   * dedupe below keeps the arguments it chose rather than the standing ones.
   */
  if (!merged.some((r) => r.name === MIND.name)) merged.push(MIND);
  return merged;
}

/** The same arguments, whatever order they were written in. */
const canonical = (args: Record<string, unknown> | undefined): string =>
  JSON.stringify(Object.entries(args ?? {}).sort(([a], [b]) => a.localeCompare(b)));

/**
 * IS THE PREFETCHED READING THE ONE THIS REQUEST ASKED FOR?
 *
 * A request with no arguments of its own takes whatever the floor took — that
 * is the same query by definition. A request that NAMES arguments must match
 * the floor's exactly, because `cvl_kpi` over a named August is not `cvl_kpi`
 * over the last thirty days, and answering the second while the person asked
 * the first is the failure this product exists to refuse. The mismatch runs its
 * own query and the prefetched outcome is dropped rather than shown beside it.
 */
function servedByFloor(request: AskToolRequest): boolean {
  const floor = READING_FLOOR.find((r) => r.name === request.name);
  if (!floor) return false;
  return Object.keys(request.args ?? {}).length === 0 || canonical(request.args) === canonical(floor.args);
}

/**
 * RUN WHAT IS LEFT, AND HAND BACK THE WHOLE SHEET IN ORDER.
 *
 * A reading that already ran is served from its prefetched outcome and never
 * reaches the runner a second time; everything else runs now, through the same
 * `onStep` callback, so the page cannot tell an early reading from a late one.
 * The outcomes come back in the order the turn asked for them, so the citation
 * sheet and the brief read exactly as they did before any of this existed.
 */
export async function runReadings(opts: {
  store: PgDriver;
  ws: string;
  requests: readonly AskToolRequest[];
  prefetched: readonly AskToolOutcome[];
  local: readonly McpTool[];
  onStep: (step: AskStep) => void;
  /** Who is asking, and whether the thread read a stranger's text — what a write is checked against (ask-tools.ts). */
  authority?: AskAuthority;
  untrustedHistory?: boolean;
}): Promise<AskToolOutcome[]> {
  const early = new Map(opts.prefetched.map((o) => [o.name, o]));
  // A FAILED PREFETCHED READING IS SERVED AS THE FAILURE IT WAS, not quietly
  // retried: it becomes an ordinary `could_not_read` line, and a second query
  // dressed up as a dedupe is work nobody asked for.
  const served = (r: AskToolRequest): AskToolOutcome | undefined => (servedByFloor(r) ? early.get(r.name) : undefined);
  const fresh = await runAskTools(
    opts.store,
    opts.ws,
    opts.requests.filter((r) => served(r) === undefined),
    { local: opts.local, onStep: opts.onStep, authority: opts.authority, untrustedHistory: opts.untrustedHistory },
  );
  const queue = [...fresh];
  return opts.requests.flatMap((r) => {
    const outcome = served(r) ?? queue.shift();
    return outcome ? [outcome] : [];
  });
}
