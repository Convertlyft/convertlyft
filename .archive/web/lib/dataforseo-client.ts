import 'server-only';
import { vendorUrl } from './vendor-endpoints';

/**
 * CVL-96 — the DataForSEO transport.
 *
 * The rules below are the operator manual's, not this file's invention:
 * `.claude/skills/cvl-seo-operator/reference/dataforseo.md` is the source,
 * and where this file and that file disagree, that file wins.
 *
 * Three of them decide whether a report tells the truth:
 *
 * 1. COST COMES FROM THE ENVELOPE, NEVER A PRICE TABLE. The vendor moved
 *    prices ~20% on 2026-07-01 and ships stale example costs in its docs. A
 *    price map may be CONSULTED for a pre-flight prediction; the ledger is
 *    only ever written from the returned envelope.
 * 2. A NON-OK STATUS IS AN ERROR, NOT AN EMPTY RESULT. DataForSEO answers
 *    HTTP 200 with a failure inside the envelope, so a naive client reads a
 *    refused task as "this tenant has no rankings" — a claim about their
 *    site made out of our own broken call.
 * 3. NOT-READY IS NOT FAILED, AND EMPTY IS NOT EITHER. A task still in the
 *    queue must be polled again; a task that genuinely found nothing is a
 *    real observation we were charged for. Collapsing those three into one
 *    bucket is how "we could not measure" becomes "you do not rank".
 */

/** Envelope-level success. */
const STATUS_OK = 20000;

/**
 * Per-task states, from the manual's four-state table.
 *   20000 — done (results present, or genuinely empty: we looked)
 *   20100 — created (task_post's ack; results come later via task_get)
 *   40601 — handed to the queue   } not finished, NOT empty
 *   40602 — in the queue          }
 */
const TASK_DONE = 20000;
const TASK_CREATED = 20100;
const TASK_NOT_READY = new Set([40601, 40602]);

/**
 * Envelope codes worth another attempt. Everything else is ours to fix, and
 * retrying it just spends the tenant's money twice.
 *   40202 — 2,000 requests/minute cap
 *   40209 — 30 concurrent requests cap (the binding limit; see below)
 *   500xx — vendor-side faults
 */
const RETRYABLE_CODES = new Set([40202, 40209, 50000, 50001, 50301, 50303, 50401, 50402]);

/**
 * The manual's own split, and it is a split a caller MUST make before saying
 * anything to an owner: 40202/40209/500xx are weather and the same request
 * will work later; 404xx/405xx/40100/40104/40006 are terminal, and only those
 * are a fact about how the tenant is set up. It reads the same at the envelope
 * level and per-task, because the vendor uses one code space for both — which
 * is why this is one function rather than two lists that could drift.
 */
export function isRetryableCode(statusCode: number): boolean {
  return RETRYABLE_CODES.has(statusCode);
}

/**
 * Codes that must HALT the tenant rather than be retried or shrugged off,
 * and whose data is recorded as MISSING — never as unchanged. A tenant
 * whose pull stopped for lack of credit has not had a quiet week.
 */
export const HALT_TENANT_CODES = new Set([40200, 40210]);

/** "Not implemented" on a path we depend on is contract drift, and the
 *  manual is explicit that it pages rather than retries. */
export const CONTRACT_DRIFT_CODE = 50100;

const TIMEOUT_MS = 120_000;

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

export class DataForSeoError extends Error {
  constructor(
    message: string,
    readonly statusCode: number,
    readonly retryable: boolean,
    /** This tenant's pulls must stop, and today's data is MISSING. */
    readonly haltTenant = false,
    /** The endpoint changed under us — page a human, do not retry. */
    readonly contractDrift = false,
    /**
     * True when a readable envelope carried this refusal, false when the
     * request never produced one (fetch rejected, timed out, or answered a
     * non-2xx with no envelope).
     *
     * THE DIFFERENCE DECIDES WHETHER A `task_post` MAY BE RETRIED. An
     * envelope refusal is the vendor declining the whole request: nothing
     * was created and `cost` is 0, so another attempt is free. A transport
     * failure is ambiguous — a gateway 502 or a 120-second timeout can land
     * AFTER the vendor accepted and began billing 100 tasks — and reposting
     * it charges the owner twice, because DataForSEO has no server-side
     * idempotency key (manual §4). Those are recovered by tag instead.
     */
    readonly fromEnvelope = false,
    /**
     * THE REFUSING ENVELOPE'S OWN TWO NUMBERS, kept rather than inferred.
     *
     * "Nothing was created and `cost` is 0" is the sentence above, and it was
     * an assumption dressed as a definition: the throw below happens BEFORE
     * `envelope.cost` is read at all, so both fields were parsed into an
     * object and dropped, and a caller then lifted the never-repost stamp on
     * the strength of the error's CLASS. The manual §1 code table classifies
     * codes for retry/halt/page; it nowhere states that a refusing envelope is
     * free. So the caller reads the figures instead of trusting the shape —
     * the same standard the per-task refusal is already held to.
     *
     * Null on every failure that produced no readable envelope; `costUsd` is
     * null inside one whose `cost` was not a finite number, which is itself
     * "we cannot show this was free".
     */
    readonly envelope: { costUsd: number | null; taskCount: number } | null = null,
  ) {
    super(message);
    this.name = 'DataForSeoError';
  }
}

