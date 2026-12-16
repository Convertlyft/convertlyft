/**
 * ASK'S REAL LOOP — read, decide, read again, answer; one ask_steps row per model call (CVL-646, Ask S3; ADR 0002).
 *
 * ONE TURN ENGINE (R3-15). This is executeTurn's worker form, not a second backend, and it copies nothing.
 * executeTurn (ask-turn.ts) answers inline on the web request: route → read → at most one second route
 * (ask-second-pass.ts) → narrate through the citation gate. On the worker the same turn is a bounded loop over the SAME
 * functions: the narration spine (ASK_SPINE), the tool menu (askToolCatalogue), the per-call guard (askCallRefusal,
 * which runAskTools calls too), the citation sheet (buildCitations), the gate, the untrusted rule (readUntrusted) and
 * envelope, the step words (statusLineFor, WRITE_STEP, REWRITE_STEP) and the one vendor_calls writer. What the loop
 * changes is only the shape: "at most one second route" becomes "until the model has what it needs, within
 * ASK_STEP_LIMIT". Reads go through the ToolDoor (S4's door; the worker holds no analytics table).
 *
 * LAYERING. packages/db cannot import connect-server (it never does). This file lives with the turn engine it shares
 * parts with, and the worker's entry (scripts/ask-worker.ts) imports both and hands askLoopHandlers to
 * packages/db's runWorker — the way scripts/watch-sweep.ts already runs connect-server code on a Railway job.
 *
 * A STEP. The model is shown the conversation so far and, on a reading step, the tools. Its reply either asks for
 * tools (ask-loop-call.ts: guard, held ids, door; at most MAX_CALLS_PER_STEP), asks the owner one concrete thing
 * (ask_owner, which ends the turn on that question), or answers. An answer must pass ask-loop-checks.ts; one that does
 * not is retried with the reason (outcome `retried`), and so is a failed call. The last step offers no site tools, so
 * the twelfth step is always an answer; when nothing passes, the part that did — or what was counted, or for a "do"
 * request a fixed concrete question — is the answer (R3-9, R3-13). Everything the step saw and did goes on `output`.
 */
import type { StepContext, StepHandler } from '../../../packages/db/src/ask-worker.ts';
import type { ClaimedStep, StepResult } from '../../../packages/db/src/ask-runner.ts';
import type { ToolDoor, ToolDoorPressCard } from '../../../packages/db/src/ask-tool-door.ts';
import type { McpTool } from '../../mcp-server/lib/registry.ts';
import type { CitationPayload } from './ask-gate.ts';
import { ASK_TOOL_NAMES, askToolCatalogue, type AskAuthority } from './ask-tools.ts';
import { spec } from '../../../packages/tools/src/index.ts';
import { PUBLIC_KPI_SPEC } from '../../../packages/tools/src/public-kpi-spec.ts';
import { PUBLIC_SPECS } from '../../../packages/tools/src/public-specs.gen.ts';
import { askWriteTools } from './ask-actions.ts';
import { notChangedLines, REWRITE_STEP, ROUTE_STEP, WRITE_STEP, statusLineFor } from './ask-copy.ts';
import { resolveAsk } from './ask-second-route.ts';
import { ASK_LANES, DEFAULT_LANE, laneModel, type AskLaneName } from './ask-lanes.ts';
import type { AskChat, ChatMessage, ChatReply, ChatRequest, ChatTool } from './ask-chat.ts';
import { emptyHeld, withoutHeldParams, type HeldState } from './ask-held.ts';
import { checkAnswer, countedAnswer, DO_FALLBACK_QUESTION, gate, isDoRequest, retryNote, TOOL_DESCRIPTION_CAP, type AnswerProblem } from './ask-loop-checks.ts';
import { LANE_UP, type Route, type RouteInput, type SkillRoute } from './ask-router.ts';
import { resolveSkills, skillNames, skillsFromMessage, SKILL_NAMES } from './ask-skills.ts';
// The system prompt lives in ask-loop-prompt.ts (this file stays under ask-routes' 500-line limit); re-exported here.
import { ASK_OWNER, ASK_OWNER_TOOL, systemPrompt } from './ask-loop-prompt.ts';
export { ASK_OWNER, HARD_QUOTE_RULE, loopRules, systemPrompt } from './ask-loop-prompt.ts';
import { ASK_ROUTE } from '../../../packages/db/src/owner-words.ts';
import { parseArgs, runCalls, type CallTrail } from './ask-loop-call.ts';
import { callWorstUsd } from '../../../packages/db/src/model-prices.ts';

