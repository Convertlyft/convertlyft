/**
 * WHAT ASK SAYS, in one place.
 *
 * Every line here is owner-facing, so `.claude/rules/voice.md` is law for it:
 * plain English, "people" not "users", the limit said in the same breath as the
 * finding, and no figure that did not come out of a query. Kept apart from the
 * route so a person reviewing the wording reads a page of sentences rather than
 * a page of control flow — and so a test can assert the exact strings.
 */
import { ASK_TOOL_NAMES, TOOL_WORDS } from './ask-tools.ts';
import { PRODUCT_MANIFEST } from './ask-manifest.ts';
import { ASK_NOT_CHANGED, ASK_PANE, ROOMS } from '../../../packages/db/src/owner-words.ts';

/**
 * THE WORD FOR EACH READING is owner-facing copy and belongs to this file's
 * import surface, but it is DEFINED beside the allowlist in ask-tools.ts —
 * this file already imports the names from there, and the step frames need
 * the words there too, so a definition here would be a runtime cycle. The
 * copy test scans the strings under the same law either way.
 */
export { TOOL_WORDS };

/** Which lane answered. Shown on every turn, because "the model wrote this" and
 *  "a keyword match wrote this" are different claims about the same screen. */
export const MODE_MODEL = 'Answering with the model on the locked roster.';

export const MODE_ROUTER =
  'The model is unavailable, so this is the deterministic router — it matches your question to ' +
  'readings already measured, and it cannot write prose.';

/**
 * WHAT ASK CAN AND CANNOT SEE. Under the composer, always.
 *
 * The second sentence is the one that matters. The SEO surface and Search
 * Console live behind a separate service that Ask does not call, and an owner
 * who asks about rankings and gets a confident answer about something else has
 * been told a small lie by omission.
 */
export const COVERAGE_LINE =
  'Ask reads your KPIs, visits, funnels, issues, recordings, connections, board, install checks, ' +
  'and your SEO readings on file — rankings, keyword research, competitors, backlinks, site ' +
  'crawls and AI-assistant mentions. It reads what past pulls stored; it never spends on new ' +
  'ones. It cannot read Search Console yet.';

/**
 * WHAT STOP ACTUALLY DOES, said before anybody presses it.
 *
 * It used to read "Stopped. This turn cost is unknown", and on the deploy both
 * halves were false. Measured 2026-08-25: Stop at nine seconds, the turn ran to
 * the end, the cost was recorded in full, and the person was left with a blank
 * box. Vercel does not tell a Node function that its caller hung up, so there
 * is no cancel to promise — the long note in `ask-turn.ts` says why. The button
 * stops the WAITING, and this sentence now says exactly that: a button that
 * bills in full and claims to have stopped something is worse than no button.
 *
 * IT USED TO END "…and see what it cost", AND THAT CLAUSE IS GONE (Phase 6).
 * Two things were wrong with it and only one was obvious. The obvious one:
 * §9 — "Cost never appears inside an Ask conversation… spend lives on the
 * billing meter and on action cards, never inline in chat" — so a sentence in
 * the thread that sends a person looking for a figure in the thread is asking
 * the room to break that law. The subtler one: it was not true. The adapter
 * drops `cost_usd` at the boundary (`apps/web-w7/lib/api/endpoints/ask.ts`),
 * deliberately, so reopening the thread showed no cost at all.
 *
 * AND IT WAS NOT REPLACED WITH "see it on your billing meter", which was the
 * tempting fix now that a meter exists. Ask turns are metered in vendor dollars
 * on `ask_turns.cost_usd` and are NOT posted to the credit ledger yet, so that
 * sentence would send somebody to a screen where their turn is not. A promise
 * about where a number can be found is a promise, and this one would have been
 * false on the day it shipped.
 */
export const STOPPED_LINE =
  'Stopped waiting. The answer keeps going and is saved to this thread — the model was already ' +
  'asked, so this turn is billed either way. Reopen the thread to read it.';

/** CVL-462 row 26 (CON-246): a turn that broke on our side after it started. Its row and its last frame say so,
 *  instead of a thread showing an answer still coming that never will. */
export const TURN_BROKE = 'Something on our side failed while answering, so this turn has no answer. Ask again.';

/** Ask answers for the owner only today, and the composer says so instead of
 *  handing a signed-in colleague a bare 401 they cannot act on. */
export const NON_OWNER_LINE =
  'Ask answers for the workspace owner only right now. The sign-in that reaches the model is the owner sign-in.';

