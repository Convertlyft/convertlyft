/**
 * ONE TOOL CALL OF ASK'S LOOP (CVL-646, Ask S3): the turn engine's own per-call guard, then the ToolDoor.
 *
 * NOTHING HERE IS A COPY (review #1). A call this step did not offer is refused first (review r2 #2: taking a write
 * off the menu must keep it off). Then the call meets askCallRefusal (ask-tools.ts) — the same function runAskTools
 * calls in process: a name off the menu is refused; a write meets its route's right, the credential's scopes and the
 * SEC-02/SEC-04 press rule; writes are capped by class; a finding names its evidence. A step with no derived authority
 * (S4's, from ask_turns.member_id) sends nothing to the door. Then the server's held ids go in (ask-held.ts), the door
 * is asked, and the result becomes namespaced citations, shown to the model as the citation sheet's own brief.
 *
 * The conversation becomes UNTRUSTED when a result carries S4's marks or when the engine's own rule says it read a
 * stranger's text (ask-untrusted.ts readUntrusted, as executeTurn applies it); after that, a write that is not a press
 * is refused by the same guard. A change that waits for a press (S4's pressCard) is kept on the state as needsPress.
 */
import type { ToolDoor, ToolDoorCtx, ToolDoorPressCard, ToolDoorResult } from '../../../packages/db/src/ask-tool-door.ts';
import { asUntrustedData } from '../../../packages/db/src/untrusted.ts';
import type { McpTool } from '../../mcp-server/lib/registry.ts';
import type { CitationPayload } from './ask-gate.ts';
import { buildCitations } from './ask-citations.ts';
import { TOOL_WORDS, WRITE_RIGHTS, askCallRefusal, changeYourself, type AskAuthority, type AskToolOutcome } from './ask-tools.ts';
import { refusal as seatRefusal } from '../../../packages/db/src/members.ts';
import { readUntrusted } from './ask-untrusted.ts';
import { FUNNEL_OFFER } from './ask-copy.ts';
import { can } from '../../../packages/db/src/members.ts';
import { funnelDraft } from '../../../packages/db/src/ask-funnel-draft.ts';
import type { ChatMessage, ChatToolCall } from './ask-chat.ts';
import { holdIds, resolveArgs, type HeldState } from './ask-held.ts';
import { seoAuditForAsk } from './ask-seo-view.ts';
import { namespaced } from './ask-loop-checks.ts';
import { safetyOf } from '../../../packages/db/src/ask-tool-safety.ts';

/** What a call (runCalls) reads and writes on the loop's state. */
export interface CallState {
  citations: CitationPayload;
  calls: number;
  /** The write tools that ran and answered. */
  wrote: string[];
  write_attempts: number;
  /**
   * Write tools asked for that did not run (refused, or the door said no): the server's own lines name them. CVL-770 S24
   * (S3b): `card:<tool>` when a press card was stored for it (Apply is on screen), `seat:<tool>` when the asker's seat
   * cannot make it; a bare name otherwise (notChangedLines).
   */
  refused_writes: string[];
  held: HeldState;
  untrusted: boolean;
  /** CVL-770 S24 (S3b, M7): the turn started with Apply on (its first step's input), so its press tools may make cards. */
  press?: boolean;
  needsPress: ToolDoorPressCard | null;
}

/** One tool call as the trail records it: what was asked, what left, what came back. */
export interface CallTrail {
  call: number;
  tool: string;
  args_from_model: unknown;
  args_sent: Record<string, unknown> | null;
  ok: boolean;
  write: boolean;
  payload?: unknown;
  refusal?: string;
  code?: string;
  /** CVL-770: how long the door took to answer, for a call that reached it. */
  ms?: number;
  /** CVL-770 (Apply live, 4 Nov): the door stored a press card for it, so Apply offers it (no 5a hand-off). */
  card?: true;
}

export const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || '{}') as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** A reading as the model sees it, always inside the untrusted-data fence: its brief and new refs, or why it could not
 *  be read (a door's or a tool's words included). */
function shownResult(tool: string, ok: boolean, brief: string, refLines: string[], refusal: string | undefined): string {
  const body = ok
    ? [brief.trim() || EMPTY_RESULT, ...(refLines.length ? ['References:', ...refLines] : [])]
    : [`${tool} could not be read: ${refusal ?? 'no reason given'}`];
  return asUntrustedData(`the result of ${tool}`, body.join('\n'));
}

/**
 * The citation sheet's own brief (buildCitations: units, the recall section, "WHAT CANNOT BE MEASURED HERE"), never a
 * second formatter (review r2 #3), with this call's namespaced ids and the server's refs in place of long ids.
 */