/** The fixed step limit (G4: until S6). Every step is one model call. */
export const ASK_STEP_LIMIT = 12;
/** The last step that may read. Steps after it answer only, so a retry of a bad answer still fits under the limit. */
export const LAST_READ_STEP = 9;
/** Tool calls one step may make; the rest of a longer request is dropped. */
export const MAX_CALLS_PER_STEP = 4;
/** Answer retries (empty, a check failed, an unusable question) a turn may spend before it ends on what it has. */
export const MAX_RETRIES = 3;
/** Failed model calls a turn may take; the first is retried. */
export const MAX_FAILED_CALLS = 2;
/** CVL-647 (owner 10-31): the most one turn may spend on model calls. The kill test's $75 a run is its harness's own
 *  cap (scripts/ask-kill-test KILL_TEST_CAP_USD), checked before each of its calls. */
export const ASK_TURN_CEILING_USD = 1;
/** CVL-647: how often a step looks whether its turn was stopped while its model call is out. */
export const STOP_POLL_MS = 2_000;

/** What the next step may do: read (site tools + ask_owner), answer only, or only ask the owner (forced). */
export type StepMode = 'read' | 'answer' | 'ask';

/** Everything the loop carries from one step to the next, on ask_steps.input. Plain JSON. */
export interface LoopState {
  question: string;
  /** The page the question was asked on (S6: the router reads its name). */
  page: string; zone?: string; // zone (CVL-758): the site's report zone when not UTC, from the first step's input
  /** CVL-770 cut #2: what the worker read for the question's shape before the first model call (ask-loop-worker.ts). */
  prefetch?: { shapes: string[]; reads: number; kept: number };
  lane: AskLaneName;
  /** S6: the router's pick on step one (or its fallback), live or shadow; null before step one routed. */
  route: (Route & { skills?: SkillRoute }) | null;
  /** S6: an empty or failed answer already went one lane up this turn (at most once). */
  stepped_up: boolean;
  /** S6: the router was live on step one: only then does a failed answer go a lane up (review-2013 M4). */
  router_live: boolean;
  /** S7: the skills this turn loads, chosen on step one by the server (the owner's words, then the router), never the model. */
  skills: string[];
  /** The conversation after the system prompt (the prompt is rebuilt each step from the spine). */
  messages: ChatMessage[];
  /** Every reading so far, namespaced per call. */
  citations: CitationPayload;
  calls: number;
  /** The write tools that ran and answered, in order: what a claimed change must name (R3-13), and the write cap. */
  wrote: string[];
  /** Write-class calls asked for, run or refused (R3-13: the "do" was attempted). */
  write_attempts: number;
  /** Write tools asked for that did not run: the server adds its own "Not changed yet" line for each (notChangedLines). */
  refused_writes: string[];
  /** A write ran on an earlier step: later steps offer reads and ask_owner only (R3-19: a result never triggers a write). */
  writes_closed: boolean;
  held: HeldState;
  /** The conversation read a stranger's text (S4's marks, or the engine's readUntrusted): writes need a press. */
  untrusted: boolean; press?: boolean; backup?: boolean; // CVL-770 S24 (S3b, M7) / CVL-874: the first step's input said Apply / the backup switch is on; carried
  /** A change that waits for the owner's press (S4's pressCard), when one was refused for that reason. */
  needsPress: ToolDoorPressCard | null;
  mode: StepMode;
  retries: number;
  /** Why the last answer was retried, if one was. */
  last_problem: AnswerProblem['kind'] | 'question' | null;
  failed_calls: number;
  /** The best part-answer so far: whole sentences that passed the gate and the action checks in a withheld draft. */
  partial: string;
  /** CVL-647: what this turn's model calls cost so far: each reply's own cost, or its worst case when the vendor gave
   *  none or the call failed (it may have been billed). */
  spent_usd: number;
}

