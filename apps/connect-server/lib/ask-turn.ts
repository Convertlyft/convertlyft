/**
 * ONE TURN, from the question to the row it leaves behind.
 *
 * Split out of `ask-routes.ts` when that file reached the repo's 500-line
 * ceiling. The dispatcher there is a routing table; this is the only part with
 * a shape worth reading on its own, and it is the part that spends money:
 *
 *   1. Say so on the wire before any of it — the opening status frame leaves
 *      first — then open or continue a thread and record the turn as
 *      `streaming`, so a browser that closes mid-answer leaves a half-turn.
 *   2. Refuse, before any spend: a surface nobody ever measured, and a day
 *      already at its ceiling across BOTH ledgers.
 *   3. Route (one model call) -> read (deterministic queries) -> narrate (one
 *      streamed model call, through the citation gate).
 *   4. Record what actually happened — including a turn nobody stayed to
 *      read, which is stored whole and billed for what it really cost.
 */
import type { PgDriver } from './connections-store.ts';
import { appliedFrom } from './ask-actions.ts';
import { executeFrames, historyUntrusted, readUntrusted, situationUntrusted } from './ask-untrusted.ts';
import type { Citation, CitationPayload, GateEvent } from './ask-gate.ts';
import { buildCitations, sheetReadings } from './ask-citations.ts';
import { buildProposals, proveProposals } from './ask-proposals.ts';
import type { AskToolOutcome, AskToolRequest, RunAskToolsOptions } from './ask-tools.ts';
import { mergeReadings, runReadings, shouldPrefetch, startPrefetch } from './ask-prefetch.ts';
import { askedWindow, coverageLimits, readCoverage } from './ask-coverage.ts';
import { chooseSkills, skillNames, skillSections, type SkillPick } from './ask-skills.ts';
import type { Exchange } from './ask-narrate.ts';
import { answerAsked, openConversation, readThread, startTurn, type AskEntry, type AskTurnStatus } from './ask-store.ts';
import type { AskQuestion } from './ask-second-route.ts';
import { localAskTools } from './ask-local.ts';
import { answerWith, blockedReason, failStreamingTurn, heldRouteAsk, ledger, type ExecOutcome, type TurnRow } from './ask-ledger.ts';
import { preflight } from './ask-preflight.ts';
import { recallRows, recordUsed, usedFrom, usedReceipt } from './ask-used.ts';
import { pageReceipt, readingForPage } from './ask-page-map.ts';
import { moveThread, threadProject } from './ask-projects.ts';
import { keepNotes, ownerGuidance } from './ask-notes.ts';
import {
  ASK_SPINE,
  COVERAGE_LINE,
  MODE_MODEL,
  MODE_ROUTER,
  ROUTE_STATUS,
  ROUTE_STEP,
  WRITE_STEP,
  statusLineFor,
  truncatedNote,
  TURN_BROKE,
} from './ask-copy.ts';
import { createSteps } from './ask-steps.ts';
import { secondPass } from './ask-second-pass.ts';
import type { AskRouteDeps } from './ask-routes.ts';

import { contextWindow, pageContextLine, type PageContext } from './ask-context.ts';
import { sink, type TurnResult } from './ask-stream.ts';
import { draftAnswer } from './ask-draft.ts';
import { askLedgerHook } from './vendor-call-report.ts';
import { notifyProposals } from './ask-telegram.ts';

/** What one turn needs, with no transport attached — the seam the HTTP route
 *  and the cvl_ask tool share. */
export interface AskExecDeps {
  env: AskRouteDeps['env'];
  store: PgDriver;
  fetchImpl: typeof fetch;
}

export interface AskExecInput extends Pick<RunAskToolsOptions, 'authority'> { // who is asking (ask-tools.ts)
  ws: string;
  question: string;
  conversationId: string | null;
  surface: string | null;
  context?: PageContext | null;
  /** The owner's answer to a question a prior turn in this thread asked (T5.2). */
  answering?: { turnId: string; answer: string } | null;
  entry?: AskEntry | null;
  /** D15 — the project this question was asked inside, if any. A thread
   *  started on a project page belongs to it; null is the site itself. */
  projectId?: string | null;
}

/**
 * ONE TURN, TRANSPORT-FREE. The HTTP route streams its frames; the cvl_ask
 * tool collects them and keeps the final payload. Everything the turn IS —
 * the ledger gate, the router, the readings, the citation gate, the stored
 * row — lives here once, so the two doors cannot drift.
 */
