/**
 * THE LEDGER A TURN IS JUDGED AGAINST, AND THE ROW IT LEAVES BEHIND.
 *
 * Split from ask-turn.ts at the 500-line ceiling (2026-08-30, The Chat wiring).
 * The comments moved with the code they explain. Nothing here decides how a
 * turn is answered; it says what a turn may cost, what it may not be asked
 * about, and how what happened is written down.
 */
import type { PgDriver } from './connections-store.ts';
import {
  dailyOperatorSpend, holdPlatformSpend, operatorCostCap, releasePlatformSpend, spendBlock, spendBlockReason, type PlatformHold, type SpendBlock,
} from '../../../packages/db/src/operator-budget.ts';
import { ROUTE_MAX_TOKENS, ROUTE_SPINE, routeAsk, type RouteDecision } from './ask-narrate.ts';
import { callWorstUsd } from '../../../packages/db/src/model-prices.ts';
import { resolveRunModel } from '../../../packages/db/src/operator-routing.ts';
import { asUntrustedData } from '../../../packages/db/src/untrusted.ts';
import { historyMessages, type Exchange } from './ask-history.ts';
import { asDbDriver } from './ask-tools.ts';
import { askSpendToday, finishTurn } from './ask-store.ts';
import { COVERAGE_LINE } from './ask-copy.ts';
import { pricingV2On } from '../../../packages/db/src/pricing-v2.ts';
import type { sink, TurnResult } from './ask-stream.ts';

const today = (): string => new Date().toISOString().slice(0, 10);

/**
 * Task 16 — "Draft a fix" spends through the same narration call on the `proposal` class, and its cost
 * rides on the proposal it produced (`error-fix-draft.ts`), the one row a draft leaves. Counted beside
 * Ask's own spend, as the content drafts are (`askSpendToday`), so a lane that spends is one the
 * ceiling sees. A cost the provider did not report is null and adds nothing, never a guessed figure.
 */
async function errorFixSpendToday(db: PgDriver, ws: string, day: string): Promise<number> {
  const rows = await db.query<{ spend: string }>(
    `select coalesce(sum(case when jsonb_typeof(detail->'cost_usd') = 'number'
                              then (detail->>'cost_usd')::numeric end), 0)::text as spend
       from proposals
      where workspace_id = $1 and created_at::date = $2::date and detail->>'source' = 'error_fix'`,
    [ws, day],
  );
  return Number(rows[0]?.spend ?? 0);
}

/** The runners' half on its own: operator_runs for the day, the figure the refusal names as "operator runs". */
async function operatorRunsToday(db: PgDriver, ws: string, day: string): Promise<number> {
  const rows = await db.query<{ spend: string }>(
    `select coalesce(sum(cost_usd), 0)::text as spend from operator_runs where workspace_id = $1 and run_date = $2::date`,
    [ws, day],
  );
  return Number(rows[0]?.spend ?? 0);
}

/**
 * The day's spend, as ONE number, against ONE ceiling.
 *
 * 0276: `dailyOperatorSpend` is now the site's day off the vendor ledger — the greater of its
 * operator_runs and vendor_calls sums — and since 0265 every Ask turn, content draft and fix draft
 * lands in vendor_calls as well as in its own table. So the ledger's figure already holds both
 * halves, and the day is the LARGER of that figure and the old two-half sum (operator runs + the
 * Ask side): never their total, which would count the same spend twice; never the ledger alone,
 * which would miss a lane that still writes only its own table.
 */
export async function ledger(db: PgDriver, ws: string) {
  const day = today();
  const [asked, operator, siteDay, cap, fixes, block] = await Promise.all([
    askSpendToday(db, ws, day),
    operatorRunsToday(db, ws, day),
    dailyOperatorSpend(asDbDriver(db), ws, day),
    operatorCostCap(asDbDriver(db), ws),
    errorFixSpendToday(db, ws, day),
    // 0245/0259: a suspension and the platform ceiling, above this site's (credits never block, CVL-448).
    spendBlock(asDbDriver(db), ws),
  ]);
  const ask = asked + fixes;
  return { ask, operator, cap: cap.capUsd, isPlatformDefault: cap.isPlatformDefault, spent: Math.max(siteDay, ask + operator), block };
}

/**
 * Surfaces this workspace's engine could not look at.
 *
 * The register, not the client. A browser names a surface; this decides whether
 * it was ever measured — so a question about something nobody looked at is
 * refused before a single call is made, and a lying client can only earn itself
 * a refusal.
 */
export async function absentSurfaces(db: PgDriver, ws: string): Promise<string[]> {
  const rows = await db.query<{ absent_surfaces: string[] }>(
    `select absent_surfaces from insight_runs
      where workspace_id = $1 order by computed_at desc limit 1`,
    [ws],
  );
  return Array.isArray(rows[0]?.absent_surfaces) ? rows[0].absent_surfaces : [];
}