export function startState(input: Record<string, unknown>): LoopState {
  const question = typeof input.question === 'string' ? input.question : '';
  // S14 (CVL-667): a follow-up's carried summary goes ahead of the question as data, never system text (ask-conversations.ts).
  const earlier = typeof input.earlier === 'string' && input.earlier !== '' ? input.earlier : null;
  return {
    question,
    page: typeof input.page === 'string' ? input.page : '', ...(typeof input.zone === 'string' ? { zone: input.zone } : {}),
    lane: DEFAULT_LANE,
    route: null,
    stepped_up: false,
    router_live: false,
    skills: [],
    messages: [...(earlier ? [{ role: 'user' as const, content: earlier }] : []), { role: 'user', content: question }],
    citations: {},
    calls: 0,
    wrote: [],
    write_attempts: 0,
    refused_writes: [],
    writes_closed: false,
    held: emptyHeld(),
    untrusted: input.untrusted === true, ...(input.press === true ? { press: true } : {}), ...(input.backup === true ? { backup: true } : {}),
    needsPress: null,
    mode: 'read',
    retries: 0,
    last_problem: null,
    failed_calls: 0,
    partial: '',
    spent_usd: 0,
  };
}

export interface LoopMenu {
  /** Every site tool, as the turn engine serves it. */
  catalogue: ReadonlyMap<string, McpTool>;
  /** The site tools as the model sees them (no server-held params), and ask_owner. */
  tools: ChatTool[];
}

/**
 * The public cvl_kpi's description without the one sentence about presenting window.handle: here the server holds
 * the handle and fills it in (ask-held.ts), and the model is told never to write one (review #2018 LOW).
 */
const HANDLE_SENTENCE = 'Pass from/to once, then present the returned window.handle on later calls so the whole chain reads one window. ';
export const LOOP_KPI_WORDS = PUBLIC_KPI_SPEC.description.replace(HANDLE_SENTENCE, '');

/** The site tools the model may call, as the turn engine serves them, without the params the server holds. */
/**
 * CVL-649 S5.2/S5.3: the names Ask's door forwards to production's own tool, with production's words and arguments.
 * CVL-737 slice 1: built from the catalogue's spec (class and scopes, which the write guard reads) and production's
 * words, never from the catalogue twin's implementation, so the twins can go without the menu losing a name.
 */
function productionEntry(name: string): McpTool {
  const words = name === 'cvl_kpi' ? { ...PUBLIC_KPI_SPEC, description: LOOP_KPI_WORDS } : PUBLIC_SPECS[name]!;
  return {
    ...spec(name),
    ...words,
    // Ask's door runs the call on production's door; nothing here runs a tool in process.
    async run() {
      throw new Error(`${name} runs on production's door through Ask's door, never in the loop's process`);
    },
  } as unknown as McpTool;
}

const FORWARDED: ReadonlySet<string> = new Set(['cvl_kpi', ...Object.keys(PUBLIC_SPECS)]);

export function loopTools(base: readonly McpTool[] = askToolCatalogue(askWriteTools())): LoopMenu {
  // CVL-649 S5.2: Ask's door calls production's cvl_kpi, so the model is shown that tool's words and arguments (its
  // window_handle among them, which the server holds and fills from the turn's window), not the catalogue twin's.
  // S5.3: so does every other name production answers from its own registry (public-specs.gen.ts, its snapshot).
  const offered = new Set(base.map((t) => t.name));
  const list = [
    ...base.map((t) => (FORWARDED.has(t.name) ? productionEntry(t.name) : t)),
    // A forwarded name Ask reads whose twin is gone from the catalogue is still offered (CVL-737).
    ...[...FORWARDED].filter((n) => !offered.has(n) && (ASK_TOOL_NAMES as readonly string[]).includes(n)).map(productionEntry),
  ];
  const tools = list.map((t) => ({
    type: 'function' as const,
    function: { name: t.name, description: (t.description ?? '').slice(0, TOOL_DESCRIPTION_CAP), parameters: withoutHeldParams((t.inputSchema ?? { type: 'object', properties: {} }) as unknown as Record<string, unknown>) },
  }));
  return { catalogue: new Map(list.map((t) => [t.name, t])), tools: [...tools, ASK_OWNER_TOOL] };
}