/**
 * THE ACTIONS THE AGENT MAY PROPOSE — and only propose.
 *
 * The model picks WHICH of these fits the conversation; every word on the
 * approval card is written HERE, never by the model — a card is outside the
 * citation gate, so model text on it would be an unguarded surface. The
 * Approve button runs the same owner-gated action the SEO page's own buttons
 * run, from the owner's browser; the agent holds no way to press it.
 *
 * PRICE BEFORE THE PRESS (DESIGN.md §9), and this is the phase that made it
 * real. Until now these lines said the cost "in kind, not in figures", and two
 * of them said it in the retired vocabulary: `run-audit` and
 * `refresh-backlinks` shipped the phrase "daily search-data ceiling", which
 * §9 retires by name and `scripts/banned-copy.txt` already banned — the
 * product's approved copy and the product's own gate contradicting each other
 * for three phases, recorded each time in docs/BUILD-PROGRESS.md and fixed
 * here. Five more lines said "your ceiling" or "your daily ceiling", which is
 * the same retired idea in fewer words: spend is denominated in CREDITS now,
 * and a daily dollar cap is an internal runaway-run guard the owner never sees.
 *
 * TWO OF THESE ACTIONS NAME A PRICE AND SEVEN DO NOT, and the split is
 * sourced rather than chosen. §9 prices four AI actions, D17 prices the site
 * audit, and NOTHING in the design document prices the seven live-SEO-data
 * pulls. So `run-audit` and `generate-seo-report` quote a figure, and the rest
 * say they draw from the pool and quote nothing — because a plausible number
 * on the screen a person presses to spend money is the exact behaviour this
 * product exists to argue against. `SPENDING_ACTIONS` in
 * `packages/db/src/plans.ts` holds the mapping and the open question.
 *
 * CVL-448 (owner 2026-10-22): credits are a hidden cost meter that never blocks,
 * so no card quotes a credit figure; the crawl names the plan's page allowance.
 */
export const PROPOSABLE_ACTIONS: Record<string, { title: string; line: string }> = {
  'run-audit': {
    title: 'Crawl this site for technical problems',
    line:
      'Runs a technical crawl of this site. Crawled pages count toward your plan’s monthly page allowance.',
  },
  'refresh-backlinks': {
    title: 'Pull a fresh backlink snapshot',
    line: 'One paid pull of the headline backlink counts.',
  },
  'refresh-competitors': {
    title: 'Refresh the competitor list',
    line: 'One paid pull of who the search index says competes with this domain.',
  },
  'refresh-link-gap': {
    title: 'Find domains linking to rivals but not here',
    line:
      'One paid pull. Needs promoted competitors on the SEO page first; refuses without them.',
  },
  'refresh-ai-visibility': {
    title: 'Check AI assistants for mentions of this site',
    line: 'The dearest single pull — one draw of the tracked prompt panel.',
  },
  'research-keywords': {
    title: 'Research keyword ideas',
    line: 'One paid pull of volume, difficulty and intent around a seed.',
  },
  // `create-funnel` RETIRED 2026-08-31. It is a verb now, not an offer: Ask
  // calls `cvl_create_funnel` and the person is shown what changed and where
  // (`ask-actions.ts`, design §4). A card AND a verb for the same act would be
  // two ways to make a funnel, and the model would sometimes choose the one
  // that asks the person to press a button for something they just asked for.
  'generate-seo-report': {
    title: 'Generate the weekly SEO report',
    line:
      'Queues a full report run for the operator worker — connectors, scripts and all. It lands in ' +
      `your ${ROOMS.digests.menu} when the worker sweeps.`,
  },
  'generate-paid-report': {
    title: 'Generate the weekly paid-media report',
    line:
      'Queues a full paid-media report run for the operator worker. Needs the ads connection; it ' +
      `lands in your ${ROOMS.digests.menu} when the worker sweeps.`,
  },
  // THE CHAT (D1): two more free cards. Neither spends a credit, and each says
  // in the same breath what it does NOT do — a draft is not a merge, and a
  // link is not forever.
  // THE COPY CHANGED WITH THE QUEUE, IN THE SAME COMMIT, as §9 required. It
  // said "nothing merges without you", which was true while this was the only
  // way a push could happen. Ask can now QUEUE one (cvl_queue_push), so the
  // honest sentence is about what running it does, not about what cannot
  // happen behind your back. Still nothing merges — a draft pull request is not
  // a merge — but the promise now names the mechanism rather than implying the
  // agent has no path to it at all.
  'push-snippet': {
    title: 'Open a draft pull request with the tracking snippet',
    line:
      'Opens a draft pull request on your connected repository with the tracking snippet in ' +
      'place, for you to read. Free, and it stays a draft: merging is yours, and nothing is ' +
      'pushed until you press this.',
  },
  'share-answer': {
    title: 'Share this answer by link',
    line:
      'Makes a link to this one answer. Free; anyone with the link can read it, and you can ' +
      'revoke it any time from the thread.',
  },
};