function shownBrief(brief: string, call: number, ids: readonly string[], held: HeldState): string {
  let out = brief;
  for (const id of ids) out = out.split(`{{${id}}}`).join(`{{c${call}.${id}}}`);
  for (const [ref, id] of Object.entries(held.refs).sort((a, b) => b[1].length - a[1].length)) out = out.split(id).join(ref);
  return out;
}

/** What the model is told when a tool answered with no figures (CVL-770: never "reading", which it echoed). */
export const EMPTY_RESULT = '(this tool returned no figures)';

/** Refusal words for a call the step cannot send. Model-facing (inside the fence), never owner text. */
export const NOT_OFFERED = 'was not offered this round, so it was not run';
/** CVL-774 (Orch review of #2147): cvl_paths cuts by views (25) before Ask sorts by exits, so Ask reads its ceiling, the
 *  busiest 200, unless the model names a limit. */
const ASK_ARG_DEFAULTS: Readonly<Record<string, Record<string, unknown>>> = { cvl_paths: { limit: 200 } };
export const NO_AUTHORITY = 'nobody’s authority was derived for this step, so nothing was read or changed';

/** A call settled before anything was sent. */
const early = (settle: () => CallTrail) => ({ sent: Promise.resolve(), settle: async () => settle() });

type CallDeps = { door: ToolDoor; authority?: AskAuthority; offered: ReadonlySet<string>; zone?: string };

/**
 * CVL-770 speed cut #3: a round's calls, in call order. When every call is a plain read (a read with no fetch URL and no
 * search query, whose check reads nothing an earlier call brings in), they start together; each still begins (its
 * number, guard and args) and settles (citations, refs, untrusted marks, tool message) in call order, whatever order the
 * answers arrive in. Anything else runs one call at a time: a write's guard reads the untrusted history and the press,
 * and a fetch or search is checked against the trail the calls before it filled (ask-tool-gate checkCall).
 */
export async function runCalls(
  state: CallState,
  calls: readonly ChatToolCall[],
  catalogue: ReadonlyMap<string, McpTool>,
  ctx: ToolDoorCtx | null,
  /** zone (CVL-758): the site's report zone when it is not UTC; its windows are then said in its own days. */
  deps: CallDeps,
  out: ChatMessage[],
  deadline?: AbortSignal,
): Promise<CallTrail[]> {
  const ran: CallTrail[] = [];
  if (calls.length > 1 && calls.every((tc) => plainRead(tc.function.name, catalogue))) {
    if (deadline?.aborted) return ran;
    const begun = calls.map((tc) => beginCall(state, tc, catalogue, ctx, deps, out));
    try {
      for (const b of begun) ran.push(await b.settle());
    } catch (error) {
      // Review of #2315: every call sent is done before the step's exit revokes its credential, or a mint still in
      // flight would land after the revoke and its call would leave on a live token.
      await Promise.allSettled(begun.map((b) => b.sent));
      throw error;
    }
    return ran;
  }
  for (const tc of calls) {
    // S2: past the step's deadline no further call leaves (the door's call in flight was aborted with it).
    if (deadline?.aborted) break;
    ran.push(await beginCall(state, tc, catalogue, ctx, deps, out).settle());
  }
  return ran;
}

/** A read whose check needs nothing an earlier call of the round brings in: no fetch URL, no search query. */
function plainRead(name: string, catalogue: ReadonlyMap<string, McpTool>): boolean {
  const safety = safetyOf(name);
  return catalogue.get(name)?.class === 'read' && safety?.effect === 'read' && !safety.fetchArgs?.length && !safety.searchArgs?.length;
}

/**
 * One call's start, in call order: its number, the guards and its args, and the door call sent (not awaited, as `sent`).
 * `settle` finishes it, also in call order: the result's marks, refs and citations, and its tool message.
 */
