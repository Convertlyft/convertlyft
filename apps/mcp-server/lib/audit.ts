/**
 * THE ONE PLACE AN AUTHORIZATION DECISION BECOMES A ROW, and the one place a
 * call is charged.
 *
 * Ported from `.archive/web/lib/auth.ts`'s `recordDecision`, and it exists for
 * the same reason it did there. The archive measured `api_audit` holding 727
 * rows across two days with every one saying `surface: 'http'` — on a column
 * whose entire job is telling surfaces apart. The MCP door had resolved its own
 * principal and written its own row, or rather had not written one, so the
 * surface the manifest advertises and every write credential travels through
 * was the unaudited one.
 *
 * This module is what stops that recurring here: BOTH doors on this server —
 * `transport.ts` and `rest.ts` — call these functions and supply only what each
 * alone knows (its surface, its operation name). The policy is single: the
 * digest rule, the duration, the never-throw guarantee, and the gate on who may
 * write a row at all.
 */
import { digestArgs, recordApiAudit, type ApiSurface } from '../../../packages/db/src/api-audit';
import {
  bucketsFor,
  spendQuota,
  tightestBucket,
  type QuotaBreach,
  type QuotaState,
} from '../../../packages/db/src/quota';
import type { PgDriver } from '../../../packages/db/src/driver';

/** What one call cost, and what is left. A null `breach` means it was allowed. */
export interface QuotaCharge {
  breach: QuotaBreach | null;
  state: QuotaState[];
}

export interface DecisionContext {
  surface: ApiSurface;
  /** `GET /api/reports/kpi`, `tools/call cvl_kpi` — one vocabulary, both doors. */
  operation: string;
  /** The scope the decision was taken against, or null where none was demanded. */
  scope: string | null;
  argsDigest: string | null;
  /** One clock for the whole decision, started BEFORE the credential is looked
   *  at, so `duration_ms` measures the caller's wait and not our query. */
  startedAt: number;
}

/**
 * NEVER THROWS INTO THE REQUEST. A logging outage must not become a product
 * outage, and this is the first database access on some refusal paths — so the
 * whole call including any connection failure is inside the try, not only the
 * statement.
 */
export async function recordDecision(
  db: PgDriver,
  ctx: DecisionContext,
  credential: string,
  workspaceId: string | null,
  status: number,
): Promise<void> {
  try {
    await recordApiAudit(db, {
      credential,
      workspaceId,
      surface: ctx.surface,
      operation: ctx.operation,
      scope: ctx.scope,
      argsDigest: ctx.argsDigest,
      status,
      durationMs: Date.now() - ctx.startedAt,
    });
  } catch (error) {
    console.error(`[cvl-audit] not recorded for ${ctx.surface} ${ctx.operation}:`, error);
  }
}

/**
 * The argument DIGEST for a request, never the values.
 *
 * The arguments of a call are a customer's paths, campaigns and — where a tool
 * takes prose — whole sentences about their business. `api_audit` stores what
 * shape a call had so two calls can be told apart, and nothing more. This uses
 * the db package's own `digestArgs` rather than a second hashing scheme, so
 * neither door can be the one that stores a value.
 *
 * Nested objects are stringified before hashing so two different argument sets
 * cannot collide into one digest just because they share top-level keys.
 */
export function digestOf(args: unknown): string | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  const pairs = Object.entries(args as Record<string, unknown>).map(
    ([k, v]): [string, string] => [k, typeof v === 'string' ? v : (JSON.stringify(v) ?? '')],
  );
  return digestArgs(pairs);
}

/**
 * Charge the call. Returns the breach to refuse with, or null to proceed.
 *
 * ONE SPEND PER CALL, whatever the method and whatever the tool. `initialize`
 * and `tools/list` cost a call because a retry loop hammering either of them is
 * exactly the traffic this counter exists to bound — a client that cannot
 * connect retries the handshake, not the query.
 *
 * THE STATE COMES BACK TOO, not only the breach. `spendQuota` computes every
 * bucket's post-spend count in order to decide whether anything breached, and
 * used to throw those numbers away. Returning them is what lets each door stamp
 * a rate-limit header read from the database row this call just incremented —
 * no second query, and no process-local counter that could disagree with it.
 */