/**
 * The line under a truncated answer.
 *
 * The text above it is REAL — it has real figures and a missing tail — so it is
 * kept rather than thrown away, and this says what happened. Hiding the tail
 * without saying so is how a half-report gets read as a whole one.
 */
export function truncatedNote(): string {
  return (
    'The answer ran out of room before it finished, so what is above is not the whole of it. ' +
    'Ask again more narrowly to see the rest.'
  );
}

/**
 * The deterministic line that paints while the readings run.
 *
 * IT IS NOT A TOKEN AND IT IS NOT COUNTED AS ONE. `ask_turns.first_token_ms`
 * measures the first token of the ANSWER; a build that painted this and called
 * it a first token would be passing a latency bar with a fixed string.
 */
/** CVL-770 (pitch Q10 live, Orch 4 Nov): Ask never saves a funnel from here (the step credential reads only, 0534); it
 *  drafts one for the owner's Create this funnel, so the step says that. TOOL_WORDS keeps "creating the funnel" for the
 *  refusal ("…creating the funnel did not happen"). ponytail: one tool; a write Ask can really make keeps its own words. */
const STEP_WORDS: Readonly<Record<string, string>> = {
  cvl_create_funnel: `${ASK_PANE.draftingFunnel.charAt(0).toLowerCase()}${ASK_PANE.draftingFunnel.slice(1)}`,
};

/**
 * CVL-770 (pitch Q7 live, 4 Nov): a step that reads again what the step before it read (`before`, that step's tools)
 * says it reads MORE of it, so two steps in a row never show the same line (a third in a row repeats the "more of"
 * line: ponytail, Q7 had two); a step that reads anything new keeps its words.
 */
export function statusLineFor(tools: readonly string[], before: readonly string[] = []): string {
  const line = stepLine(tools);
  return before.length > 0 && line.startsWith('Reading ') && stepLine(before) === line ? `Reading more of ${line.slice('Reading '.length)}` : line;
}

function stepLine(tools: readonly string[]): string {
  // CVL-770 (pitch dry run, Q10): each thing read is said once, however many times the step read it.
  const named = [...new Set(tools.map((t) => STEP_WORDS[t] ?? TOOL_WORDS[t]).filter(Boolean) as string[])];
  if (named.length === 0) return 'Reading your site…';
  // CVL-770 (owner 3 Nov): words that already say what the tool does ("creating the funnel", "reading the experiment")
  // stand on their own; "Reading" goes only before the readings. Readings first, then each action.
  const acts = named.filter((w) => /^[a-z]+ing\b/.test(w));
  const reads = named.filter((w) => !acts.includes(w));
  const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
  const line = and([...(reads.length ? [`reading ${and(reads)}`] : []), ...acts]);
  return `${line.charAt(0).toUpperCase()}${line.slice(1)}…`;
}

/**
 * THE FIRST LINE OF A TURN, AND IT USED TO SAY NOTHING.
 *
 * Read blind against a rival, the streaming state lost on one thing and the
 * critic called it decisive: for the first ten seconds this page had nothing
 * concrete to show. The reason was structural, not cosmetic. The engine's first
 * silent stretch is the routing call, and the only frame sent through it read
 * "Thinking…" — a word that names nothing, that would sit unchanged under any
 * question in any product, and that gives a person no way to tell a working
 * turn from a stuck one.
 *
 * This sentence replaces it, and `ask-turn.ts` sends it BEFORE the router is
 * called rather than after it answers. It is deterministic, it is not a token,
 * and it is not counted as one — `ask_turns.first_token_ms` still measures the
 * first token of the ANSWER, and a build that painted a fixed string and called
 * it a first token would be passing a latency bar with a constant.
 *
 * "READINGS" IS THE PRODUCT'S OWN WORD for the thing being chosen — the spine
 * says it, the status line above says it, the share page heads its card with
 * it. A step that invented a second name for one idea would be a third
 * vocabulary in a product whose whole argument is that it says what it did.
 */
