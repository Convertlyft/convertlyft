/**
 * METERING RECONCILIATION — the daily job behind pricing spec §6.4 (0266).
 *
 *   npm run metering-reconcile          # Railway cron, 00:05 UTC (scripts/railway-fleet.mjs)
 *
 * Reads what the vendors say they billed (OpenRouter: the key's cumulative
 * usage; DataForSEO: the account balance), writes one metering_coverage row per
 * vendor for the window since the last reading (packages/db/src/metering-
 * coverage.ts does the arithmetic), records the run for cron-health, and tells
 * the owner on Telegram only when a window trips the spec's thresholds —
 * coverage under 95% or more than $2 unmetered. Typesafe (Jev) has no usage
 * endpoint; its row carries the recorded and estimated figures.
 *
 * READS USAGE, SPENDS NOTHING. Both vendor endpoints are free account reads;
 * this script makes no metered call, which is why scripts/tests/vendor-call-
 * sites.test.ts lists it rather than expecting it to record one.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { opsTelegramSender } from '../packages/db/src/ops-telegram';
import { recordFire } from '../packages/db/src/ops-alerter-checks';
import { computeCoverage, type CoverageRow } from '../packages/db/src/metering-coverage';
import type { Vendor } from '../packages/db/src/vendor-calls';

export const JOB = 'metering-reconcile';

export interface ReconcileDeps {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  now?: Date;
}

const TIMEOUT_MS = 20_000;

/** OpenRouter: the key's cumulative usage in USD (`GET /api/v1/key` → data.usage). Null when it cannot be read. */
export async function readOpenRouterUsage(deps: ReconcileDeps = {}): Promise<number | null> {
  const env = deps.env ?? process.env;
  const key = env.OPENROUTER_API_KEY;
  if (!key) return null;
  try {
    const res = await (deps.fetchImpl ?? fetch)('https://openrouter.ai/api/v1/key', {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const usage = ((await res.json()) as { data?: { usage?: unknown } })?.data?.usage;
    return typeof usage === 'number' && Number.isFinite(usage) ? usage : null;
  } catch {
    return null;
  }
}

/** DataForSEO: the account balance in USD (`GET /v3/appendix/user_data` → money.balance). Null when it cannot be read. */
export async function readDataForSeoBalance(deps: ReconcileDeps = {}): Promise<number | null> {
  const env = deps.env ?? process.env;
  const login = env.CONVERTLYFT_DATAFORSEO_LOGIN ?? env.DATAFORSEO_LOGIN;
  const password = env.CONVERTLYFT_DATAFORSEO_PASSWORD ?? env.DATAFORSEO_PASSWORD;
  if (!login || !password) return null;
  try {
    const res = await (deps.fetchImpl ?? fetch)('https://api.dataforseo.com/v3/appendix/user_data', {
      headers: { authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { tasks?: Array<{ result?: Array<{ money?: { balance?: unknown } }> }> };
    const balance = body?.tasks?.[0]?.result?.[0]?.money?.balance;
    return typeof balance === 'number' && Number.isFinite(balance) ? balance : null;
  } catch {
    return null;
  }
}

const usd = (n: number | null) => (n === null ? 'unknown' : `$${n.toFixed(2)}`);
const stamp = (iso: string) => iso.replace('T', ' ').slice(0, 16);

/** The owner's message, plain: one line per window that tripped. Null when none did. */
export function alertText(rows: CoverageRow[]): string | null {
  const tripped = rows.filter((r) => r.alerted);
  if (tripped.length === 0) return null;
  const lines = tripped.map((r) => {
    const unpriced = r.unpriced_calls > 0
      ? `; ${r.unpriced_calls} unpriced (${r.unpriced_by_feature.map((u) => `${u.feature} ${u.calls}`).join(', ')})`
      : '';
    return `${r.vendor}: ${r.coverage_pct}% of ${usd(r.vendor_reported_usd)} recorded, ${usd(r.unmetered_usd)} unmetered${unpriced}. ` +
      `Window ${stamp(r.window_start)} → ${stamp(r.window_end)} UTC.`;
  });
  return `Metering coverage below the bar (95%, or over $2 unmetered):\n${lines.join('\n')}`;
}

/* [removed when published: a note that named a real site or a private business detail]
 *  An owner/admin alert, so never the customer bot (owner 2026-10-13). */
async function notify(db: PgDriver, now: Date, text: string, deps: ReconcileDeps): Promise<boolean> {
  const delivery = await opsTelegramSender(deps.env ?? process.env, deps.fetchImpl ?? fetch).send(text);
  // Spine PR4 (0342): the send is one ops_alert_fires row, seen by the Alerts tab and the summary.
  // Best-effort like the send: the coverage row is the durable part.
  await recordFire(db, now, 'metering_reconcile', 'event', text, delivery, null, null)
    .catch((error: unknown) => console.error(`metering-reconcile: fire not recorded: ${String(error).slice(0, 200)}`));
  return delivery === 'sent';
}

export interface ReconcileResult {
  rows: CoverageRow[];
  alerted: CoverageRow[];
  notified: boolean;
  /** Vendors skipped this run because their figure could not be read. */
  errors: string[];
}

export async function reconcile(db: PgDriver, deps: ReconcileDeps = {}): Promise<ReconcileResult> {
  const now = deps.now ?? new Date();
  const readings: Array<{ vendor: Vendor; counter: number | null; skip: string | null }> = [
    { vendor: 'openrouter', counter: await readOpenRouterUsage(deps), skip: null },
    { vendor: 'dataforseo', counter: await readDataForSeoBalance(deps), skip: null },
    { vendor: 'typesafe', counter: null, skip: null },
  ];
  // A vendor whose figure could not be read is skipped, not written with a
  // null reading: the next run then bills the whole gap as one window, which
  // is right, where a null reading would have made two windows unknowable.
  for (const r of readings) {
    if (r.vendor !== 'typesafe' && r.counter === null) r.skip = `${r.vendor}: the usage figure could not be read`;
  }
  const rows: CoverageRow[] = [];
  const errors: string[] = readings.filter((r) => r.skip).map((r) => r.skip as string);
  for (const r of readings) {
    if (r.skip) continue;
    try {
      rows.push(await computeCoverage(db, { vendor: r.vendor, now, counterUsd: r.counter }));
    } catch (error) {
      errors.push(`${r.vendor}: ${(error as Error).message}`);
    }
  }
  const alerted = rows.filter((r) => r.alerted);
  const text = alertText(rows);
  const notified = text ? await notify(db, now, text, deps) : false;
  await recordJobRun(db, {
    job: JOB,
    outcome: errors.length > 0 ? 'failed' : 'ok',
    counts: { rows: rows.length, alerted: alerted.length, notified, vendors: rows.map((r) => r.vendor) },
    detail: errors.length > 0 ? errors.join('; ') : null,
    ranAt: deps.now ? deps.now.toISOString() : undefined,
  });
  return { rows, alerted, notified, errors };
}

async function main(): Promise<void> {
  const db = await openDriver();
  try {
    const out = await reconcile(db);
    for (const r of out.rows) {
      console.log(`${JOB}: ${r.vendor} ${stamp(r.window_start)}→${stamp(r.window_end)} reported=${usd(r.vendor_reported_usd)} recorded=${usd(r.recorded_usd)} coverage=${r.coverage_pct ?? 'n/a'}% unmetered=${usd(r.unmetered_usd)} unpriced=${r.unpriced_calls}${r.alerted ? ' ALERT' : ''}`);
    }
    for (const e of out.errors) console.error(`${JOB}: ${e}`);
    if (out.errors.length > 0) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (the note at the foot of
// rank-cron.ts): vite-node puts no script path in process.argv, so an
// "am I the entry point" check on argv[1] is always false and the job never
// runs — which is how this file shipped on 2026-10-11 (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