export async function executeTurn(
  deps: AskExecDeps,
  input: AskExecInput,
  out: ReturnType<typeof sink>,
): Promise<ExecOutcome> {
  // CVL-462 row 26 (CON-246): a throw after the row exists failed nothing (streaming forever); the door still gets it.
  const started: { turnId?: string } = {};
  try {
    return await runTurn(deps, input, out, started);
  } catch (error) {
    if (started.turnId && (await failStreamingTurn(deps.store, started.turnId, TURN_BROKE).catch(() => false))) {
      out.send('refused', { reason: TURN_BROKE });
    }
    throw error;
  }
}

async function runTurn(
  deps: AskExecDeps,
  input: AskExecInput,
  out: ReturnType<typeof sink>,
  started: { turnId?: string },
): Promise<ExecOutcome> {
  const { ws, question, surface } = input;
  const asked = input.conversationId;
  const key = deps.env.OPENROUTER_API_KEY;

  /**
   * THE FIRST FRAME LEAVES BEFORE THE DATABASE IS TOUCHED.
   *
   * Measured on staging over ten turns, 2026-08-31: NOTHING reached the wire
   * for the first 1.64 to 4.21 seconds of a turn, a median of 1.68s. None of
   * that was the model. It was `openConversation`, `readThread`, `startTurn`
   * and the ledger read, all of which ran before the first `send` — so the
   * turn opened on a blank box for as long as our own database took, and a
   * page cannot show what it has not been told.
   *
   * So the status line is the FIRST STATEMENT of the turn, and it is true at
   * that instant: working out which readings answer this is exactly what is
   * about to happen. The route step still opens where the router is actually
   * called, because its `ms` is the router's time and not the database's.
   *
   * NOTHING THAT GATES SPEND MOVED. The never-measured refusal, the no-key
   * defer and the daily ceiling all still stand in front of every fetch, in
   * the same order. A status line already sent is fine before a refusal: the
   * refusal frame follows it, and `refused` is still the last frame such a
   * turn writes before `done`.
   */
  out.send('status', { text: ROUTE_STATUS });

  /**
   * STOP DOES NOT CANCEL THE TURN, BECAUSE ON THIS PLATFORM IT CANNOT.
   *
   * This route used to abort the model calls from `res.on('close')`. Measured
   * on the deploy 2026-08-25: Stop clicked at nine seconds, the server carried
   * on, recorded `status: ready`, billed `cost_usd: 0.010989` in full, and the
   * person was left with their question over a blank box and no explanation.
   * The abort never fires there. The connect service runs inside a Vercel Node
   * function (`staging/api/connect/[provider].mjs` emits the request into it),
   * and that platform does not propagate a client disconnect: `close` arrives
   * when the RESPONSE ends, by which time `finished` is already true. The fix
   * was real on loopback and imaginary on the deploy — the state that produced
   * a comment claiming it was fixed.
   *
   * There is no wiring that recovers it. Vercel gives a Node handler no
   * disconnect signal, and a second request cannot reach the instance running
   * this one. A DB-mediated cancel flag was considered and refused: it would
   * add a read per chunk to every turn, and the money is spent upstream the
   * moment the tokens are generated, so it would still bill for most of what
   * it claimed to save.
   *
   * SO THE PROMISE CHANGED INSTEAD. A disconnect stops the WRITING, never the
   * turn: the answer is finished, stored whole, and its real cost recorded
   * against the ceiling — which is also the honest ledger entry, since a null
   * cost for a call that really happened under-reports spend into the gate
   * that exists to cap it. Nothing is discarded, nothing is billed without a
   * record of what it bought, and the person finds the answer and its price in
   * the thread. `ask-copy.ts`'s Stop sentence now says exactly that, and the
   * behaviour is the same on loopback as on the deploy — the property the
   * previous fix never had.
   */
  const conversationId = asked ?? (await openConversation(deps.store, ws, question));
  // D15 — a thread started inside a project belongs to it. Both ids are
  // checked against this workspace in `moveThread`'s own statement, so a
  // project id from somewhere else files nothing.
  if (!asked && input.projectId) await moveThread(deps.store, ws, conversationId, input.projectId);
  // WHICH PROJECT'S INSTRUCTIONS THIS TURN READS. Taken from the THREAD, not
  // from the request: a follow-up in a project thread is inside that project
  // whether or not the browser says so again.
  const project = await threadProject(deps.store, ws, conversationId);
  // BEFORE the thread is read, so the history this turn is given already
  // carries the answer on the turn that asked (T5.2). A no-op if it asked nothing.
  if (input.answering) await answerAsked(deps.store, ws, conversationId, input.answering.turnId, input.answering.answer);
  const prior = await readThread(deps.store, ws, conversationId);
  const turnId = await startTurn(deps.store, ws, conversationId, question, input.entry ?? null);
  // A thread id from another workspace, or one that never existed: `startTurn`
  // scopes its INSERT in SQL and returns nothing for one. AN EMPTY THREAD IS
  // NOT THAT — a pin's own conversation has no turns until its first re-run,
  // and reading "no turns" as "no thread" made every pin unrunnable (D6).
  if (turnId === '') return { kind: 'no_such_thread' };
  started.turnId = turnId;

  const spend = await ledger(deps.store, ws);
  // The row this turn writes into and the wire it answers on — what every
  // `answerWith` below records against (ask-ledger.ts).
  const row: TurnRow = { store: deps.store, ws, conversationId, turnId, out };

  // THE THREE GATES THAT CAN END A TURN BEFORE IT SPENDS — `ask-preflight.ts`.
  // Split out at the 500-line ceiling; each one's reasoning moved with it.
  const stopped = await preflight({ row, out, store: deps.store, ws, surface, key, spend });
  // `preflight` refuses a turn with no key, so everything below has one. The
  // compiler cannot see that across the call, and this is where it is stated.
  if (stopped || !key) return stopped ?? { kind: 'answered', payload: {} };

  // What the last turn DID, not only what it said — `ask-history.ts` says why.
  const history: Exchange[] = prior
    .filter((t) => t.status === 'ready' || t.status === 'truncated')
    .map((t) => ({
      question: t.question,
      answer: t.answer,
      toolsUsed: t.tools_used,
      refusal: t.refusal,
      cannotMeasure: t.cannot_measure,
      skills: t.skills,
      asked: t.asked ? { question: t.asked.question, answer: t.asked.answer } : null,
    }));

  let requests: AskToolRequest[] = [];
  let chosenSkills: SkillPick[] = [];
  // The one question this turn may end on — from the SECOND route only (T5.2).
  let ask = null as AskQuestion | null; // cast, not annotation: the second pass assigns it in a callback
  let proposals: Array<Record<string, unknown>> = [];
  let routeCost: number | null = null;
  // THE STEPS ARE REAL (D4): every transition on the wire, the final state of
  // each in the row — `ask-steps.ts` holds both and says why.
  const { steps, record, step } = createSteps(out);
  /**
   * NOTHING WAITS ON THE ROUTER THAT DOES NOT HAVE TO. The routing round-trip
   * is the longest silent stretch of a turn — seven to nine seconds measured on
   * the deploy — and three things now leave before it rather than after it.
   *
   * The route step OPENS here, under the status line that left at the top of
   * the turn, and its close below is unconditional — which is how the old rule
   * survives that a greeting gets this pair and NOTHING after it.
   *
   * And the readings this turn would run anyway START here, so a real reading
   * opens, runs and closes inside that same stretch instead of a page holding
   * one line for nine seconds. `ask-prefetch.ts` holds which readings qualify,
   * why only those, and the exact rule for when their frames may go out.
   */
  step({ id: 'route', label: ROUTE_STEP, state: 'running' });
  const routeStarted = Date.now();
  // D2 — the page the person is standing on adds its own reading to the floor,
  // where `ask-page-map.ts` says a reading honestly answers what that page shows.
  const prefetch = startPrefetch({ store: deps.store, ws, question, onStep: step, window: contextWindow(input.context), page: input.context?.page ?? null });
  const onVendorCall = askLedgerHook(deps.store, ws, 'ask'); // 0265: both routes and every draft, one ledger row each
  try {
    const decision = await heldRouteAsk(deps.store, ws, { // CVL-654: held on the platform day
      key,
      fetchImpl: deps.fetchImpl,
      question,
      history, onVendorCall,
      situation: input.context ? pageContextLine(input.context) : null,
    });
    requests = decision.tools;
    // The OWNER'S message, and only it — `chooseSkills` says why (T5.4).
    chosenSkills = chooseSkills(input.question, decision.skills);
    // Validated names off the fixed menu, carrying our copy — `ask-proposals.ts`.
    proposals = buildProposals(decision.propose, ws);
    routeCost = decision.costUsd;
  } catch (cause) {
    // NOTHING FOLLOWS A REFUSAL ON THE WIRE, so the local reading running
    // beside this call is let finish first — its frames belong before it.
    await prefetch?.outcomes;
    // The step closes BEFORE the refusal, because `refused` is the last frame a
    // refused turn may send and a line left spinning is a page still promising.
    step({ id: 'route', label: ROUTE_STEP, state: 'failed', ms: Date.now() - routeStarted });
    const blocked = blockedReason(cause), refusal = blocked ?? `The model could not be reached, so nothing was answered. ${(cause as Error).message}`;
    out.send('refused', { reason: refusal });
    return answerWith(row,
      { status: blocked ? 'refused' : 'failed', answer: '', citations: [], available: {}, refusal, parts: [], steps, related: [] },
      { mode: 'model', tools_used: [], cost_usd: null, first_token_ms: null, mode_line: MODE_MODEL },
    );
  }
  // CLOSED FOR EVERY TURN, because it was opened for every turn: the router has
  // now answered, and that answer took the time this step reports.
  step({ id: 'route', label: ROUTE_STEP, state: 'done', ms: Date.now() - routeStarted });
  const prefetched = prefetch ? await prefetch.outcomes : [];

  /**
   * "THE ROUTER PICKED NO READINGS" IS ONE FACT, AND IT USED TO CARRY TWO.
   *
   * This flag was `requests.length === 0` and was read as "this is small talk,
   * stay quiet". On a greeting that is right. On "give me an end-to-end plan of
   * what to change on the website" it is not: that turn needs no readings and
   * is still the most substantive question this product gets asked.
   *
   * MEASURED ON PRODUCTION, 2026-08-31, five turns, perfect correlation. The
   * three the router gave readings to each emitted a `write` step and a
   * `related` frame; the two it gave none to emitted neither. On the site-plan
   * turn that was EIGHT SECONDS of silence — route done at 3,870ms, first text
   * token at 11,904ms — under a checklist reading "Finished · 1 step", with 315
   * reasoning frames streaming underneath it unshown and no follow-up rows at
   * the end. The person watched a finished list while the answer was being
   * written.
   *
   * SO THE TWO IDEAS ARE SEPARATE. What a turn READS is still the router's
   * decision, below. Whether a turn STAYS QUIET is this line, and it is the
   * line the product already draws: `shouldPrefetch` decides whether a message
   * is about the site at all, and it is the same gate that decides whether a
   * reading may start before the router speaks. A turn is small talk only when
   * BOTH judges say so — the router asked for nothing, and the question names
   * nothing this product reads. Reusing that line rather than writing a second
   * one is deliberate: two tests for "is this small talk" would drift, and the
   * one that already exists is the one a greeting is already measured against.
   */
  const smallTalk = requests.length === 0 && !shouldPrefetch(question);

  // WHAT THIS TURN READS, in one place (`ask-prefetch.ts`): the router's choices
  // plus whatever already ran beside it, deduped by name, bounded by the same
  // ceiling, carrying the mind that rides every substantive turn. A substantive
  // turn the router gave nothing to still keeps what the floor already read —
  // those step frames are on the page, and a `meta` frame that then reported no
  // readings would be the page and the sheet saying different things.
  if (!smallTalk) requests = mergeReadings(requests, prefetched.map((o) => o.name));
  if (!smallTalk) out.send('status', { text: statusLineFor(requests.map((r) => r.name)) });
  const local = localAskTools(deps.env, deps.fetchImpl, { canPress: !input.authority?.scopes });
  const gate = { authority: input.authority, untrustedHistory: historyUntrusted(prior) || situationUntrusted(input.context) }; // SEC-02 thread + CVL-400 open entity
  const [outcomes, coverage] = smallTalk
    ? [[] as AskToolOutcome[], null]
    : await Promise.all([
        runReadings({ store: deps.store, ws, requests, prefetched, local, onStep: step, ...gate }),
        readCoverage(deps.store, ws),
      ]);

  // THE SECOND ROUTE, AT MOST ONCE (`ask-second-pass.ts`). It reads with the gate rebuilt from what the
  // first readings read — the refusal that named these tools included (CVL-462).
  if (!smallTalk) {
    await secondPass({
      outcomes, step, out, turnId,
      baseSituation: input.context ? pageContextLine(input.context) : null,
      route: (situation) => heldRouteAsk(deps.store, ws, { key, fetchImpl: deps.fetchImpl, question, history, onVendorCall, situation }),
      run: (picks) => runReadings({ store: deps.store, ws, requests: picks, prefetched: [], local, onStep: step, ...gate, untrustedHistory: gate.untrustedHistory || readUntrusted(outcomes) }),
      onRouted: (costUsd, question2) => { routeCost = (routeCost ?? 0) + costUsd; ask = question2; },
      onRan: (picks, more) => { outcomes.push(...more); requests = [...requests, ...picks]; },
    });
  }
  // WHAT THIS SITE CAN BE MEASURED FOR AT ALL, applied to the sheet before a
  // word is narrated: a figure derived from a signal that never arrived is
  // deleted rather than published as zero, and the limit that replaces it goes
  // into the brief the model reads. See `ask-coverage.ts`.
  const limits = coverage
    ? coverageLimits(coverage, askedWindow(outcomes))
    : { blocked: new Set<string>(), lines: [] };
  // R1 — the owner's zone; `Wording` in ask-citations.ts says why it is not a figure.
  const sheet = buildCitations(outcomes, limits, { timeZone: input.context?.timeZone ?? null });
  const { citations, refusals } = sheet;
  const brief = sheet.brief + (await ownerGuidance(deps.store, ws, project)); // D14 + D15
  // D17 — WHAT THIS ANSWER DREW ON, as a receipt rather than as a quotation.
  // The ids go on the row; the frame carries the words, grouped. Answers stop
  // quoting notes back, so an old note's numbers stop being re-published as
  // though this turn had just read them.
  const drawn = recallRows(outcomes);
  await recordUsed(deps.store, turnId, usedFrom(drawn));
  out.send('used', usedReceipt(drawn));
  // D2 — WHAT WAS READ FOR THE PAGE, said in the thread. A reading that
  // refused says so and the answer goes ahead without it: half an answer is
  // worse than an answer with a stated hole in it.
  const pageReading = readingForPage(input.context?.page);
  const pageRead = pageReceipt(
    input.context?.page,
    outcomes.some((o) => o.ok && o.name === pageReading),
  );
  if (pageRead) out.send('page', { line: pageRead });
  const used = outcomes.filter((o) => o.ok).map((o) => o.name);
  // A CARD'S PRECONDITION IS PROVED AGAINST THE OUTCOMES THAT EXIST NOW, never
  // against the router's nomination — `ask-proposals.ts` holds the measurement
  // that forced it and why the drop is silent.
  proposals = proveProposals(proposals, outcomes);
  // THE PHONE HEARS WHAT THE SCREEN SHOWS. This used to fire at nomination,
  // before a tool had run, so a card this turn went on to drop still arrived as
  // "PROPOSED — Open a draft pull request" for a workspace whose own reading
  // said GitHub was disconnected. It is sent here instead, from the same list
  // the `meta` frame carries. Still fire-and-forget: a Telegram outage may not
  // slow or fail a turn.
  if (proposals.length > 0) void notifyProposals(deps, { ws, proposals });
  out.send('meta', {
    mode: 'model',
    mode_line: MODE_MODEL,
    tools: used,
    skills: skillNames(chosenSkills),
    // NOMINATED, NEVER PRESSED. Validated names off the fixed menu; the card
    // copy is written server-side and the Approve button runs the same
    // owner-gated action the SEO page runs, from the owner's browser.
    proposals,
    // THE READINGS ARRIVE WHEN THEY ARE READ, NOT WHEN THEY ARE QUOTED. The
    // sheet's own rows, sent here — where they already exist — instead of
    // trickling out as `citation` frames during the median 9.4 seconds the
    // model takes to say its first word. `ask-citations.ts` says why that is
    // honest rather than a prediction, and the gate's frames are untouched.
    readings: sheetReadings(citations),
    could_not_read: refusals,
    cannot_measure: sheet.limits,
    coverage: COVERAGE_LINE,
  });

  // WHAT CHANGED, THE MOMENT IT CHANGED (D15). Sent before the narration
  // rather than with it: the write has already happened by now, and holding
  // the news until the model finishes its sentence would leave the page a
  // whole narration behind the workspace. The owner stays where they are; the
  // frame carries the room and the URL, and a page showing that room refetches
  // itself. Read off the OUTCOMES, so a write that refused produces no frame
  // and the page can never say something changed when nothing did.
  const applied = appliedFrom(outcomes);
  for (const change of applied) out.send('applied', change);
  // AND WHAT THE PAGE MUST RUN ITSELF (§4.3). `/seo/action` is a separate
  // function, so this service cannot call it; the browser can, with the
  // owner's own session, against the same budget gate. Sent here so the pull
  // starts while the answer is still being written rather than after it.
  // SEC-04: a turn that read text a stranger wrote asks for a press first.
  for (const instruction of executeFrames(outcomes, gate.untrustedHistory)) out.send('execute', instruction);

  const state: TurnResult = {
    status: 'streaming',
    answer: '',
    citations: [],
    available: citations,
    refusal: null,
    parts: [],
    steps,
    // Filled from the RELATED tail once the stream ends (D5).
    related: [],
  };
  const spine = chosenSkills.length ? `${ASK_SPINE}

${skillSections(chosenSkills)}` : ASK_SPINE;

  // THE DRAFT, THROUGH THE GATE — and the one rewrite a refused draft gets.
  // `ask-draft.ts` holds both and says why; what comes back is the narration
  // that stands, whether the wire is still live, the RELATED tail, and what a
  // first draft cost when a second was written.
  let narration;
  let tail;
  let live = true;
  let repairCost = 0;
  try {
    ({ narration, tail, live, repairCost } = await draftAnswer({
      store: deps.store, ws, key, fetchImpl: deps.fetchImpl, spine, brief, question, history, citations, state, out, smallTalk, step, record, onVendorCall,
    }));
  } catch (cause) {
    const blocked = blockedReason(cause), refusal = blocked ?? `The answer stopped before it finished. ${(cause as Error).message}`; // CVL-654
    out.send('refused', { reason: refusal });
    return answerWith(row,
      { status: blocked ? 'refused' : 'failed', answer: '', citations: [], available: {}, refusal, parts: [], steps, related: [] },
      {
        mode: 'model',
        tools_used: used,
        cost_usd: routeCost,
        first_token_ms: null,
        mode_line: MODE_MODEL,
        // The `meta` frame above already told this screen what could not be
        // measured here. Dropping it now would leave the stored turn saying
        // less than the one the person watched.
        cannot_measure: sheet.limits,
      },
    );
  }

  if (state.status !== 'refused') {
    state.status = narration.finishReason === 'length' ? 'truncated' : 'ready';
    if (state.status === 'truncated') {
      state.refusal = truncatedNote();
      out.send('note', { text: state.refusal });
    }
    // THE FOLLOW-UPS, after the answer and before done. A stream that ran out
    // of room may hold a partial block, so a truncated turn offers none; small
    // talk offers none either — "what would you like to know?" is the answer,
    // not a row under it. A substantive turn gets them whether or not it read
    // anything: the question a person types next follows the ANSWER.
    if (!smallTalk) {
      state.related = state.status === 'truncated' ? [] : tail.items;
      out.send('related', { items: state.related });
    }
  }

  // THE REAL COST, ALWAYS. Nothing on this path cancels a stream any more, so
  // the final chunk arrives and `usage.cost` with it. The branch that recorded
  // null for an aborted stream went with the abort: a null for a call that
  // really happened under-reports spend into the ceiling that exists to cap it,
  // and "unknown" was only ever honest while there was genuinely no figure.
  const cost = (routeCost ?? 0) + repairCost + (narration.costUsd ?? 0);
  const settled = await answerWith(row, state, {
    mode: 'model',
    mode_line: MODE_MODEL,
    tools_used: used, untrusted: gate.untrustedHistory || readUntrusted(outcomes), // 0339, read by the next turn
    skills: skillNames(chosenSkills),
    ask: ask ? { turn_id: turnId, ...ask } : null,
    proposals,
    applied,
    cost_usd: cost,
    first_token_ms: narration.firstTokenMs,
    could_not_read: refusals,
    // ALSO ON THE FINAL FRAME, not only on `meta`. A client that fell back to
    // the plain-JSON body — the documented behaviour when a proxy buffers the
    // stream — reads this frame and no other, and would otherwise show an
    // answer about an absence with no record of what the absence was.
    cannot_measure: sheet.limits,
  });
  // WHAT THIS TURN KEEPS — after `done`, outside the three-writes cap (T3.3).
  if (!smallTalk && state.status === 'ready' && tail.notes.length > 0) await keepNotes(deps.store, ws, turnId, tail.notes, state.citations, { untrusted: gate.untrustedHistory || readUntrusted(outcomes) });
  return settled;
}