function beginCall(
  state: CallState,
  tc: ChatToolCall,
  catalogue: ReadonlyMap<string, McpTool>,
  ctx: ToolDoorCtx | null,
  deps: CallDeps,
  out: ChatMessage[],
): { sent: Promise<unknown>; settle: () => Promise<CallTrail> } {
  state.calls += 1;
  const call = state.calls;
  const name = tc.function.name;
  const fromModel = parseArgs(tc.function.arguments);
  const tool = catalogue.get(name);
  const write = tool?.class === 'write';
  let attempted = false;
  let why = '';
  const settle = (t: CallTrail, brief = '', refLines: string[] = []): CallTrail => {
    if (attempted && !t.ok) state.refused_writes.push(`${why}${name}`);
    const outcome: AskToolOutcome = t.ok ? { name, ok: true, payload: t.payload } : { name, ok: false, refusal: t.refusal };
    if (readUntrusted([outcome])) state.untrusted = true;
    out.push({ role: 'tool', tool_call_id: tc.id, content: shownResult(name, t.ok, brief, refLines, t.refusal) });
    return t;
  };
  const base: Omit<CallTrail, 'args_sent' | 'ok'> = { call, tool: name, args_from_model: fromModel, write };
  if (!deps.offered.has(name)) return early(() => settle({ ...base, args_sent: null, ok: false, refusal: `${name} ${NOT_OFFERED}`, code: 'not_offered' }));
  // A write-class call is an attempt at the change, whether or not it is allowed to run (R3-13).
  if (write) {
    state.write_attempts += 1;
    attempted = true;
  }
  // CVL-770 5a: a funnel that cannot be saved here, with a draft the store would take, for a seat that may save it, is
  // offered to the owner (the pane's "Create this funnel"); any other refusal keeps its words.
  const offer = name === 'cvl_create_funnel' && can(deps.authority?.membership ?? null, 'experiments') && funnelDraft(fromModel) ? FUNNEL_OFFER : null;
  const guarded = askCallRefusal(tool, { name, args: fromModel }, { authority: deps.authority, untrustedHistory: state.untrusted, pressCards: state.press === true }, state.wrote.length);
  if (guarded !== null && seatRefusal(deps.authority?.membership ?? null, WRITE_RIGHTS[name] ?? 'owner')) why = 'seat:';
  if (guarded !== null || !tool) return early(() => settle({ ...base, args_sent: null, ok: false, refusal: guarded !== null ? (offer ?? guarded) : '' }));
  if (!ctx) return early(() => settle({ ...base, args_sent: null, ok: false, refusal: NO_AUTHORITY, code: 'no_authority' }));
  const resolved = resolveArgs(fromModel, state.held, (tool.inputSchema ?? {}) as unknown as Record<string, unknown>);
  const { refused } = resolved;
  if (refused) return early(() => settle({ ...base, args_sent: null, ok: false, refusal: refused }));
  resolved.args = { ...ASK_ARG_DEFAULTS[name], ...resolved.args };
  const t0 = Date.now();
  const sent: Promise<{ result: ToolDoorResult; ms: number }> = deps.door.call(name, resolved.args, ctx).catch((e: unknown) =>
    ({ ok: false as const, refusal: `the tool could not be reached: ${String((e as Error)?.message ?? e).slice(0, 200)}` }))
    .then((result) => ({ result, ms: Date.now() - t0 }));
  const finish = async (): Promise<CallTrail> => {
    const { result, ms } = await sent;
    Object.assign(base, { ms });
    if ((result.marks?.length ?? 0) > 0) state.untrusted = true;
    if (!result.ok) {
      if (result.pressCard) state.needsPress = result.pressCard;
      if (result.pressCard?.recorded) why = 'card:';
      // CVL-770: the step credential reads only (0534), so a change refused for its missing write scope says so.
      const refusal = write && result.code === 'missing_scope'
        ? offer ?? `Nothing was changed: from here Ask can only read this site, so ${TOOL_WORDS[name] ?? 'the change'} did not happen. ${changeYourself(name)}`
        : result.refusal;
      return settle({ ...base, args_sent: resolved.args, ok: false, refusal, ...(result.code ? { code: result.code } : {}), ...(result.pressCard?.recorded ? { card: true as const } : {}) });
    }
    if (write) state.wrote.push(name);
    // CVL-770 (pitch Q7): only the ids Ask's view of the payload keeps become references (no past crawl's run id).
    const refLines = holdIds(seoAuditForAsk(name, result.payload), state.held);
    // The door's coverage limits delete what this site cannot count (e.g. sales with no purchase step) before anything is
    // citable, and their lines reach the model, the same as executeTurn's buildCitations call.
    const limits = result.limits ? { blocked: new Set(result.limits.blocked), lines: result.limits.lines } : undefined;
    const sheet = buildCitations([{ name, ok: true, payload: result.payload }], limits, deps.zone && deps.zone !== 'UTC' ? { timeZone: deps.zone } : undefined);
    Object.assign(state.citations, namespaced(call, sheet.citations));
    const brief = shownBrief(sheet.brief, call, Object.keys(sheet.citations), state.held);
    return settle({ ...base, args_sent: resolved.args, ok: true, payload: result.payload }, brief, refLines);
  };
  return { sent, settle: finish };
}
