// THE ONE WRITE EVERY VENDOR CALL GOES THROUGH (pricing spec §6, migration 0265).
//
// One `vendor_calls` row per call to OpenRouter, DataForSEO or Typesafe (Jev),
// written the moment the vendor answers — whatever the caller then does with
// the answer. The row IS the credit charge (0265's trigger posts
// ceil(usd x 3000) under `feature`), and the daily reconciliation compares the
// vendors' own usage figures with SUM(cost_usd) here. A call that is not
// recorded here is a call nobody paid for.
//
// BEST-EFFORT, ON PURPOSE. The vendor has already answered and already billed
// us; failing the person's request because OUR ledger hiccupped would cost the
// answer and keep the bill. So: one attempt, then a loud UNMETERED line that
// the reconciliation's coverage figure makes visible the next morning. NOT
// retried: a connection that drops after the insert committed looks exactly
// like one that dropped before, and a retry would charge the call twice. A
// programming error (an unknown vendor, no feature) and a configuration fault
// (no INSERT right, no table) still throw — those are bugs to fix, not hiccups.
//
// `.mjs` so the SEO service (plain Node on Vercel, no TypeScript) and the
// TypeScript apps (which import it through vendor-calls.d.mts) share ONE
// write. `pool` is anything with query(sql, params): pg.Pool or PgDriver.

/** The three vendors we pay. Anything else is a bug, not a row. */
export const VENDORS = Object.freeze(['openrouter', 'dataforseo', 'typesafe']);
/** 0330 + 0376 (vendor_calls.action_kind); mirrors ACTION_KINDS in packages/db/src/vendor-calls.ts. */
export const ACTION_KINDS = Object.freeze(['plan', 'crawl', 'rank-check', 'research', 'ai-visibility', 'background', 'brief', 'jev-check', 'do-wording', 'explain-error', 'page-types', 'form-purpose', 'replay-summary', 'ask-guide']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value, max = 200) => (typeof value === 'string' && value !== '' ? value.slice(0, max) : null);
const whole = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);

/** Which vendor a legacy operator_runs run type bought from. The Jev run types
 *  (crawler judgements, the errors room's owner placement) are Typesafe;
 *  every other metered run type is a DataForSEO pull. */
export function vendorOfRunType(runType) {
  return /jev/.test(String(runType)) ? 'typesafe' : 'dataforseo';
}

export async function recordVendorCall(pool, call) {
  if (!VENDORS.includes(call?.vendor)) throw new TypeError(`recordVendorCall: unknown vendor ${String(call?.vendor)}`);
  // 64 is what credit_ledger.action keeps (0245: left(what, 64)).
  const feature = text(call.feature, 64);
  if (!feature) throw new TypeError('recordVendorCall: feature is required');
  // NULL means the vendor did not say and nothing could be estimated. Never 0.
  const usd = typeof call.costUsd === 'number' && Number.isFinite(call.costUsd) && call.costUsd >= 0 ? call.costUsd : null;
  const source = usd === null ? null : call.costSource === 'estimated' ? 'estimated' : 'vendor';
  const params = [
    call.workspaceId ?? null,
    call.vendor,
    text(call.endpoint),
    feature,
    text(call.modelRequested),
    text(call.model),
    text(call.vendorRequestId),
    text(call.status, 32) ?? 'ok',
    whole(call.inputTokens),
    whole(call.outputTokens),
    usd,
    source,
    call.meta && typeof call.meta === 'object' ? JSON.stringify(call.meta) : null,
  ];
  // 0330: the action the call was for. Background work the owner never pressed is ours to pay
  // (owner ruling 2026-10-15, grill Q14) — metered, never charged.
  const kind = ACTION_KINDS.includes(call.actionKind) ? call.actionKind : null;
  const actionId = typeof call.actionId === 'string' && UUID.test(call.actionId) ? call.actionId : null;
  // 0314: who pays. Anything but Convertlyft is the account, which the column's default already
  // says — so an account row's statement is the one it always was, whatever the deploy order.
  const absorbed = call.billedTo === 'convertlyft' || kind === 'background';
  // Columns only when set, so a row without them reads as it always did, whatever the deploy order.
  const extra = [];
  if (absorbed) extra.push(['billed_to', "'convertlyft'"]);
  if (actionId) { params.push(actionId); extra.push(['action_id', `$${params.length}::uuid`]); }
  if (kind) { params.push(kind); extra.push(['action_kind', `$${params.length}`]); }
  const sql = `insert into vendor_calls
      (workspace_id, vendor, endpoint, feature, model_requested, model, vendor_request_id, status,
       input_tokens, output_tokens, cost_usd, cost_source, meta${extra.map(([c]) => `, ${c}`).join('')})
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb${extra.map(([, v]) => `, ${v}`).join('')})`;
  try {
    await pool.query(sql, params);
  } catch (error) {
    // A CONFIGURATION FAULT IS NOT A HICCUP. A role without INSERT on this
    // table, or a database without the table, would turn EVERY call into a
    // silent UNMETERED line — the exact failure this ledger exists to end.
    // Those throw, so the deploy that caused them is the one that notices.
    if (CONFIG_FAULTS.has(error?.code)) throw error;
    // Grep for UNMETERED: this line is the only trace a lost row leaves, so it
    // carries what a person needs to reconstruct the row by hand.
    console.error(
      `[vendor_calls] UNMETERED ${call.vendor} ${feature} ws=${call.workspaceId ?? '-'} usd=${usd ?? 'null'} ` +
        `source=${source ?? '-'} id=${text(call.vendorRequestId) ?? '-'} model=${text(call.model) ?? '-'} status=${text(call.status, 32) ?? 'ok'}: ${error?.message ?? error}`,
    );
  }
}

/** insufficient_privilege, undefined_table, undefined_column, undefined_function. */
const CONFIG_FAULTS = new Set(['42501', '42P01', '42703', '42883']);