/** What this step offers the model. */
function offerFor(state: LoopState, stepNo: number, menu: LoopMenu): Pick<ChatRequest, 'tools' | 'toolChoice'> {
  if (state.mode === 'ask') return { tools: [ASK_OWNER_TOOL], toolChoice: { type: 'function', function: { name: ASK_OWNER } } };
  if (state.mode !== 'read' || stepNo > LAST_READ_STEP || stepNo >= ASK_STEP_LIMIT) return {};
  const tools = state.writes_closed ? menu.tools.filter((t) => menu.catalogue.get(t.function.name)?.class !== 'write') : menu.tools;
  return { tools, toolChoice: 'auto' };
}

/**
 * Who asked, derived for THIS step by S4 (deriveAuthority: ask_turns.member_id against the live seat rows), never read
 * from the step's input. The seat feeds the shared guard's write rules; memberId goes to the door with every call.
 */
export type LoopAuthority = AskAuthority & { memberId: string };

export interface LoopDeps {
  chat: AskChat;
  door: ToolDoor;
  /** YYYY-MM-DD in the site's zone (state.zone; UTC without one). */
  today: string;
  /** CVL-770 (owner, 3 Nov: "an interstitial is missing"): writes a reading step's line as it starts, lease-bound. */
  noteStep?: (label: string) => Promise<void>;
  /** Absent (until S4 hands it in), no call leaves for the door and no write runs. */
  authority?: LoopAuthority;
  /** The lane's backup model instead of its pick (the kill test's backup run, G5). */
  backup?: boolean;
  /**
   * S6: the router, asked on step one. `live`: its pick sets the lane; otherwise (SHADOW MODE, until the lane-truth run
   * reaches R) its pick is only recorded and the turn takes the why lane. Absent: no router, the why lane (G14).
   */
  route?: { pick: (input: RouteInput) => Promise<Route & { skills?: SkillRoute }>; live: boolean };
  /** CVL-647: true once the turn was stopped (cancelled); read every STOP_POLL_MS while a model call is out. */
  stopped?: () => Promise<boolean>;
  /**
   * S2 (CVL-645): the step's deadline, the runner's StepContext.signal. It aborts the model call and the door's call in
   * flight, and no call after it leaves; the runner then discards the step's result (timed_out) and its lease is
   * reclaimed.
   */
  deadline?: AbortSignal;
  /**
   * S7: the hard lane's "quote only what a tool returned" rule under every loaded skill (default on). Off only for the
   * kill test's comparison arm (R3-16: skills on the hard lane added unsupported claims).
   */
  hardQuoteRule?: boolean;
  /** CVL-654: holds a model call's worst case on the platform day (ask-platform-hold.ts); absent, no hold. */
  platformHold?: import('./ask-platform-hold.ts').PlatformHolder;
}

export interface LoopStepOutcome {
  state: LoopState;
  result: StepResult;
}

/** Run one step of the loop. Never throws for a model or tool failure: those are this step's outcome. */
export async function loopStep(state0: LoopState, step: Pick<ClaimedStep, 'step_no' | 'turn_id' | 'workspace_id'> & { attempt?: number }, deps: LoopDeps): Promise<LoopStepOutcome> {
  const state: LoopState = structuredClone(state0);
  if (step.step_no === 1 && state.route === null && deps.route) {
    // G14: the question, the page's name and the skill names (none until S7), nothing else. Never throws: a router
    // that gives nothing falls back to the why lane.
    state.route = await deps.route.pick({ question: state.question, page: state.page, skills: [...SKILL_NAMES] });
    if (deps.route.live) state.lane = state.route.lane;
    state.router_live = deps.route.live;
  }
  if (step.step_no === 1) {
    // S7: the owner's own words always load what they name; the router's pick loads only when it is live.
    const live = deps.route?.live && state.route?.skills ? state.route.skills.names : null;
    // resolveSkills: only real names, no repeats, at most MAX_SKILLS_PER_TURN, whatever the router handed back (review-2022 M-2).
    state.skills = skillNames(resolveSkills(live ?? skillNames(skillsFromMessage(state.question))));
  }
  const out = await stepOn(state, step, deps);
  // G14: a live router that gave no pick is said in the step trail, after the first step's own line.
  if (step.step_no === 1 && deps.route?.live && state.route?.by === 'fallback' && out.result.visible) {
    out.result.visible = { label: `${out.result.visible.label} · ${ASK_ROUTE.withoutRouter}` };
  }
  return out;
}