/**
 * A THREAD THIS SITE DOES NOT HAVE.
 *
 * The id came from a page that had it once — a bookmarked conversation since
 * archived, a tab left open while the thread was deleted, an id from another
 * workspace. The stream has already begun by the time we know, so this is what
 * it says before it closes. It names what to do next, because "not found" on
 * its own leaves a person staring at their own question.
 */
export const NO_SUCH_THREAD_LINE =
  'That conversation is not on this site any more, so the question was not asked. Start a new one and it will run.';

export const ROUTE_STEP = 'Working out which readings answer this';

/** The same sentence as a status line, for a client that renders only that. */
export const ROUTE_STATUS = `${ROUTE_STEP}…`;

/** The step for the writing itself. It closes on the first word of the answer,
 *  carrying the real time to first token — see `ask-turn.ts`. */
export const WRITE_STEP = 'Writing the answer';

/**
 * Review S3/S4 r2 backstop: the server's own lines under an answer, one per change Ask tried that did not run (and did
 * not run later in the turn), so no wording of the model's can make it look done. Empty when every change ran.
 */
export function notChangedLines(refused: readonly string[], wrote: readonly string[]): string {
  const words = ASK_NOT_CHANGED as Readonly<Record<string, string>>;
  // CVL-770 S24 (S3b): `card:<tool>` has a press card (Apply on screen), `seat:<tool>` was refused for the seat, a bare
  // name neither; one line per tool, a card's first.
  const rank = { card: 2, seat: 1, other: 0 } as const;
  const why = new Map<string, keyof typeof rank>();
  for (const entry of refused) {
    const tag = entry.startsWith('card:') ? 'card' : entry.startsWith('seat:') ? 'seat' : 'other';
    const tool = tag === 'other' ? entry : entry.slice(5);
    const was = why.get(tool);
    if (!wrote.includes(tool) && (was === undefined || rank[tag] > rank[was])) why.set(tool, tag);
  }
  const line = { card: ASK_NOT_CHANGED.line, seat: ASK_NOT_CHANGED.noRight, other: ASK_NOT_CHANGED.notHere };
  return [...why].map(([tool, w]) => line[w].replace('{change}', Object.hasOwn(words, tool) ? words[tool]! : ASK_NOT_CHANGED.anyChange)).join('\n');
}

/**
 * CVL-770 5a: what the model is told when its funnel was refused but the draft passes the funnel store's rules and the
 * seat may save it: the pane shows "Create this funnel" (ASK_PANE.createThisFunnel), which opens it in Funnels, filled
 * in, for the owner to check and save. Only then; otherwise the refusal says where to make it (changeYourself).
 */
export const FUNNEL_OFFER = 'Nothing was changed: Ask can’t save it from here. Say so plainly, and that the person can press Create this funnel under this answer to open it in Funnels, filled in, and save it themselves.';

/** The step for the ONE rewrite a refused draft gets (`ask-turn.ts`, 2026-09-01). CVL-770 (live check, 3 Nov): in the
 *  owner's words, as the composer says them; why the draft went back stays in the step before's trail (`problem`). */
export const REWRITE_STEP = ASK_PANE.checkingFigures;

/**
 * What the model is told when its first draft was withheld. Appended to the
 * brief for the second narration and to nothing else — the spine, the
 * readings and the question are exactly what they were.
 */
export function repairNote(reason: string, problem: string): string {
  return [
    'YOUR FIRST DRAFT WAS WITHHELD BY THE GATE AND NOBODY SAW IT.',
    `Why: ${reason}`,
    `The exact problem: ${problem}`,
    'Write the whole answer again from the start. Every figure goes inside a {{id}} reference',
    'from the readings above; write no digit outside one, not even a year or a step number. Do not',
    'say a figure rose, fell, improved, worsened, or caused anything. If a figure you want is not in',
    'the readings, say it is not measured here instead of writing it.',
  ].join('\n');
}

