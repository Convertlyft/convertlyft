import { vendorUrl } from './vendor-endpoints';
import {
  DataForSeoError,
  MAX_TASKS_PER_POST as MAX_PER_POST,
  VendorThrottleSaturated,
  authHeader as authHeaderFor,
  dataForSeoGet as getViaThrottle,
  dataForSeoPost as postViaThrottle,
  hasDataForSeoCredentials as hasCredentials,
} from '../seo-client.mjs';

/**
 * CVL-96 — the DataForSEO transport, as the typed half of ONE client (S34).
 *
 * THERE WERE TWO. This file used to carry its own copy of the transport: the
 * same four-state task model, the same retryability table, the same envelope
 * reader, the same two error classes — and no throttle. `seo-client.mjs` has
 * carried the throttle since 2026-08-25, in front of the only door it has, so
 * the lane that spends the most of an owner's money (the rank batch, up to 100
 * tasks a POST) was the one lane making unthrottled calls.
 *
 * Two things were wrong with that, and only one of them is the duplication:
 *
 *  1. THE THROTTLE HAD A HOLE IN IT. "Every paid and free call goes through
 *     this function" was true of the .mjs services and false of this half.
 *  2. `instanceof DataForSeoError` WAS FALSE ACROSS THE SEAM. Two classes of
 *     the same name in two modules are two classes: a refusal thrown here and
 *     caught in `seo-refusals.mjs` fell past `error.haltTenant` into the
 *     generic "would not answer" sentence, so a tenant whose provider account
 *     had refused payment was told the provider was unreachable.
 *
 * So this file is now a facade: the TYPES, which the .mjs half cannot carry
 * and which every caller here reads its results through, over that module's
 * implementation. Nothing about the wire behaviour is decided twice.
 *
 * The honesty rules it enforces are still the operator manual's, not this
 * file's invention (`.claude/skills/cvl-conversion-operator/reference/dataforseo.md`):
 * cost comes from the envelope and never a price table; a non-OK status is an
 * error and never an empty result; not-ready is not failed and empty is not
 * either. They live in `seo-client.mjs` now, once.
 */

export {
  DataForSeoError,
  DataForSeoMeteringError,
  HALT_TENANT_CODES,
  CONTRACT_DRIFT_CODE,
  isCompleteBatch,
  isRetryableCode,
  MAX_TASKS_PER_POST,
  MAX_CONCURRENT_REQUESTS,
  classifyHttp,
} from '../seo-client.mjs';

export interface DataForSeoTask<T> {
  id: string;
  status_code: number;
  status_message: string;
  cost: number;
  result: T[] | null;
  result_count?: number;
  /** The vendor echoes the request back here, `tag` included. That echo is
   *  how a task id is matched to the row it was posted for — the response
   *  order is not a contract, and the tag is (manual §4). */
  data?: { tag?: string } & Record<string, unknown>;
}

export interface DataForSeoEnvelope<T> {
  status_code: number;
  status_message: string;
  /** Total charged for THIS request, in USD, as the vendor computed it. */
  cost: number;
  tasks_count: number;
  tasks_error: number;
  tasks: Array<DataForSeoTask<T>>;
}

export interface FailedTask {
  id: string;
  statusCode: number;
  message: string;
  /**
   * The `tag` the vendor echoed on the refusal, when it echoed one. A
   * per-task refusal inside a `20000` envelope is manual §1's "#1 trap", and
   * the caller's whole question about it is WHICH keyword was refused: the
   * answer decides whether that row may be bought again.
   */
  tag: string | null;
  /**
   * WHAT THE VENDOR CHARGED FOR REFUSING IT. Null when the task carried no
   * numeric `cost` at all: a refusal we cannot show to be free is not a free
   * one, and the caller must fail closed.
   */
  costUsd: number | null;
}

export interface DataForSeoResult<T> {
  /** Results from tasks that COMPLETED. A task that finished and found
   *  nothing contributes nothing here and appears in `emptyTasks` — the
   *  difference between "we looked and found nothing" and "we could not
   *  look" is the difference between a finding and a fabrication. */
  results: T[];
  /** Tasks that completed with no rows. We were charged; we looked. */
  emptyTasks: string[];
  /** task_post acknowledgements — ids to fetch later. */
  taskIds: string[];
  /** The same acknowledgements paired with the `tag` the vendor echoed, so
   *  a caller can write each id back to the row it belongs to instead of
   *  trusting the response to come back in request order. */
  createdTasks: Array<{ id: string; tag: string | null }>;
  /** Still in the queue. Poll again; NEVER record as a failure. */
  pending: string[];
  /** The same queued tasks paired with their echoed `tag`. At `task_post`,
   *  `40601`/`40602` mean the vendor CREATED the task and queued it, so its
   *  id is a paid id like any acknowledgement's. */
  pendingTasks: Array<{ id: string; tag: string | null }>;
  /** Refused by the vendor. Nothing about the tenant may be inferred from
   *  these — the caller must render "we could not measure this today". */
  failedTasks: FailedTask[];
  /** What this call actually cost, from the envelope. Metered as-is. */
  costUsd: number;
  /** Σ of the per-task `cost` fields, for manual §3.4's assertion against the
   *  envelope total. The failure it catches is an envelope claiming `cost: 0`
   *  while acknowledging 100 billable tasks. */
  taskCostSumUsd: number;
  /** Whether ANY task reported a numeric cost. False means the equality above
   *  has nothing to compare and cannot be claimed to have passed. */
  taskCostReported: boolean;
  /** The vendor's echo of each request (`tasks[].data`), which manual §5(b)
   *  calls for to prove the locale a result was read in. */
  taskData: Array<Record<string, unknown>>;
}