/**
 * The envelope arrived but carried no readable `cost`. Its own class because
 * a caller must be able to tell it apart from every other failure WITHOUT
 * matching on a message: we may have spent the owner's money and cannot say
 * how much, so the batch stops rather than recording an invented $0 that the
 * shared-account backstop would believe.
 */
export class DataForSeoMeteringError extends DataForSeoError {
  constructor(message: string) {
    super(message, 0, false, false, false, true);
    this.name = 'DataForSeoMeteringError';
  }
}

/**
 * Basic auth, built per call from the environment. The base64 form is
 * accepted because the vendor's dashboard hands it over that way, but
 * login/password win when both are set — a stale base64 blob is the harder
 * of the two to notice. The credential itself never enters an error
 * message, a log line, or a thrown string.
 */
export function authHeader(): string {
  const login = process.env.DATAFORSEO_LOGIN;
  const password = process.env.DATAFORSEO_PASSWORD;
  if (login && password) {
    return `Basic ${Buffer.from(`${login}:${password}`, 'utf8').toString('base64')}`;
  }
  const encoded = process.env.DATAFORSEO_BASE64;
  if (encoded) return `Basic ${encoded}`;
  throw new DataForSeoError(
    'DataForSEO credentials are not configured (DATAFORSEO_LOGIN/PASSWORD)',
    0,
    false,
  );
}

export function hasDataForSeoCredentials(): boolean {
  return Boolean(
    (process.env.DATAFORSEO_LOGIN && process.env.DATAFORSEO_PASSWORD) ||
      process.env.DATAFORSEO_BASE64,
  );
}

export interface FailedTask {
  id: string;
  statusCode: number;
  message: string;
  /**
   * The `tag` the vendor echoed on the refusal, when it echoed one. A
   * per-task refusal inside a `20000` envelope is manual §1's "#1 trap", and
   * the caller's whole question about it is WHICH keyword was refused: the
   * answer decides whether that row may be bought again. Without the tag the
   * id is unattachable, exactly as it is on the created side.
   */
  tag: string | null;
  /**
   * WHAT THE VENDOR CHARGED FOR REFUSING IT. The transport used to add this
   * into `taskCostSumUsd` and then drop it, and two owner-facing claims rested
   * on the field nobody kept: the report's "it charged nothing for them", and
   * the runner lifting `post_attempted_at` — the single guard the never-repost
   * rule stands on — "because the row was not charged for". A refusal at a
   * non-zero cost passes the §3.4 assertion perfectly (its cost is inside the
   * sum being compared), so nothing else in the reply says so.
   *
   * Null when the task carried no numeric `cost` at all: a refusal we cannot
   * show to be free is not a free one, and the caller must fail closed.
   *
   * A derived `retryable` used to sit beside it and no longer does: the split
   * an owner sentence turns on is made from `refused_status_code` after the
   * ROW has stored it (`isRetryableCode`, still exported), which is the only
   * copy that survives the attempt that saw the refusal. A second copy on the
   * wire had no reader left and would only be one more thing to drift.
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
  /**
   * The same queued tasks paired with their echoed `tag`, for the one caller
   * that has rows to attach them to. At `task_post`, `40601`/`40602` mean the
   * vendor CREATED the task and put it straight into the queue — manual §1's
   * "null because it isn't finished, not because it's empty" — so its id is a
   * paid id like any acknowledgement's. Only `20100` used to reach a row, so
   * a queued task's id was written nowhere and the free `task_get` that would
   * have collected it for 30 days was never made.
   */
  pendingTasks: Array<{ id: string; tag: string | null }>;
  /** Refused by the vendor. Nothing about the tenant may be inferred from
   *  these — the caller must render "we could not measure this today". */
  failedTasks: FailedTask[];
  /** What this call actually cost, from the envelope. Metered as-is. */
  costUsd: number;
  /**
   * Σ of the per-task `cost` fields. The manual §3.4 requires the caller to
   * assert this equals the envelope's `cost` after every chunk, and the
   * assertion is only possible if the transport stops throwing the field
   * away. MEASURED 2026-08-15 against the sandbox: `task_post` answers a
   * numeric per-task `cost` on every acknowledgement. The failure it catches
   * is an envelope claiming `cost: 0` while acknowledging 100 billable
   * tasks, which would write a $0 ledger row and leave the tenant unbounded.
   */
  taskCostSumUsd: number;
  /** Whether ANY task reported a numeric cost. False means the equality
   *  above has nothing to compare and cannot be claimed to have passed. */
  taskCostReported: boolean;
  /**
   * The vendor's echo of each request (`tasks[].data`), which manual §5(b)
   * calls for to prove the locale a result was read in. MEASURED: on
   * `task_post` it carries the full request — keyword, location_code,
   * language_code, device, depth, tag; on `task_get` it carries only
   * {api, function, se, se_type}, so a collected result is verified against
   * the RESULT-level locale fields instead.
   */
  taskData: Array<Record<string, unknown>>;
}