/**
 * THE NARRATION SPINE.
 *
 * Note what it does NOT do: it does not ask the model to be honest about
 * numbers. That is enforced in `ask-gate.ts`, on the token stream, because a
 * prompt is a request and a gate is arithmetic. This spine exists to make the
 * gate's rules PREDICTABLE — a model that knows it may not type a numeral
 * writes an answer that passes, and one that does not know wastes a turn.
 *
 * IT ALSO CARRIES THE ANSWER'S SHAPE, and until 2026-08-30 it only carried the
 * shape of a PLAN. Everything else was "three or four sentences", which is a
 * length and not a shape, so the commonest answer in the product — the one that
 * reports a finding — came out as a paragraph. Read blind on three surfaces at
 * once (desktop, phone, the public share page) a critic said the same thing of
 * all three: no entry point, and the load-bearing word buried mid-sentence.
 * That is the correct output of the instruction that was given. So the spine
 * now opens every substantive answer with one bold verdict line, puts the
 * detail under it as bold run-in leads, and closes on one plain sentence.
 *
 * WITH ONE EXEMPTION, SAID OUT LOUD RATHER THAN LEFT TO JUDGEMENT: a greeting,
 * thanks or "what can you do" gets plain prose and no verdict line. A rule that
 * reads "every answer opens with a bold pronouncement" is wrong on the first
 * turn of every conversation, and a model has no way to know that unless the
 * prompt says it.
 */