async function stepOn(state: LoopState, step: Pick<ClaimedStep, 'step_no' | 'turn_id' | 'workspace_id'> & { attempt?: number }, deps: LoopDeps): Promise<LoopStepOutcome> {
  const stepNo = step.step_no;
  const lane = ASK_LANES[state.lane];
  const model = laneModel(state.lane, { backup: deps.backup });
  const menu = loopTools();
  const offer = offerFor(state, stepNo, menu);
  const reading = offer.tools !== undefined;
  const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt(state, deps.today, stepNo, deps.hardQuoteRule !== false, state.zone) }, ...state.messages];
  const request = { model, messages, tools: (offer.tools ?? []).map((t) => t.function.name), tool_choice: offer.toolChoice ?? null, max_tokens: lane.minOutputTokens };
  const started = Date.now();
  const trail = (extra: Record<string, unknown>, reply?: ChatReply) => ({
    step_no: stepNo, lane: state.lane, model, request, ms: Date.now() - started,
    ...(stepNo === 1 && state.route ? { route: { ...state.route, live: deps.route?.live ?? false } } : {}),
    skills: state.skills,
    ...(stepNo === 1 && state.prefetch ? { prefetch: state.prefetch } : {}),
    // S8: a step on its lane's backup model (G5: the kill test's backup run) says so, for the admin Routing view.
    ...(deps.backup ? { backup: true } : {}),
    ...(reply ? {
      reply: { text: reply.text, tool_calls: reply.toolCalls, finish_reason: reply.finishReason },
      served_model: reply.model, tokens: { input: reply.inputTokens, output: reply.outputTokens, cached_input: reply.cachedInputTokens },
      cost_usd: reply.costUsd,
    } : {}),
    ...extra,
  });

  // CVL-647: THE CEILING, before the call. What the turn spent plus the most this call can cost (its max_tokens out, its
  // request's bytes in, at the routed model's pinned price) stays within ASK_TURN_CEILING_USD, or the call is never
  // made and the turn ends as turn_ceiling on what it has. A model with no pinned price (or a 0 one) cannot be bounded:
  // refused the same, its spend untouched.
  const worst = callWorstUsd(model, Buffer.byteLength(JSON.stringify(messages)) + Buffer.byteLength(JSON.stringify(offer.tools ?? [])), lane.minOutputTokens);
  // A reclaimed step (S2's lease reclaim) re-runs from its input's spend; each lost attempt's call was billed, so it
  // counts once more at its worst case (review MEDIUM 6).
  const lost = Number.isSafeInteger(step.attempt) && step.attempt! > 1 ? (step.attempt! - 1) * worst : 0;
  const spent = (Number(state.spent_usd) || 0) + lost;
  if (!(worst >= 0) || spent + worst > ASK_TURN_CEILING_USD) {
    return finish(state, 'failed', trail({ outcome: 'turn_ceiling', ceiling: { ceiling_usd: ASK_TURN_CEILING_USD, spent_usd: Math.round(spent * 1e6) / 1e6, next_call_worst_usd: worst } }), 'turn_ceiling');
  }
  const held = deps.platformHold ? await deps.platformHold(worst) : null; // CVL-654: blocked → ends as a ceiling does
  if (held?.block) return finish(state, 'failed', trail({ outcome: 'platform_hold', block: held.block, next_call_worst_usd: worst }), 'turn_ceiling');
  // CVL-647: STOP. While the call is out the step looks whether its turn was cancelled, and aborts the call if it was.
  const stop = new AbortController();
  const watch = deps.stopped ? setInterval(() => { deps.stopped!().then((s) => { if (s) stop.abort(); }, () => {}); }, STOP_POLL_MS) : null;
  let reply: ChatReply;
  try {
    reply = await deps.chat({
      model, messages, maxTokens: lane.minOutputTokens, reasoningEffort: deps.backup ? null : lane.reasoningEffort,
      ...offer, meta: { step_no: stepNo, lane: state.lane }, signal: deps.deadline ? AbortSignal.any([stop.signal, deps.deadline]) : stop.signal,
    });
    // A reported $0 from a priced model is no answer (under BYOK OpenRouter reports only its own fee): its worst case.
    state.spent_usd = spent + (typeof reply.costUsd === 'number' && reply.costUsd > 0 ? reply.costUsd : worst);
  } catch (error) {
    // A failed call may have been billed: counted at its worst case.
    state.spent_usd = spent + worst;
    // Stopped: the turn is cancelled, so nothing after this step runs (settleStep queues no next step on it).
    if (stop.signal.aborted) return { state, result: { outcome: 'failed', visible: null, output: trail({ outcome: 'stopped', stopped: true }) } };
    // S2: the step's deadline. The runner discards this result; said here so the trail names it.
    if (deps.deadline?.aborted) return { state, result: { outcome: 'failed', visible: null, output: trail({ outcome: 'timed_out' }) } };
    // FAILED: an error, a timeout or a vendor refusal (ask-chat.ts throws for each). Retried while it may be; then the
    // turn ends on what it has.
    state.failed_calls += 1;
    const message = String((error as Error)?.message ?? error).slice(0, 500);
    if (state.failed_calls < MAX_FAILED_CALLS && stepNo < ASK_STEP_LIMIT) {
      return next(state, 'retried', { label: ROUTE_STEP }, trail({ outcome: 'retried', error: message }));
    }
    return stepUpOr(state, stepNo, trail({ outcome: 'failed', error: message }), () => finish(state, 'failed', trail({ outcome: 'failed', error: message }), 'failed'));
  } finally { if (watch) clearInterval(watch); await held?.release?.(); } // CVL-654: released after the call's vendor_calls row
  // A reply cut off by its length has no whole answer in it (review #7).
  const cut = reply.finishReason === 'length';

  // TOOLS, on a step that offered them only. A reply that asks for tools on an answer-only step has no answer in it:
  // the Opus/Sonnet no-answer case (round 3), handled below as no text.
  if (reading && !cut && reply.toolCalls.length > 0) {
    const asked = reply.toolCalls.find((c) => c.function.name === ASK_OWNER);
    let unusable: string | null = null;
    if (asked) {
      const question = resolveAsk(parseArgs(asked.function.arguments));
      // The question is owner text like any answer: through the gate, so it carries no figure no tool returned.
      const g = question ? gate([question.question, ...question.options.map((o) => `- ${o}`)].join('\n'), state.citations) : null;
      if (question && g && !g.refused) {
        return { state, result: { outcome: 'ok', visible: { label: WRITE_STEP }, output: trail({ outcome: 'ok', asked: question }, reply), answer: withNotChanged(state, g.text.trim()) } };
      }
      unusable = question ? `it held a figure no tool returned (${g?.refused?.reason ?? 'refused'})` : 'it was empty or too long';
    }
    const siteCalls = state.mode === 'ask' ? [] : reply.toolCalls.filter((c) => c.function.name !== ASK_OWNER);
    const calls = siteCalls.slice(0, MAX_CALLS_PER_STEP);
    // Past the per-step limit a call is refused in words, never silently dropped, so the model can ask again next step.
    const over = siteCalls.slice(MAX_CALLS_PER_STEP);
    const note = unusable ? `Your question to the owner was not used: ${unusable}. Ask one short concrete question with no figure in it, or answer.` : null;
    if (calls.length === 0) return retryOrFinish(state, stepNo, 'question', note ?? retryNote({ kind: 'no_text' }), trail, reply);
    // CVL-770: the step's line shows while it reads, in the words it ends with (the pane keeps the first it sees).
    // CVL-770 (pitch Q7 live): the tools the step before read, so a step that reads them again says "Reading more of".
    const before = [...state.messages].reverse()
      .find((m): m is Extract<ChatMessage, { role: 'assistant' }> => m.role === 'assistant' && (m.tool_calls?.length ?? 0) > 0)
      ?.tool_calls?.map((c) => c.function.name) ?? [];
    await deps.noteStep?.(statusLineFor(calls.map((c) => c.function.name), before).replace(/…$/, ''));
    const toolMessages: ChatMessage[] = [];
    const ctx = deps.authority ? { workspaceId: step.workspace_id, memberId: deps.authority.memberId, turnId: step.turn_id, stepNo } : null;
    // Only what this step offered may run: a write taken off the menu stays off it (R3-19), whatever the model asks.
    const offered = new Set((offer.tools ?? []).map((t) => t.function.name));
    // CVL-770 cut #3: plain reads start together; each call still begins and settles in call order (runCalls).
    const ran: CallTrail[] = await runCalls(state, calls, menu.catalogue, ctx, { door: deps.door, authority: deps.authority, offered, zone: state.zone }, toolMessages, deps.deadline);
    if (deps.deadline?.aborted) return { state, result: { outcome: 'failed', visible: null, output: trail({ outcome: 'timed_out', tool_calls: ran }, reply) } };
    for (const tc of over) toolMessages.push({ role: 'tool', tool_call_id: tc.id, content: `${tc.function.name} was not run: one round runs at most ${MAX_CALLS_PER_STEP} tools. Ask for it again next round if you still need it.` });
    state.messages.push({ role: 'assistant', content: reply.text || null, tool_calls: [...calls, ...over] }, ...toolMessages);
    if (note) {
      state.messages.push({ role: 'user', content: note });
      // Counted against the same cap as every other retry, never past it (review #4: it reached 5).
      state.retries = Math.min(state.retries + 1, MAX_RETRIES);
    }
    if (ran.some((r) => r.ok && r.write)) state.writes_closed = true;
    state.mode = 'read';
    const label = statusLineFor(ran.map((r) => r.tool), before).replace(/…$/, '');
    return next(state, 'ok', { label }, trail({ outcome: 'ok', tool_calls: ran, ...(over.length ? { over_limit: over.map((c) => c.function.name) } : {}) }, reply));
  }

  // AN ANSWER (or a reply with none in it).
  const text = !cut && (reading || reply.toolCalls.length === 0) ? reply.text : '';
  const check = checkAnswer(text, { question: state.question, citations: state.citations, attemptedWrite: state.write_attempts > 0, wrote: state.wrote, lastProblem: state.last_problem });
  // The rewrite line says the last draft used a figure not in the readings, so it is shown only when that is so.
  const label = { label: state.last_problem === 'numbers' ? REWRITE_STEP : WRITE_STEP };
  if (check.answer !== null) {
    return { state, result: { outcome: 'ok', visible: label, output: trail({ outcome: 'ok', check: { used: check.used } }, reply), answer: withNotChanged(state, check.answer) } };
  }
  const problem = check.problem as AnswerProblem;
  if (check.partial.length > state.partial.length) state.partial = check.partial;
  // THE RETRY THAT FIRES (round 3): on every kind of failed answer, after the check, never before it; it tells the
  // model what was wrong (the withheld draft stays in the conversation, followed by the reason); an empty reply is
  // retried with no tools offered, so it cannot answer with a tool call again.
  if (text.trim() !== '') state.messages.push({ role: 'assistant', content: text });
  return retryOrFinish(state, stepNo, problem.kind, retryNote(problem), trail, reply, problem);
}