/** Exported for `dataforseo-account.ts`, the free pre-flight that shares this
 *  file's auth and its reading of a non-2xx. */
export function classifyHttp(status: number): boolean {
  return status === 429 || status >= 500;
}

/**
 * One POST to a DataForSEO endpoint. `path` is the part after the version
 * segment — the version comes from the ONE config (CVL-87), so a v3 → v4
 * move is a one-line edit there and the canary catches it either way.
 */
export async function dataForSeoPost<T>(
  path: string,
  payload: unknown[],
  opts?: { timeoutMs?: number },
): Promise<DataForSeoResult<T>> {
  const header = authHeader();
  let res: Response;
  try {
    res = await fetch(vendorUrl('dataforseo', path), {
      method: 'POST',
      headers: { authorization: header, 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(opts?.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DataForSeoError(`dataforseo transport failed: ${message}`, 0, true);
  }

  return readEnvelope<T>(res);
}

/**
 * The free half of the collection story: `tasks_ready` (which tasks finished)
 * and `task_get` (the results themselves) are GETs, and per the manual both
 * answer `cost: 0`. Same envelope, same four task states, same refusal to
 * read a failure as an empty result — only the HTTP verb differs.
 */
export async function dataForSeoGet<T>(
  path: string,
  opts?: { timeoutMs?: number },
): Promise<DataForSeoResult<T>> {
  const header = authHeader();
  let res: Response;
  try {
    res = await fetch(vendorUrl('dataforseo', path), {
      method: 'GET',
      headers: { authorization: header },
      signal: AbortSignal.timeout(opts?.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DataForSeoError(`dataforseo transport failed: ${message}`, 0, true);
  }
  return readEnvelope<T>(res);
}

async function readEnvelope<T>(res: Response): Promise<DataForSeoResult<T>> {
  if (!res.ok) {
    const body = (await res.text().catch(() => '')).slice(0, 200).replace(/\s+/g, ' ');
    throw new DataForSeoError(
      `dataforseo responded ${res.status}${body ? `: ${body}` : ''}`,
      res.status,
      classifyHttp(res.status),
    );
  }

  const envelope = (await res.json().catch(() => null)) as DataForSeoEnvelope<T> | null;
  if (!envelope || typeof envelope.status_code !== 'number') {
    throw new DataForSeoError('dataforseo returned an unreadable envelope', 0, false);
  }
  if (envelope.status_code !== STATUS_OK) {
    // HTTP 200 carrying a refusal. Treating this as empty data would put a
    // claim about the tenant's site into a report, sourced from our failure.
    //
    // THE REFUSAL'S OWN `cost` AND `tasks` TRAVEL WITH IT. This throw is
    // reached before the cost check below, so those two fields used to be
    // parsed and discarded — and the caller that decides whether a whole
    // chunk may be bought again inferred them from the error's class instead.
    throw new DataForSeoError(
      `dataforseo refused the request: ${envelope.status_code} ${envelope.status_message}`,
      envelope.status_code,
      isRetryableCode(envelope.status_code),
      HALT_TENANT_CODES.has(envelope.status_code),
      envelope.status_code === CONTRACT_DRIFT_CODE,
      true,
      {
        costUsd:
          typeof envelope.cost === 'number' && Number.isFinite(envelope.cost)
            ? envelope.cost
            : null,
        taskCount: (envelope.tasks ?? []).length,
      },
    );
  }
  if (typeof envelope.cost !== 'number') {
    // Defaulting to 0 would invent a spend figure AND blind the account
    // backstop that exists to stop one tenant burning the shared balance.
    throw new DataForSeoMeteringError('dataforseo envelope carried no cost');
  }

  const out: DataForSeoResult<T> = {
    results: [],
    emptyTasks: [],
    taskIds: [],
    createdTasks: [],
    pending: [],
    pendingTasks: [],
    failedTasks: [],
    costUsd: envelope.cost,
    taskCostSumUsd: 0,
    taskCostReported: false,
    taskData: [],
  };

  for (const task of envelope.tasks ?? []) {
    const cost =
      typeof task.cost === 'number' && Number.isFinite(task.cost) ? task.cost : null;
    if (cost !== null) {
      // EVERY task's cost, refusals included — §3.4's assertion is against the
      // envelope total, and the vendor puts refusals inside it. The per-task
      // figure is also kept on the task below, because the sum cannot answer
      // what any ONE task cost and that is the question the never-repost rule
      // asks.
      out.taskCostSumUsd += cost;
      out.taskCostReported = true;
    }
    const refused =
      task.status_code !== TASK_CREATED &&
      task.status_code !== TASK_DONE &&
      !TASK_NOT_READY.has(task.status_code);
    if (refused) {
      out.failedTasks.push({
        id: task.id,
        statusCode: task.status_code,
        message: task.status_message,
        tag: task.data?.tag ?? null,
        costUsd: cost,
      });
      continue;
    }
    // The echo of a request the vendor ACCEPTED. A refusal's echo is not
    // collected: no id of ours will ever be written from it, and holding the
    // vendor's error format to the shape of a full request would page (the
    // caller reads this to assert §5(b)) for a task that was declined.
    if (task.data) out.taskData.push(task.data);
    if (task.status_code === TASK_CREATED) {
      out.taskIds.push(task.id);
      out.createdTasks.push({ id: task.id, tag: task.data?.tag ?? null });
      continue;
    }
    if (TASK_NOT_READY.has(task.status_code)) {
      // Null because it is not finished, not because it is empty.
      out.pending.push(task.id);
      out.pendingTasks.push({ id: task.id, tag: task.data?.tag ?? null });
      continue;
    }
    const rows = task.result ?? [];
    if (rows.length === 0) {
      // We looked and found nothing, and we were charged for looking.
      out.emptyTasks.push(task.id);
      continue;
    }
    for (const item of rows) out.results.push(item);
  }

  return out;
}

/**
 * True when this response can support a claim about EVERY keyword asked
 * for. A caller that renders rankings while this is false is reporting our
 * own failure as the tenant's position.
 *
 * THE RANK BATCH DOES NOT CALL THIS, and saying so is the point. It once did,
 * as `if (!isCompleteBatch(posted)) unstampRefused(...)` — around a call that
 * already answers 0 on an empty refusal list, so deleting the guard changed
 * nothing. A predicate that gates a no-op reads like a check and is not one.
 * The runner handles each of the three non-created states directly instead:
 * refusals are recorded with their code and their cost, queued tasks have
 * their ids attached, and completeness reaches the owner as
 * `RankBatchOutcome.complete`, computed from the intent rows rather than from
 * one reply. This stays because the rule is the transport's to state and the
 * next endpoint on this client (Labs, backlinks) renders from a single
 * response the way this one does not.
 */
export function isCompleteBatch(result: DataForSeoResult<unknown>): boolean {
  return result.failedTasks.length === 0 && result.pending.length === 0;
}

/** The vendor's batching limits. 100 tasks per POST is the payload cap; 30
 *  is the CONCURRENT-request ceiling, which is the binding one — it is why
 *  tenant cron start times must be staggered rather than all firing at the
 *  top of the hour. */
export const MAX_TASKS_PER_POST = 100;
export const MAX_CONCURRENT_REQUESTS = 30;

/**
 * Pull cadence, taken from the vendor's real update frequency rather than
 * from what we would like to know. Asking more often than the data moves
 * does not buy freshness — it buys a bill, and worse: an unchanged
 * backlinks response three weeks in four would be reported as "no new
 * referring domains", which is a FINDING about the tenant's site that we
 * would have invented out of our own polling schedule.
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
export function chunkTasks<T>(tasks: readonly T[], size = MAX_TASKS_PER_POST): T[][] {
  if (size < 1) throw new Error('chunkTasks: size must be at least 1');
  const out: T[][] = [];
  for (let i = 0; i < tasks.length; i += size) out.push(tasks.slice(i, i + size));
  return out;
}