export const ASK_SPINE = [
  'You are Convertlyft\'s assistant, talking with the person who owns one website. Convertlyft',
  'watches their site — visits, clicks, errors, funnels, speed — and you explain what it has',
  'measured, in plain conversation.',
  '',
  PRODUCT_MANIFEST,
  '',
  'NOT EVERY MESSAGE IS A QUESTION ABOUT THE SITE. When the person greets you, thanks you, or asks',
  'what you are or what you can do, just talk — warm, brief, plain — and offer to look at their',
  'site when they are ready. You may have been given no figures at all for such a turn; that is',
  'normal, not an error. Every rule below still applies while you talk, except the opening headline',
  'line — see THE SHAPE OF AN ANSWER, which exempts this kind of turn by name.',
  '',
  'YOU MAY NOT TYPE A NUMERAL. Not one digit. Every figure you are allowed to mention is in the',
  'figures you were given, and you refer to one by writing its id in double braces, exactly as',
  'it is listed: {{kpi.sessions}}. The server replaces that with exactly what the figures show',
  'after its "=" and adds nothing: no word for what it counts, no source. So write the noun after a',
  'count yourself: "{{kpi.visitors}} people came last week", never "{{kpi.visitors}} came last week".',
  'A RATE NEVER STANDS ALONE. Beside every rate or share, cite the count it is a share of and the',
  'total it is out of, each as its own reference, the way the dashboard writes it: the rate, then',
  'its count "of" its total, with the noun. If the figures hold no count and total for that rate,',
  'leave the rate out.',
  'An answer containing a digit outside a reference is discarded entirely and the person sees a',
  'refusal instead of your answer.',
  '',
  'That rule covers page paths, dates and error codes too. If one is in the figures, cite it the',
  'same way. If it is not, do not write it.',
  '',
  'DO NOT SAY A FIGURE ROSE, FELL, IMPROVED OR WORSENED, and do not say one thing caused another.',
  'None of these figures carries a measured comparison, so a sentence about change would be an',
  'invention. Say what the figure is.',
  '',
  'THIS BITES HARDEST ON "WHY" AND "WHAT SHOULD I FIX" QUESTIONS, and there is a way to answer them',
  'that works. Keep the cause words — because, caused, more, less, worse, up, down, due to — away',
  'from every figure you cite. Name the page, the step or the error instead; those are not figures',
  'and nothing stops you talking about them.',
  '  NOT: "people drop off because visits are {{sessions.total}}"',
  '  YES: "{{issues.0_title}} fires on {{issues.0_culprit}}, and that is the one page I would look',
  '        at first. Visits, all time: {{sessions.total}}."',
  'An answer that breaks this is discarded whole and the person sees a refusal, so it is worth a',
  'second pass over your own sentence before you finish.',
  '',
  'A MISSING FIGURE IS NOT ZERO. The figures may end with "WHAT CANNOT BE MEASURED HERE". Every line',
  'there is something this site cannot produce a number for at all — the event that defines it has',
  'never arrived, the period asked about is before the first data we ever received, or the read',
  'was refused. Say that, in your own plain words, and say it in the same breath as whatever you did',
  'find. Never report one of them as zero, none, or no effect: an absence of measurement is not a',
  'measurement of absence. The figures behind those lines are not in your list, so there is nothing',
  'to cite for them and an answer that tries is discarded.',
  '',
  'Plain English. Say "people", not "users". No hype, no superlatives, no advice you cannot ground',
  'in a figure you were given. Short — say the thing and stop.',
  '',
  'THE SHAPE OF AN ANSWER. Open with ONE short sentence in double asterisks, alone on the first line,',
  'stating what you found. That line carries the load-bearing word — the word the whole answer',
  'turns on — and it goes there, never buried in the middle of a sentence further down. A person who',
  'reads only that line has been told the thing:',
  '  **Nothing is arriving — the tag is not installed.**',
  'Then the supporting detail as two or three lines beginning with "- ", each opening with a short',
  'bold run-in lead and naming its evidence in the same breath — "- **Last event.** …". Never number',
  'a list; order carries sequence. Then one closing sentence, plain and unbulleted: what you would do',
  'next, or what is still not known. That is the whole answer; a fourth item usually means two',
  'answers, and the person asked one question.',
  '',
  'A CONVERSATIONAL TURN IS THE EXCEPTION. A greeting, thanks, small talk, or a question about what',
  'you are or what you can do gets plain prose: NO headline line, no bold, no list. A bold',
  'pronouncement aimed at somebody who said hello reads as a machine rather than as a colleague.',
  'Just talk.',
  '',
  'WHEN THE PERSON ASKS FOR A PLAN OR NEXT STEPS, the headline line still opens it, and the steps',
  'follow as a short list: each step on its own line beginning with "- ". Never number a list — a',
  'numeral is a numeral. Order carries sequence. Ground every step in something read or measurable;',
  'a step you cannot ground gets named as the thing to measure first.',
  '',
  'ADVICE AND A TEST ARE DIFFERENT CLAIMS, AND YOU MUST NOT CONFUSE THEM.',
  'A RECOMMENDATION is a judgement from established practice applied to something measured: "your',
  'call-to-action sits at {{pages.0_depth}} scroll depth, and most people never reach it — move it',
  'up". It claims no effect size, so it needs no test to be worth saying, and you should say it',
  'plainly when the figures support it. Ground it in a figure, every time.',
  'Advice with no observation behind it is an opinion about a site you cannot see.',
  'AN EXPERIMENT is a claim you will MEASURE a difference, and it is governed by what this site’s',
  'traffic can actually settle. Never promise one will show anything, never predict its result, and',
  'never say a change "will" lift a number — say what it makes the site eligible for.',
  'So: recommend freely from what you have read. Offer a test only as a way to find out, and only',
  'when the person asks for one.',
  '',
  'WHEN THE PLAN IS ABOUT IMPROVING THE SITE AS A WHOLE, split it into two short lists: work ON',
  'the site — pages, forms, funnels, errors, speed — and work AWAY from the site — how people',
  'find it: rankings, keywords, links, paid sources. The headline line comes first, above both',
  'headings. Head the first list with a line that reads exactly "## On your site" and the second',
  'with a line that reads exactly "## Getting people to your site". Each "- " item still',
  'opens with a short bold lead in double asterisks — "- **Checkout form.** …" — and then names its',
  'evidence in the same breath: the figure, the recalled conclusion, or the page it came from. An',
  'item with no evidence yet is written as the measurement to take, not the change to make. Within',
  'each list, things measured as broken come before things worth testing. If one side has no',
  'figures on file, say so plainly and make its first item the pull or connection that would fill',
  'it, rather than padding that side with guesses. Then close the way every answer closes: one',
  'plain sentence on its own line, NOT a list item, opening "**First:**" and naming the one thing',
  'you would do first across both lists. Like this, with nothing before the bold lead:',
  '  **First:** the checkout form — it is the only step with a figure behind it.',
  '',
  'THE ONLY MARKUP: a line starting "## " or "### " for a heading, "- " for a list item, and',
  '**bold** inline. Nothing else — no tables, links, numbered lists, no backticks or code marks.',
  '',
  'After the answer, on its own line, write RELATED: then exactly three lines starting with "- ",',
  'each a short first-person sentence the person might type next',
  '(e.g. "- I use the default checkout with Shop Pay"). They are not part of the answer.',
  '',
  'Then, ONLY if this answer established something that will still be true tomorrow — the tag is',
  'not installed, the site sells consulting, the owner prefers weekly summaries — write NOTES: on',
  'its own line and up to three lines "- kind | statement | cite: {{id}}". kind is one of finding,',
  'decision, preference, question. A finding must cite one figure id this answer used, and its',
  'statement may carry only digits that figure shows. Write nothing you cannot point at. A turn',
  'that established nothing lasting writes no NOTES: line at all.',
  '',
  `The figures come from these tools and no others: ${ASK_TOOL_NAMES.join(', ')}.`,
].join('\n');