export type ExecOutcome = { kind: 'answered'; payload: Record<string, unknown> } | { kind: 'no_such_thread' };

/** The row a turn writes into, and the wire it answers on. */
export interface TurnRow {
  store: PgDriver;
  ws: string;
  conversationId: string;
  turnId: string;
  out: ReturnType<typeof sink>;
}

/** Record what actually happened, then send the `done` frame that says it. */
/** CVL-462 row 26 (CON-246): a turn that threw after it started, failed — only if it is still streaming, so a turn
 *  already finished is never overwritten. True when it was this call that failed it. */
export async function failStreamingTurn(db: PgDriver, turnId: string, refusal: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `update ask_turns set status = 'failed', refusal = $2 where id = $1 and status = 'streaming' returning id`,
    [turnId, refusal],
  );
  return rows.length > 0;
}

export async function answerWith(
  row: TurnRow,
  result: TurnResult,
  meta: Record<string, unknown>,
): Promise<ExecOutcome> {
  await finishTurn(row.store, row.turnId, {
    status: result.status,
    answer: result.answer,
    citations: result.citations,
    toolsUsed: (meta.tools_used as string[]) ?? [],
    // FROM THE SAME `meta` THE FRAMES ARE BUILT FROM, so the row and the stream
    // cannot disagree about which expertise answered. Before 0150 this reached
    // the browser and stopped there.
    skills: (meta.skills as string[]) ?? [],
    // The question this turn ends on, stored beside the answer it interrupted
    // (0151). `answer` is null here by definition — it arrives on a later turn.
    asked: meta.ask
      ? { ...(meta.ask as { question: string; options: string[] }), answer: null, answered_at: null }
      : null,
    // THE CARDS, from the same lists the frames were sent from (0153).
    applied: (meta.applied as Array<Record<string, unknown>>) ?? [],
    proposals: (meta.proposals as Array<Record<string, unknown>>) ?? [],
    costUsd: (meta.cost_usd as number | null) ?? null,
    firstTokenMs: (meta.first_token_ms as number | null) ?? null,
    refusal: result.refusal,
    mode: meta.mode === 'model' ? 'model' : 'router',
    // STORED FROM THE SAME PLACE THE FRAMES ARE SENT FROM, so the row and the
    // stream cannot say different things about what this answer left out. A
    // path that refused before any coverage was read carries none, which is
    // what that turn showed live too.
    cannotMeasure: (meta.cannot_measure as string[]) ?? [],
    parts: result.parts,
    steps: result.steps,
    related: result.related,
  });
  // SEC-02 (0339): what the NEXT turn in this thread reads before it runs a
  // write. Stored only by a turn that knows it — a lane that never read leaves
  // NULL — and kept off the wire, which has never carried it.
  // CVL-446 #7b (limits-display-plan.md line 111): under Pricing v2 no dollar reaches the owner's Ask stream; the
  // turn's cost stays on ask_turns and vendor_calls.
  const { untrusted, ...kept } = meta;
  const shown = pricingV2On() ? { ...kept, cost_usd: null } : kept;
  if (typeof untrusted === 'boolean') await recordUntrusted(row.store, row.turnId, untrusted);
  const after = await ledger(row.store, row.ws);
  const payload = {
    conversation_id: row.conversationId,
    turn_id: row.turnId,
    status: result.status,
    answer: result.answer,
    parts: result.parts,
    steps: result.steps,
    related: result.related,
    // A fresh turn is never shared; the share route sets this later and the
    // thread read carries it.
    share_token: null,
    citations: result.citations,
    refusal: result.refusal,
    // NULL WHEN NOTHING WAS ASKED, never undefined: a buffered client reads
    // this frame and no other (askApi.js:169), and "no question" has to be a
    // value it can store rather than a key it has to know to expect.
    ask: null,
    coverage: COVERAGE_LINE,
    spend: pricingV2On() ? null : { ask: after.ask, operator: after.operator, cap: after.cap, is_platform_default: after.isPlatformDefault },
    ...shown,
  };
  row.out.send('done', payload);
  return { kind: 'answered', payload };
}

/**
 * The SEC-02 bit on one turn row (0339). `ask-untrusted.ts` says what reads it.
 *
 * A DEPLOY MAY LAND BEFORE THE MIGRATION (production DDL is applied by hand,
 * scripts/apply-migrations.mjs). Then the column does not exist yet, and a turn
 * must not fail over a bit nobody can store: undefined_column (42703) leaves the
 * row unmarked, and the next turn reads NULL and falls back to the readings the
 * row lists — the safe way round. Any other error is still an error.
 */