function retryOrFinish(
  state: LoopState,
  stepNo: number,
  kind: LoopState['last_problem'],
  note: string,
  trail: (extra: Record<string, unknown>, reply?: ChatReply) => Record<string, unknown>,
  reply: ChatReply,
  problem?: AnswerProblem,
): LoopStepOutcome {
  const label = { label: state.last_problem === 'numbers' ? REWRITE_STEP : WRITE_STEP };
  if (state.retries < MAX_RETRIES && stepNo < ASK_STEP_LIMIT) {
    state.retries += 1;
    state.last_problem = kind;
    state.messages.push({ role: 'user', content: note });
    if (kind === 'do_without_tool' || kind === 'question') {
      // Tools come back while the turn may read; on the last retry, or past the reading steps, a "do" must ask the
      // owner (tool_choice forces ask_owner, R3-13) and any other question must answer.
      const last = state.retries >= MAX_RETRIES || stepNo >= LAST_READ_STEP;
      state.mode = !last ? 'read' : isDoRequest(state.question) ? 'ask' : 'answer';
    } else {
      state.mode = 'answer';
    }
    // CVL-770 (pitch, 13 of 46 turns): a "Writing the answer" sent back for anything but its figures folds into the next
    // attempt, so one answer written says so once. A draft sent back for its figures keeps its line, and so does a
    // "Checking every figure" step: the trail still shows the figures being checked.
    const shown = kind !== 'numbers' && label.label === WRITE_STEP ? null : label;
    return next(state, 'retried', shown, trail({ outcome: 'retried', problem: problem ?? { kind } }, reply));
  }
  const out = trail({ outcome: 'empty', problem: problem ?? { kind } }, reply);
  return stepUpOr(state, stepNo, out, () => finish(state, 'empty', out, problem?.kind === 'numbers' ? 'refused' : 'failed'));
}

