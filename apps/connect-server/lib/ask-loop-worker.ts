/**
 * THE WORKER'S LOOP, WIRED (CVL-646, Ask S3): what scripts/ask-worker.ts hands packages/db's startAskWorker.
 *
 * Each step gets its own model call bound to its turn — every call a vendor_calls row on the step's site with
 * action_id = turn_id, written through the worker's own pool as cvl_ask_worker (0533) — and its own tool door.
 *
 * THE STEP USES ITS CONTEXT (CVL-648 S4, CVL-645 S2). The runner hands each step { lease, authority, signal }:
 *   - authority: ONLY the runner's (checkOwnership → deriveAuthority over ask_turns.member_id), never the step's input
 *     or the model. None: no call leaves for the door and the shared guard refuses every write.
 *   - door: one MCP door per step (packages/db/src/ask-mcp-door.ts), on the step's own credential from its lease, with
 *     the conversation's earlier tool rows as its trail. No ASK_MCP_URL (or no authority): NO_DOOR, which refuses.
 *   - signal: the step's deadline. It aborts the model call and the door's call in flight; nothing after it leaves.
 *
 * FAILS CLOSED WITHOUT A MODEL KEY: no OPENROUTER_API_KEY, no handlers, and the worker does not start (R3-27).
 *
 * THE ROUTER (CVL-650, S6): Jev picks step one's lane (ask-router.ts), metered like every model call (the turn's
 * vendor_calls hook, awaited, a failed write alerted as the OpenRouter path does). OFF unless switched on, each switch
 * exactly '1' (review-2013 M3: a router that only watched would pay for a pick on every turn): ASK_ROUTER_SHADOW=1
 * asks Jev and records the pick while the turn takes the why lane; ASK_ROUTER_LIVE=1 lets the pick set the lane. No
 * TYPESAFE_API_KEY = no pick, the why lane (G14), and nothing fails.
 */
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import type { StepContext, StepHandler } from '../../../packages/db/src/ask-worker.ts';
import type { ToolRow } from '../../../packages/db/src/ask-figures.ts';
import { createMcpDoor, mcpDoorConfig, type McpDoorDeps } from '../../../packages/db/src/ask-mcp-door.ts';
import { NO_DOOR, type ToolDoor, type ToolDoorResult } from '../../../packages/db/src/ask-tool-door.ts';
import { shapeReads } from './ask-shape-reads.ts';
import { statusLineFor } from './ask-copy.ts';
import { withFunnelDraft } from '../../../packages/db/src/ask-funnel-draft.ts';
import { askTurnLedgerHook, openRouterChat } from './ask-chat.ts';
import { platformHolder } from './ask-platform-hold.ts';
import { askLoopHandlers, type LoopState } from './ask-loop.ts';
import { noteStep } from '../../../packages/db/src/ask-runner.ts';
import { routeTurn, type RouteInput } from './ask-router.ts';
import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls.ts';
import { captureAndSend } from '../../../packages/db/src/server-errors.ts';
import { parseArgs, runCalls } from './ask-loop-call.ts';
import { loopTools } from './ask-loop.ts';
import { shouldPrefetch } from './ask-prefetch.ts';
import type { ChatMessage, ChatToolCall } from './ask-chat.ts';
import { canonicalTimezone, zoneParts } from '../../../packages/db/src/workspace-timezone.ts';
import { pressStep } from './ask-press-step.ts';
import { recordPressCard } from '../../../packages/db/src/ask-press-record.ts';

/** The conversation's earlier tool rows, as the door's trail: each tool call paired with the answer the model was given. */
export function trailOf(state: LoopState): ToolRow[] {
  const asked = new Map<string, { tool: string; args: Record<string, unknown> }>();
  const rows: ToolRow[] = [];
  for (const m of state.messages) {
    if (m.role === 'assistant') for (const c of m.tool_calls ?? []) asked.set(c.id, { tool: c.function.name, args: parseArgs(c.function.arguments) });
    else if (m.role === 'tool' && asked.has(m.tool_call_id)) rows.push({ ...asked.get(m.tool_call_id)!, result: m.content });
  }
  return rows;
}

/**
 * What one step's MCP door is built from: the runner's lease, authority and deadline, and the step's own conversation.
 * Null (the step runs with NO_DOOR) without the runner's authority or an ASK_MCP_URL.
 */
export function stepDoorDeps(
  env: Record<string, string | undefined>,
  db: McpDoorDeps['db'],
  ctx: StepContext | undefined,
  state: LoopState,
  io: Pick<McpDoorDeps, 'fetchImpl' | 'now'> = {},
): McpDoorDeps | null {
  const mcp = mcpDoorConfig(env);
  if (!ctx?.authority || !mcp.mcpUrl) return null;
  return {
    db, lease: ctx.lease, authority: ctx.authority, mcpUrl: mcp.mcpUrl,
    questions: [state.question], trail: trailOf(state), signal: ctx.signal, ...io,
    // CVL-770 S24 (S3b, M7): only a turn whose first step said Apply is on stores press cards.
    ...(state.press === true
      ? { recordCard: (card, callNo) => recordPressCard(db, ctx.lease, callNo, card, canonicalTimezone(state.zone) ?? 'UTC') }
      : {}),
  };
}