export async function recordUntrusted(db: PgDriver, turnId: string, untrusted: boolean): Promise<void> {
  try {
    await db.query('update ask_turns set untrusted = $2 where id = $1', [turnId, untrusted]);
  } catch (cause) {
    if ((cause as { code?: unknown } | null)?.code !== '42703') throw cause;
  }
}

/**
 * CVL-712 (slice 1's pattern, #1928, 0539): a paid call HELD on the platform day. `usdMax` is reserved first
 * (cvl_hold_platform_spend, under one advisory lock), so two callers at the cap cannot both spend; `run` goes only on a
 * hold, and the hold is let go in a finally once `run` has recorded its cost (its vendor_calls row). A suspended account,
 * a worst case that would cross the cap, an unpriced or zero usdMax, or a hold call that errors: refused before `run`.
 * This is the one platform refusal for its caller (it replaces checking spendBlock as well); the site's own ceiling
 * (ledger) is still checked first. ponytail: a stream cut or refused mid-way writes its vendor_calls row up to ~8 s after
 * narrateAsk returns (the kept settle, #2369), so for that call a concurrent one may pass the cap by at most one worst
 * case for those seconds: bounded, rare, cents (Ask Lead's design view, option a). Releasing after the row is the upgrade.
 */
export async function withPlatformHold<T>(
  db: PgDriver,
  ws: string,
  usdMax: number,
  run: () => Promise<T>,
): Promise<{ blocked: SpendBlock } | { value: T }> {
  let held: PlatformHold;
  try {
    held = Number.isFinite(usdMax) && usdMax > 0 ? await holdPlatformSpend(asDbDriver(db), ws, usdMax) : { block: 'platform' };
  } catch {
    held = { block: 'platform' };
  }
  if (held.block !== undefined) return { blocked: held.block };
  try {
    return { value: await run() };
  } finally {
    await releasePlatformSpend(asDbDriver(db), held.hold);
  }
}

/**
 * CVL-712: the most one narrateAsk call can cost, for withPlatformHold. One attempt (narrateAsk never retries): its
 * class's model at the max_tokens it sends (at least the class floor; OpenRouter counts reasoning inside it), and every
 * message it sends in (the spine, the history, the brief in its envelope, the question), a token never smaller than a
 * byte. Priced from the one table (model-prices.ts callWorstUsd): NaN for a model it cannot price, which refuses.
 */
export function narrateAskWorstUsd(opts: {
  spine: string;
  brief: string;
  question: string;
  history: readonly Exchange[];
  runClass?: 'ask' | 'ask_route' | 'proposal';
  maxTokens?: number;
}): number {
  try {
    const config = resolveRunModel(opts.runClass ?? 'ask');
    const sent = [opts.spine, ...historyMessages(opts.history).map((m) => m.content), asUntrustedData('the readings behind this question', opts.brief), opts.question];
    return callWorstUsd(config.model, sent.reduce((n, m) => n + Buffer.byteLength(m, 'utf8'), 0), Math.max(opts.maxTokens ?? 0, config.minOutputTokens));
  } catch {
    return Number.NaN;
  }
}

/** CVL-654: a held call the platform day refused. Its message is the platform sentence the turn refuses with. */
export class PlatformBlocked extends Error {
  constructor(readonly block: SpendBlock) {
    super(spendBlockReason(block));
  }
}

/** CVL-654: the platform sentence when `cause` is a held call the day refused, else null (any other failure). */
export const blockedReason = (cause: unknown): string | null => (cause instanceof PlatformBlocked ? cause.message : null);

/**
 * CVL-654: the most one routeAsk call can cost: the ask_route model at the max_tokens it sends, and every message it
 * sends in (the route spine, the situation, the history, the question), a token never smaller than a byte. NaN for a
 * model the table cannot price, which refuses.
 */
export function routeAskWorstUsd(opts: { question: string; history: readonly Exchange[]; situation?: string | null }): number {
  try {
    const config = resolveRunModel('ask_route');
    const sent = [ROUTE_SPINE, opts.situation ?? '', ...historyMessages(opts.history).map((m) => m.content), opts.question];
    return callWorstUsd(config.model, sent.reduce((n, m) => n + Buffer.byteLength(m, 'utf8'), 0), Math.min(config.minOutputTokens, ROUTE_MAX_TOKENS));
  } catch {
    return Number.NaN;
  }
}

/** CVL-654: routeAsk HELD on the platform day (withPlatformHold); a refused hold throws PlatformBlocked before the vendor is asked. */
export async function heldRouteAsk(db: PgDriver, ws: string, opts: Parameters<typeof routeAsk>[0]): Promise<RouteDecision> {
  const held = await withPlatformHold(db, ws, routeAskWorstUsd(opts), () => routeAsk(opts));
  if ('blocked' in held) throw new PlatformBlocked(held.blocked);
  return held.value;
}
