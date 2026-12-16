import { AsyncLocalStorage } from 'node:async_hooks';
import { bucketsFor, getDb, spendQuota, type QuotaBreach, type QuotaState } from '@convertlyft/db';
import { rateLimited } from '../../../apps/mcp-server/lib/audit';

/**
 * Agent Surface S12 (P9) — `RateLimit` / `RateLimit-Policy` (and the
 * `X-RateLimit-Requests-*` triple the manifest names) on EVERY charged
 * response, read from the api_quota rows the call just spent.
 *
 * The charge happens here, deep inside each route, while the response is built
 * by the route — there are 40-odd of them, the MCP door among them. So the
 * figures are noted on a per-request slot and the production wrapper
 * (`staging/api/_lib/archive-router.mjs`, which opens the slot around every
 * handler) puts them on whatever the route answered. The slot is found by a
 * GLOBAL symbol because the wrapper and the bundled route are separate module
 * graphs in one process. No slot open (a test calling a handler directly, the
 * archived Next app) → nothing is noted and nothing changes.
 *
 * The header shapes are `apps/mcp-server/lib/audit.ts` `rateLimited`, the one
 * builder, applied to an empty response to read them off.
 */
const SLOT = Symbol.for('convertlyft.rate-limit-headers');
type Slot = AsyncLocalStorage<{ headers?: Record<string, string> }>;
function slot(): Slot {
  const g = globalThis as unknown as Record<symbol, Slot | undefined>;
  return (g[SLOT] ??= new AsyncLocalStorage());
}

function noteRateLimit(state: readonly QuotaState[]): void {
  const store = slot().getStore();
  if (!store || state.length === 0) return;
  store.headers = Object.fromEntries(rateLimited(new Response(null), [...state]).headers);
}

/**
 * CVL-173 — the enforcement half of the durable quota.
 *
 * WHY THIS IS NOT `lib/rate-limit.ts`. That one stays exactly where it is. It
 * guards UNAUTHENTICATED endpoints — ingest, login, signup, reset — and its own
 * header is honest about being a cost rather than a cap: one Map in one
 * process, so N instances mean N times the ceiling and a restart clears every
 * window. Two limiters with two different jobs, not a duplicate. This one only
 * ever sees traffic that already carried a credential.
 */

/**
 * What a breached quota says out loud.
 *
 * The scope is reported as a SHAPE, never as a value: `ws:<uuid>` becomes
 * "this workspace" and `ip:<addr>` becomes "your address". A 429 body is
 * reachable by anyone holding any credential, and echoing another tenant's
 * workspace id — or the caller's own IP back at them — puts an identifier in a
 * response that did not need one to be actionable.
 */
function describe(breach: QuotaBreach): string {
  const window = breach.bucket === 'minute' ? 'per-minute' : 'daily';
  if (breach.scope === '') return `${window} limit for this credential`;
  if (breach.scope === 'demo') return `${window} limit for demo traffic`;
  if (breach.scope.startsWith('ws:')) return `${window} limit for this credential on this workspace`;
  return `${window} limit for your address`;
}

/**
 * Spend one call. Returns a 429 when a ceiling is breached, otherwise null.
 *
 * `Retry-After` carries the BREACHED bucket's reset and no other — the ticket
 * is explicit that a tripped minute bucket must never be answered with the
 * day bucket's reset, because that turns a sixty-second pause into a
 * twenty-four-hour one for a caller who did nothing wrong beyond bursting.
 */
export interface QuotaRefusal {
  status: 429;
  error: string;
  /** CVL-388 S2: what to do about it, in a sentence. */
  reason: string;
  retryAfter: number;
  /** Machine-readable, because the caller is usually an agent: the message
   *  names the bucket in prose and this names it in a field. */
  bucket: 'minute' | 'day';
  limit: number;
}

export async function enforceQuota(
  credential: string,
  workspaceId: string,
  ip: string,
): Promise<QuotaRefusal | null> {
  try {
    return await spend(credential, workspaceId, ip);
  } catch (error) {
    // FAIL OPEN, deliberately, and say so loudly. This counter sits in front of
    // every credentialed read; if the table is unreachable — a connection blip,
    // a statement timeout, or `0051` not yet applied to an environment — then
    // failing closed turns a limiter outage into a product outage and every
    // report 500s. The in-memory limiter still stands in front of the
    // unauthenticated surface, and a ceiling that occasionally does not bind is
    // a smaller harm than a dashboard that does not load.
    console.error('[cvl-quota] counter unavailable, allowing the call:', error);
    return null;
  }
}

async function spend(
  credential: string,
  workspaceId: string,
  ip: string,
): Promise<QuotaRefusal | null> {
  // `rawDriver()` rather than a new method on the facade — its own doc calls
  // that the escape hatch for read modules a route calls direct, and
  // `principal.ts` already reaches `verifyApiToken` the same way.
  const db = await getDb();
  const result = await spendQuota(db.rawDriver(), credential, bucketsFor(credential, workspaceId, ip));
  noteRateLimit(result.state);
  if (result.ok) return null;

  const { breach } = result;
  // THE METRIC. There is no telemetry client in this repo — no Sentry, no
  // metrics module — and the API layer's existing convention is a prefixed
  // console line, which is what the ops box already greps. A `quota_events`
  // table would be a table with no reader, which is the orphan-layer failure
  // this project keeps paying for; if these need to be queryable that is a
  // follow-up built WITH its reader. The credential is the audit identity from
  // `Principal.credential`, never a credential value.
  console.warn(
    `[cvl-quota] 429 credential=${credential} scope=${breach.scope} bucket=${breach.bucket} count=${breach.count} limit=${breach.limit}`,
  );

  return {
    status: 429,
    error: `Rate limit exceeded — ${describe(breach)}.`,
    reason: `Too many calls: the ${describe(breach)} is used up. Wait ${breach.retryAfter} seconds and call again; this call did not run.`,
    retryAfter: breach.retryAfter,
    bucket: breach.bucket,
    limit: breach.limit,
  };
}