/**
 * CVL-770 item 3: "what needs attention" in the owner's words (an issue, a problem, an error, something broken or urgent,
 * with a when or an ask), never a question about one area (SEO, a funnel, a form, a page, speed, traffic), which reads
 * its own way. ponytail: a word list, not a reader; widen it from what owners ask.
 */
const ATTENTION = /\b(issues?|problems?|errors?|broken|wrong|urgent|attention)\b/i;
const SCOPE = /\b(today|now|this week|address|fix|look at|anything|any|should)\b/i;
const ONE_AREA = /\b(seo|search|google|rank\w*|keywords?|speed|slow|funnels?|checkout|forms?|clicks?|pages?|traffic|visits?|sign-?ups?|sales|revenue)\b/i;
export const needsAttention = (question: string): boolean => ATTENTION.test(question) && SCOPE.test(question) && !ONE_AREA.test(question);

/** The fixed read set: what Ask knows, the watcher's alerts, the to-dos, and errors over the last 7 days through today. */
export function attentionReads(today: string): ReadonlyArray<readonly [string, Record<string, unknown>]> {
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 6 * 86_400_000).toISOString().slice(0, 10);
  return [['cvl_recall', {}], ['cvl_watch', {}], ['cvl_todos_list', {}], ['cvl_issues_list', { from, to: today }]];
}

/** CVL-770 cut #2: how long one shape read may take before it is dropped (Orch condition 2: fail soft). */
export const PREFETCH_MS = 8_000;

/**
 * Fail soft (Orch condition 2): a read past `ms` settles as a refusal, so it is dropped like any failed read. The door's
 * own call may still finish later, into the door's trail only; nothing it brings changes this turn's messages.
 */
const bounded = (door: ToolDoor, ms: number): ToolDoor => ({
  ...door,
  call: (tool, args, ctx) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<ToolDoorResult>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, refusal: `${tool} took longer than ${ms} ms`, code: 'prefetch_timeout' }), ms);
    });
    return Promise.race([door.call(tool, args, ctx), late]).finally(() => clearTimeout(timer));
  },
});