export async function enforceQuota(
  db: PgDriver,
  credential: string,
  workspaceId: string,
  ip: string,
): Promise<QuotaCharge> {
  const result = await spendQuota(db, credential, bucketsFor(credential, workspaceId, ip));
  return { breach: result.ok ? null : result.breach, state: result.state };
}

/**
 * THE CALL BUDGET, AS A READING RATHER THAN A CEILING.
 *
 * The manifest published `120 calls a minute` and nothing else, which is a cap
 * with no gauge: a caller could read the number and still not know how close it
 * was. These headers close that, and every figure in them comes from the
 * `api_quota` row this very call incremented — not from a counter in this
 * process, which would disagree with the database the moment a second instance
 * existed.
 *
 * ONE BUCKET IS DESCRIBED because there is one header triple, and it is the one
 * CLOSEST TO ITS LIMIT — the counter that will refuse the next call. That rule
 * is published in the manifest beside the header names, because a singular
 * header whose subject changes silently is worse than none.
 *
 * `X-RateLimit-Requests-*` is the Linear-shaped triple clients actually read.
 * `RateLimit` and `RateLimit-Policy` follow
 * draft-ietf-httpapi-ratelimit-headers-11, which is a DRAFT and not an RFC —
 * said here and on the page, so nobody pins to a shape that can still move.
 */
export function rateLimited(res: Response, quota: QuotaState[] | null): Response {
  if (quota === null || quota.length === 0) return res;
  const tightest = tightestBucket(quota);
  if (tightest === null) return res;
  const window = (bucket: string) => (bucket === 'minute' ? 60 : 86_400);
  res.headers.set('x-ratelimit-requests-limit', String(tightest.limit));
  res.headers.set(
    'x-ratelimit-requests-remaining',
    String(Math.max(0, tightest.limit - tightest.count)),
  );
  res.headers.set('x-ratelimit-requests-reset', String(tightest.retryAfter));
  res.headers.set(
    'ratelimit-policy',
    quota.map((q) => `"${q.bucket}";q=${q.limit};w=${window(q.bucket)}`).join(', '),
  );
  res.headers.set(
    'ratelimit',
    `"${tightest.bucket}";r=${Math.max(0, tightest.limit - tightest.count)};t=${tightest.retryAfter}`,
  );
  return res;
}

/**
 * The per-request audit closure: AT MOST ONE ROW, enforced by construction.
 *
 * A request is one trip through a door and one decision about it, and the paths
 * are several — refused at the door, refused for quota, refused at the tool for
 * scope, or allowed. The `recorded` flag removes the DOUBLE row as a
 * possibility. First writer wins, which is why a door writes its allow AFTER
 * the tool has had its chance to write a refusal.
 *
 * WHAT THIS FLAG CANNOT DO IS MAKE THE ZERO ROW UNREACHABLE, and an earlier
 * version of this comment claimed it did. A closure only guarantees a row on
 * the paths that CALL it — a `return` above the call writes nothing, and the
 * flag cannot see it. That is not theoretical: the MCP door returned its 429
 * without calling this, so a credential being hammered produced no trail at
 * all, which is the one case the trail is for. The invariant is a property of
 * the call sites, so it is asserted at the call sites (`audit.test.ts`) and not
 * promised here.
 *
 * A null credential still writes nothing, deliberately: a caller with no
 * identity has nothing to attribute a row to, and `refusedCredential` will not
 * invent one from an unverified string.
 */
export function auditOnce(db: PgDriver, ctx: DecisionContext) {
  let recorded = false;
  return async (
    credential: string | null,
    workspaceId: string | null,
    status: number,
    scope: string | null,
  ): Promise<void> => {
    if (recorded || credential === null) return;
    recorded = true;
    await recordDecision(db, { ...ctx, scope }, credential, workspaceId, status);
  };
}

export type AuditDecision = ReturnType<typeof auditOnce>;