/**
 * S6: an empty or failed answer is tried once more one lane up (LANE_UP), on a fresh retry count, and the step trail
 * says so. Only while the router is LIVE (review-2013 M4: otherwise every failed why turn, vendor outages included,
 * would double its model calls on the hard lane). At most once a turn; on the hard lane, or at the step limit, the turn
 * ends (finish).
 */
function stepUpOr(state: LoopState, stepNo: number, output: Record<string, unknown>, end: () => LoopStepOutcome): LoopStepOutcome {
  const up = LANE_UP[state.lane];
  if (!state.router_live || state.stepped_up || up === null || stepNo >= ASK_STEP_LIMIT) return end();
  const from = state.lane;
  state.lane = up;
  state.stepped_up = true;
  state.retries = 0;
  state.failed_calls = 0;
  state.last_problem = null;
  state.mode = stepNo < LAST_READ_STEP ? 'read' : 'answer';
  return { state, result: { outcome: 'stepped_up', visible: { label: ASK_ROUTE.steppedUp }, output: { ...output, outcome: 'stepped_up', stepped_up: { from, to: up } }, next: { kind: 'loop', input: state as unknown as Record<string, unknown> } } };
}

function next(state: LoopState, outcome: 'ok' | 'retried', visible: { label: string } | null, output: unknown): LoopStepOutcome {
  return { state, result: { outcome, visible, output, next: { kind: 'loop', input: state as unknown as Record<string, unknown> } } };
}