export function askWorkerHandlers(
  env: Record<string, string | undefined>,
  db: PgDriver,
  opts: {
    /** A fixed door in place of each step's MCP door (tests). */
    door?: ToolDoor;
    /** CVL-770 cut #2: a shape read's bound (default PREFETCH_MS). Tests shorten it. */
    prefetchMs?: number;
    fetchImpl?: typeof fetch;
    now?: () => Date;
  } = {},
): Record<string, StepHandler> {
  const key = env.OPENROUTER_API_KEY?.trim();
  if (!key) throw new Error('ask-worker: OPENROUTER_API_KEY is not set; refusing to start the loop');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => new Date());
  const live = env.ASK_ROUTER_LIVE === '1';
  const routed = live || env.ASK_ROUTER_SHADOW === '1';
  // CVL-770 S24 (S3a): the press step (no model call), beside the loop's question and loop steps.
  const press = pressStep(env, db, { fetchImpl, now });
  const handlers = withFunnelDrafts(askLoopHandlers(async (step, ctx, state) => {
    // CVL-758 (owner Q107): the site's own days, carried in the turn's state from its first step (the worker holds no
    // grant on workspaces). The door's tools count them for this step credential; today and the loop's words follow.
    // A zone the runtime resolves, or UTC: it only sets which days are said, never what may be read.
    const zone = canonicalTimezone(state.zone) ?? 'UTC';
    const ledger = askTurnLedgerHook(db, step.workspace_id, step.turn_id);
    // Review-2013 HIGH 1: Jev's hook is synchronous, so each write is collected and awaited before the pick returns. A
    // failed write (a revoked grant, a lost connection) is logged and alerted, never an unhandled rejection.
    const pick = async (input: RouteInput) => {
      const writes: Promise<void>[] = [];
      const meter = (facts: VendorCallFacts) => writes.push(Promise.resolve().then(() => ledger(facts)).then(() => {}, async (error: unknown) => {
        console.error('[ask] the vendor call hook failed:', (error as Error)?.message);
        await captureAndSend('connect', error, { signal: 'ask.vendor_call_unbilled', vendor_status: facts.status ?? null });
      }));
      try {
        return await routeTurn(input, { env, fetchImpl, onCall: meter });
      } finally {
        await Promise.all(writes);
      }
    };
    const owned = ctx?.authority;
    const doorDeps = stepDoorDeps(env, db, ctx, state, { fetchImpl, now });
    const door = opts.door ?? (doorDeps ? createMcpDoor(doorDeps) : NO_DOOR);
    // CVL-770 (owner, 3 Nov: 14-30 s an answer): every turn's first model call only asked for cvl_recall (16 tokens out,
    // ~3 s, then a queue hop). On a question worth reading for, the worker reads it first, through the model's own call
    // path (citations, untrusted marks, the gate), so the first model call goes straight to the site's readings.
    // CVL-770 (owner, 3 Nov: "Any issues to address today?" asked twice 5 s apart got two different answers, the runs
    // having read different things): a question about what needs attention reads one fixed set, the same every time,
    // then answers from it (answer mode: no further reads).
    const attention = needsAttention(state.question);
    // CVL-770 speed cut #2 (Orch GO, 7 Nov): beside recall, the reads the question's shape always starts with
    // (ask-shape-reads.ts), so the first model call usually answers instead of reading first. Not answer mode.
    const shaped = attention ? null : shapeReads(state.question, zoneParts(now(), zone).date);
    if (step.kind === 'question' && owned && (attention || shouldPrefetch(state.question) || (shaped?.reads.length ?? 0) > 0)) {
      const reads = attention ? attentionReads(zoneParts(now(), zone).date) : [['cvl_recall', {}] as const, ...(shaped?.reads ?? [])];
      const calls: ChatToolCall[] = reads.map(([name, args], i) => ({ id: `server_read_${i + 1}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }));
      const out: ChatMessage[] = [];
      const ctxCall = { workspaceId: step.workspace_id, memberId: owned.memberId, turnId: step.turn_id, stepNo: 1 };
      const offered = new Set(reads.map(([name]) => name));
      // CVL-770 cut #3: the fixed set is plain reads, so they start together and settle in call order.
      // Orch, review of #2342: a shape's reads may take up to PREFETCH_MS, so the step says what it reads while it does, in
      // the words the step would use for those tools. Recall alone stays silent, as it always was.
      if (shaped && shaped.reads.length > 0 && ctx) await noteStep(db, ctx.lease, statusLineFor(shaped.reads.map(([name]) => name)).replace(/…$/, ''));
      // Orch conditions 1-2: the same dispatch and door as the model's calls (its scopes, its workspace, the gate). Outside the
      // attention set, a read that fails or runs past its bound is dropped, its call and its message both: the model sees
      // only what came back, and reads the rest itself, as before.
      const ran = await runCalls(state, calls, loopTools().catalogue, ctxCall,
        { door: attention ? door : bounded(door, opts.prefetchMs ?? PREFETCH_MS), authority: { membership: owned.seat }, offered, zone: state.zone }, out);
      const kept = attention ? calls : calls.filter((_, i) => ran[i]?.ok === true);
      const keptIds = new Set(kept.map((c) => c.id));
      if (kept.length > 0) state.messages.push({ role: 'assistant', content: null, tool_calls: kept }, ...out.filter((m) => m.role !== 'tool' || keptIds.has(m.tool_call_id)));
      // Orch condition 4: the shape on the turn's first step (its trail), so the hit rate and the rounds saved can be counted.
      if (shaped) state.prefetch = { shapes: shaped.shapes, reads: calls.length, kept: kept.length };
      if (attention) state.mode = 'answer';
    }
    return {
      chat: openRouterChat({ key, fetchImpl, onVendorCall: ledger }),
      ...(routed ? { route: { pick, live } } : {}),
      door,
      ...(ctx ? { noteStep: (label: string) => noteStep(db, ctx.lease, label) } : {}),
      today: zoneParts(now(), zone).date,
      authority: owned ? { membership: owned.seat, memberId: owned.memberId } : undefined,
      deadline: ctx?.signal,
      // CVL-647 Stop: the worker may read ask_turns (id, run_state) (0529).
      stopped: async () => (await db.query<{ run_state: string | null }>('select run_state from ask_turns where id = $1', [step.turn_id]))[0]?.run_state === 'cancelled',
      // CVL-654: each model call holds its worst case on the platform day (0539's functions, granted to cvl_ask_worker in this PR's migration).
      platformHold: platformHolder(db, step.workspace_id),
      // CVL-874 PR 2: a turn queued while its site's backup switch was on runs on its lanes' backups (laneModel).
      ...(state.backup ? { backup: true } : {}),
    };
  }));
  return { ...handlers, press };
}

/** CVL-770 5a: each step's result with the funnel it drafted and could not save on its owner line (ask-funnel-draft.ts). */
const withFunnelDrafts = (handlers: Record<string, StepHandler>): Record<string, StepHandler> =>
  Object.fromEntries(Object.entries(handlers).map(([kind, run]) => [kind, async (step, ctx) => withFunnelDraft(await run(step, ctx))]));