/**
 * THE CONTEXT THIS HALF ALWAYS PASSES.
 *
 * `env` — the process environment. The .mjs services resolve theirs once from
 * process.env plus a credentials file and hand it in; the lib callers here
 * have always read process.env directly, and keeping that means no caller
 * changes.
 *
 * `baseUrl` — from the ONE config (CVL-87), so the version pin still governs
 * this lane and a v3 → v4 move stays a one-line edit there. `seo-client.mjs`
 * carries its own default for the .mjs services, which cannot import a `.ts`
 * module at runtime; passing this keeps the canary's pin authoritative here.
 */
function ctx(timeoutMs?: number): Record<string, unknown> {
  return { env: process.env, baseUrl: vendorUrl('dataforseo', ''), timeoutMs };
}

/**
 * Saturation, as the failure class this lane's callers already handle.
 *
 * `VendorThrottleSaturated` is OUR ceiling being hit, not the vendor's — and
 * it is weather: the same request works a few seconds later. Every caller on
 * this side classifies failures by `DataForSeoError.retryable`, so a bare
 * Error escaping would be recorded as a terminal failure against the tenant's
 * row. The sentence is kept verbatim, because it is owner-facing and says
 * exactly what did not happen.
 *
 * `fromEnvelope` IS TRUE AND THE ENVELOPE IS ZERO, and that pair is the whole
 * correctness of this function. The rank batch only retries a failure it can
 * prove created nothing (`retryable && fromEnvelope`), and only lifts
 * `post_attempted_at` — the single guard the never-repost rule stands on —
 * when the refusal is provably free. A saturation refusal is exactly that: the
 * request was never sent, so nothing was created and nothing was charged. Sent
 * without those two fields it read as an ambiguous transport failure, and
 * those keywords stayed unbuyable for the rest of the run date while the
 * owner's sentence said "Nothing was sent and nothing was bought".
 */
export function asRetryable(error: unknown): never {
  if (error instanceof VendorThrottleSaturated) {
    throw new DataForSeoError(error.message, 0, true, false, false, true, {
      costUsd: 0,
      taskCount: 0,
    });
  }
  throw error;
}

/**
 * One POST to a DataForSEO endpoint. `path` is the part after the version
 * segment — the version comes from the ONE config (CVL-87).
 */
export async function dataForSeoPost<T>(
  path: string,
  payload: unknown[],
  opts?: { timeoutMs?: number },
): Promise<DataForSeoResult<T>> {
  return (await postViaThrottle(path, payload, ctx(opts?.timeoutMs)).catch(
    asRetryable,
  )) as DataForSeoResult<T>;
}

/**
 * The free half of the collection story: `tasks_ready` (which tasks finished)
 * and `task_get` (the results themselves) are GETs, and per the manual both
 * answer `cost: 0`. Same envelope, same four task states, same refusal to read
 * a failure as an empty result — only the HTTP verb differs.
 */
export async function dataForSeoGet<T>(
  path: string,
  opts?: { timeoutMs?: number },
): Promise<DataForSeoResult<T>> {
  return (await getViaThrottle(path, ctx(opts?.timeoutMs)).catch(
    asRetryable,
  )) as DataForSeoResult<T>;
}

/** Basic auth, for a caller that builds its own request. Kept exported because
 *  it is the one piece of the transport a caller legitimately needs on its
 *  own; every reader in this lane now goes through the functions above. */
export function authHeader(): string {
  return authHeaderFor(process.env);
}

export function hasDataForSeoCredentials(): boolean {
  return hasCredentials(process.env);
}

/**
 * Pull cadence, taken from the vendor's real update frequency rather than
 * from what we would like to know. Asking more often than the data moves
 * does not buy freshness — it buys a bill, and worse: an unchanged backlinks
 * response three weeks in four would be reported as "no new referring
 * domains", which is a FINDING about the tenant's site that we would have
 * invented out of our own polling schedule.
 */
export const PULL_CADENCE = {
  /** SERPs move daily; so do we. */
  serp: 'daily',
  /** The backlinks index updates monthly. */
  backlinks: 'monthly',
  /** Labs is an in-house database; we pull it monthly. Note that it
   *  REFRESHES weekly — a different fact, and the one that governs how
   *  stale a stored Labs claim may be (see dataforseo-rank). */
  labs: 'monthly',
} as const;

/** Split a tenant's keywords into vendor-sized POSTs. */
export function chunkTasks<T>(tasks: readonly T[], size = MAX_PER_POST): T[][] {
  if (size < 1) throw new Error('chunkTasks: size must be at least 1');
  const out: T[][] = [];
  for (let i = 0; i < tasks.length; i += size) out.push(tasks.slice(i, i + size));
  return out;
}