/**
 * The turn ends without an answer that passed. A "do" request that attempted no change ends on one fixed concrete
 * question, never on kept prose (R3-13). Otherwise on its part-answer, else on what was counted (R3-9). With none of
 * them, the step fails the turn with `error`.
 */
function finish(state: LoopState, outcome: 'failed' | 'empty', output: unknown, error: 'failed' | 'refused' | 'turn_ceiling'): LoopStepOutcome {
  const doing = isDoRequest(state.question) && state.write_attempts === 0;
  const found = doing ? DO_FALLBACK_QUESTION : state.partial !== '' ? state.partial : countedAnswer(state.citations);
  // S6: the hardest lane could not finish: what it found, then one plain line saying so. With nothing kept the turn
  // still FAILS with its error (review-2013 HIGH 2), the plain line its answer.
  const hard = !doing && state.lane === 'hard';
  const answer = !hard ? found : found === null ? ASK_ROUTE.hardFailedNothing : `${found}\n\n${ASK_ROUTE.hardFailed}`;
  if (hard && found === null) outcome = 'failed';
  const kept = { ...(output as Record<string, unknown>), kept: doing ? 'do_question' : found === null ? 'nothing' : state.partial !== '' ? 'part_answer' : 'counted' };
  if (answer === null) return { state, result: { outcome: 'failed', visible: null, output: kept, error } };
  // A failed call keeps the turn failed (with what it kept); an answer that never passed ends the turn on it.
  return { state, result: { outcome, visible: { label: WRITE_STEP }, output: kept, answer: withNotChanged(state, answer), ...(outcome === 'failed' ? { error } : {}) } };
}

/** An answer with the server's own "Not changed yet" lines under it, for each change tried that did not run. */
function withNotChanged(state: LoopState, answer: string): string {
  const lines = notChangedLines(state.refused_writes, state.wrote);
  return lines ? `${answer}\n\n${lines}` : answer;
}

/** The worker's handlers: `question` (step one, S1's kind) and `loop` (every step after it). */
export function askLoopHandlers(
  depsFor: (step: ClaimedStep, ctx: StepContext | undefined, state: LoopState) => LoopDeps | Promise<LoopDeps>,
): Record<string, StepHandler> {
  // The runner's context (lease, authority, deadline) and the step's state go to depsFor: the worker builds the step's
  // door from them (ask-loop-worker.ts).
  const run = (state: (step: ClaimedStep) => LoopState): StepHandler => async (step, ctx) => {
    const s = state(step);
    const done = await loopStep(s, step, await depsFor(step, ctx, s));
    return done.result;
  };
  return {
    question: run((step) => startState(step.input)),
    loop: run((step) => step.input as unknown as LoopState),
  };
}
