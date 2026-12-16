// The DataForSEO transport for the local SEO service — a plain-JS port of
// .archive/web/lib/dataforseo-client.ts (server-only TS) plus the endpoint
// logic the six SEO actions need from dataforseo-rank.ts, -competitors.ts,
// -backlinks.ts, -link-gap.ts and -account.ts.
//
// The rules below are the operator manual's, not this file's invention:
// .claude/skills/cvl-conversion-operator/reference/dataforseo.md is the source, and
// where this file and that file disagree, that file wins. The three that
// decide whether a report tells the truth:
//
// 1. COST COMES FROM THE ENVELOPE, NEVER A PRICE TABLE. A price map may be
//    CONSULTED for a pre-flight quote; the ledger is only ever written from
//    the returned envelope's `cost`.
// 2. A NON-OK STATUS IS AN ERROR, NOT AN EMPTY RESULT. The vendor answers
//    HTTP 200 with a refusal inside the envelope; reading that as "no data"
//    puts a claim about the tenant's site into a report, sourced from our
//    own broken call.
// 3. NOT-READY IS NOT FAILED, AND EMPTY IS NOT EITHER. A queued task is
//    polled again; a task that genuinely found nothing is a real observation
//    we were charged for.
//
// Credentials: CONVERTLYFT_DATAFORSEO_LOGIN/_PASSWORD win when present;
// otherwise the older unprefixed DATAFORSEO_LOGIN/_PASSWORD pair, then
// DATAFORSEO_BASE64 (the form the vendor dashboard hands over). Values never
// enter a log line, an error message, or a thrown string — the callers pass
// an env MAP, resolved by seo-server from process.env over the credentials
// file (the connect-server resolveEnv pattern). Tests inject their own map
// and never touch the file.

import { linkGapQuality } from './seo-link-gap-quality.mjs'; // wave 4 (A): spam and rank per site
import { siteFields } from './seo-serp-site.mjs'; // CVL-621

export const DFS_BASE = 'https://api.dataforseo.com/v3';
export const DFS_SANDBOX_BASE = 'https://sandbox.dataforseo.com/v3';

/** Envelope-level success. */
const STATUS_OK = 20000;

/**
 * Per-task states, from the manual's four-state table:
 *   20000 — done (results present, or genuinely empty: we looked)
 *   20100 — created (task_post's ack; results come later via task_get)
 *   40601/40602 — handed to / in the queue: not finished, NOT empty
 */
const TASK_DONE = 20000;
const TASK_CREATED = 20100;
const TASK_NOT_READY = new Set([40601, 40602]);

/** Envelope codes worth another attempt: 40202 (2,000 req/min), 40209 (30
 *  concurrent — the binding limit), 500xx (vendor-side faults). Everything
 *  else is ours to fix, and retrying it just spends the tenant's money twice. */
const RETRYABLE_CODES = new Set([40202, 40209, 50000, 50001, 50301, 50303, 50401, 50402]);

/** Codes that must HALT the tenant: payment required / insufficient funds.
 *  That tenant's data is recorded as MISSING — never as unchanged. */
export const HALT_TENANT_CODES = new Set([40200, 40210]);

/** "Not implemented" on a path we depend on is contract drift: page a human,
 *  do not retry. */
export const CONTRACT_DRIFT_CODE = 50100;

const TIMEOUT_MS = 120_000;

export function isRetryableCode(statusCode) {
  return RETRYABLE_CODES.has(statusCode);
}

export class DataForSeoError extends Error {
  constructor(
    message,
    statusCode,
    retryable,
    haltTenant = false,
    contractDrift = false,
    /**
     * True when a readable envelope carried this refusal. THE DIFFERENCE
     * DECIDES WHETHER A `task_post` MAY BE RETRIED: an envelope refusal means
     * nothing was created, so another attempt is free; a transport failure is
     * ambiguous (a 120s timeout can land AFTER the vendor accepted and began
     * billing) and is recovered by tag, never by reposting (manual §4 — there
     * is no server-side idempotency key).
     */
    fromEnvelope = false,
    /** The refusing envelope's own two numbers, kept rather than inferred:
     *  {costUsd, taskCount}, both null-able. Null on failures that produced
     *  no readable envelope. */
    envelope = null,
  ) {
    super(message);
    this.name = 'DataForSeoError';
    this.statusCode = statusCode;
    this.retryable = retryable;
    this.haltTenant = haltTenant;
    this.contractDrift = contractDrift;
    this.fromEnvelope = fromEnvelope;
    this.envelope = envelope;
  }
}

/**
 * The envelope arrived but carried no readable `cost`. Its own class: we may
 * have spent the owner's money and cannot say how much, so the batch stops
 * rather than recording an invented $0.
 */
export class DataForSeoMeteringError extends DataForSeoError {
  constructor(message) {
    super(message, 0, false, false, false, true);
    this.name = 'DataForSeoMeteringError';
  }
}

/** True when the env map can build an auth header at all. */
export function hasDataForSeoCredentials(env) {
  return Boolean(
    (env.CONVERTLYFT_DATAFORSEO_LOGIN && env.CONVERTLYFT_DATAFORSEO_PASSWORD) ||
      (env.DATAFORSEO_LOGIN && env.DATAFORSEO_PASSWORD) ||
      env.DATAFORSEO_BASE64,
  );
}

/** Basic auth, built per call. Login/password win over a stale base64 blob.
 *  The credential never enters an error message. */
export function authHeader(env) {
  const login = env.CONVERTLYFT_DATAFORSEO_LOGIN ?? env.DATAFORSEO_LOGIN;
  const password = env.CONVERTLYFT_DATAFORSEO_PASSWORD ?? env.DATAFORSEO_PASSWORD;
  if (login && password) {
    return `Basic ${Buffer.from(`${login}:${password}`, 'utf8').toString('base64')}`;
  }
  const encoded = env.DATAFORSEO_BASE64;
  if (encoded) return `Basic ${encoded}`;
  throw new DataForSeoError('search-data provider credentials are not configured', 0, false);
}

/** 429 and 5xx HTTP are weather; other non-2xx is ours. */
export function classifyHttp(status) {
  return status === 429 || status >= 500;
}

/**
 * One POST to a DataForSEO endpoint. `path` is the part after the version
 * segment. `ctx` carries {env, baseUrl, timeoutMs} — seo-server resolves it
 * once from process.env + the credentials file; tests inject it.
 */
export async function dataForSeoPost(path, payload, ctx = {}) {
  const res = await request(ctx, {
    method: 'POST',
    path,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return readEnvelope(res);
}

/**
 * The free half of the collection story: task_get / tasks_ready / the status
 * endpoints are GETs answering cost 0. Same envelope, same four task states.
 */
export async function dataForSeoGet(path, ctx = {}) {
  const res = await request(ctx, { method: 'GET', path });
  return readEnvelope(res);
}

// ── THE VENDOR THROTTLE ─────────────────────────────────────────────────────
//
// WHY IT EXISTS AND WHAT IT REPLACED. Until 2026-08-25 the plan for keeping
// tenants off each other's toes was a hash-stagger: `rankBatchWindow` in
// packages/db/src/seo-rank.ts gave every workspace a deterministic minute-slot
// inside hour 02:00. The owner overruled it that day, in these words — everyone
// may pick the same time, throttle in the backend instead. He gave two reasons
// and both are right: we do not know the vendor's session-pool behaviour, and
// more API keys can be obtained for the same vendor, so spreading start times
// is neither necessary nor sufficient. The stagger's own docstring already
// admitted the third reason: a run outlives the hour its start was spread
// across, so sixty slots stop helping the moment two runs are long. It is
// DELETED, not subordinated — two schedulers would be worse than either.
//
// WHAT THE VENDOR PUBLISHES, read 2026-08-25 from
// https://dataforseo.com/help-center/rate-limits-and-request-limits.
// PUBLISHED, NOT MEASURED — nothing below was observed from our own traffic,
// and the first week of 40202/40209 counts is what should correct it.
//
//   "the maximum number of simultaneous requests is limited to 30" — and the
//   page names the APIs it applies to: Content Analysis, DataForSEO Trends,
//   Labs, Backlinks, AI Optimization, OnPage. SERP IS NOT ONE OF THEM. This
//   repo asserted the opposite in several comments and they are corrected with
//   this change. The page also does not say whether the 30 is per-API or shared
//   across the six; it is read as SHARED here, which is the conservative
//   reading, and that is said out loud rather than resolved by silent
//   assumption.
//
//   tasks_ready: 20 requests per minute. user_data: 6 requests per minute.
//   Everything else, SERP included: 2,000 requests per minute.
//
// WHAT THIS BOUNDS AND WHAT IT DOES NOT — both in the same breath.
//   - Concurrency and rate here are BOTH PER PROCESS. Three processes in this
//     repo reach the vendor (see VENDOR_PROCESS_ENTRY_POINTS), so the
//     account-wide figure can be up to three times what any one allows.
//     Bounding it account-wide needs a shared lease we have not built, and a
//     counter in our own database would not be one: it would say "requests we
//     decided to send", which is a different statement from what arrived.
//   - It covers the three vendor calls in THIS file. Three more live in
//     apps/web/lib/dataforseo-client.ts (task_post, task_get) and
//     apps/web/lib/dataforseo-account.ts (user_data) and are NOT throttled.
//     Those files belong to another lane working in this tree.
//     `tests/seo-throttle.test.ts` pins both counts, so the gap cannot be read
//     as coverage.
//   - MORE CREDENTIALS FAN OUT FOR FREE, because every bucket is keyed by the
//     credential. That buys nothing on one account: DataForSEO's limits are
//     per ACCOUNT, so a second login on the same account shares one ceiling.
//     A second ACCOUNT is a purchase and the owner's call.

export const VENDOR_LIMITS_SOURCE =
  'https://dataforseo.com/help-center/rate-limits-and-request-limits';
/** The day the page above was read. Every constant here is as old as this. */
export const VENDOR_LIMITS_READ_ON = '2026-08-25';

/** The six APIs the vendor's 30-simultaneous cap names. SERP is not among
 *  them, which is the correction this change carries. */
export const DB_BACKED_APIS = [
  'ai_optimization',
  'backlinks',
  'content_analysis',
  'dataforseo_labs',
  'dataforseo_trends',
  'on_page',
];

/** The vendor's number, unmodified, for the six APIs above. */
export const DB_BACKED_SIMULTANEOUS_PUBLISHED = 30;

/**
 * Every process in this repo that can reach DataForSEO. The published 30 is
 * divided by this list's length, so adding a fourth process forces the division
 * to be revisited on purpose rather than quietly tripling the load. Pinned by
 * `tests/seo-throttle.test.ts`.
 */
export const VENDOR_PROCESS_ENTRY_POINTS = [
  'apps/web/seo-server.mjs',
  'scripts/rank-cron.ts',
  'scripts/operator-worker.ts',
  'staging/api/seo-flow.mjs', // CVL-538: the 5-minute SEO job; its chain already reached the vendor, and it now reads rank checks back
];

/** 30 published, shared three ways. Per process, never account-wide. */
export const DB_BACKED_PERMITS_PER_PROCESS = Math.floor(
  DB_BACKED_SIMULTANEOUS_PUBLISHED / VENDOR_PROCESS_ENTRY_POINTS.length,
);

/**
 * The SERP lane's ceiling — OUR ceiling, not the vendor's.
 *
 * The vendor publishes NO simultaneous-request limit for SERP, so dressing one
 * as theirs would be an invented constraint printed as a fact. Ten is our own
 * number with our own reason: the SEO service opens its Postgres pool at
 * `max: 1` (seo-server.mjs), and `MAX_TASKS_PER_POLL` in seo-rank-poll.mjs is
 * ten for the same reason — the writes behind more than ten in flight serialise
 * anyway, so a bigger number buys round trips nobody can use.
 */
export const SERP_PERMITS_PER_PROCESS = 10;

/** The vendor's published per-minute ceilings, by the scope they apply to. */
export const VENDOR_RATE_PER_MINUTE = { general: 2000, tasks_ready: 20, user_data: 6 };

/** Which lane a path belongs to. Prefix match on the vendor's own API names. */
export function vendorLane(path) {
  const api = String(path ?? '').split('/')[1] ?? '';
  return DB_BACKED_APIS.includes(api) ? 'dbBacked' : 'serp';
}

/** Which per-minute bucket a path is counted in. */
export function vendorScope(path) {
  const p = String(path ?? '');
  if (p.endsWith('/tasks_ready')) return 'tasks_ready';
  if (p.startsWith(USER_DATA_PATH)) return 'user_data';
  return 'general';
}

/**
 * The vendor would not have taken it, so we did not send it — said as a state.
 *
 * Carried rather than swallowed, because a caller that cannot get a slot has to
 * tell somebody. A press answers `saturated` and buys nothing; the free poller
 * collects nothing this round and the rows stay 'posted' for the next read.
 * Neither drops a tenant silently.
 */
export class VendorThrottleSaturated extends Error {
  constructor(lane, scope, retryAfterSeconds, detail) {
    // THE MESSAGE IS OWNER-FACING, and that is not a style note: the Rank card
    // renders `error.message` verbatim (`seo-actions-rank.mjs`), so whatever is
    // written here is what a non-technical person reads after pressing a button
    // and being told no. It used to read "The DataForSEO serp lane is full in
    // this process ... This ceiling is per process, not account-wide."
    //
    // The honest limit stays word for word — nothing sent, nothing bought, and
    // how long the wait is. What went is the vocabulary. `lane`, `scope` and
    // `retryAfterSeconds` stay on the object below, which is where the logs and
    // the `instanceof` callers read them from; none of them read the sentence.
    super(
      `This was held back because we are asking the search-data provider for too much, too fast (${detail}). ` +
        'Nothing was sent and nothing was bought. Try again in about ' +
        `${retryAfterSeconds} second${retryAfterSeconds === 1 ? '' : 's'}. It is a limit on how ` +
        'fast we ask, not a problem with your bill or your data.',
    );
    this.name = 'VendorThrottleSaturated';
    this.lane = lane;
    this.scope = scope;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

const LANE_PERMITS = { serp: SERP_PERMITS_PER_PROCESS, dbBacked: DB_BACKED_PERMITS_PER_PROCESS };

/** `credential|lane` -> permits, `credential|scope` -> the current minute. */
const vendorLanes = new Map();
const vendorWindows = new Map();

function laneState(key, permits) {
  let state = vendorLanes.get(key);
  if (!state) {
    state = { free: permits, waiters: [] };
    vendorLanes.set(key, state);
  }
  return state;
}

/** Hand the permit to the longest waiter, or back to the pool. */
function releaseSlot(state) {
  const next = state.waiters.shift();
  if (next) next.resolve();
  else state.free += 1;
}

/**
 * ONE slot on the vendor, or an honest refusal.
 *
 * Order matters. The concurrency permit is taken FIRST and the per-minute
 * window is charged second, at the instant the call is admitted. Charging the
 * window first would count calls that then waited and were refused, and a
 * counter that counts what we did not send is worse than no counter. If the
 * window turns out to be full the permit goes straight back.
 *
 * `waitMs` is how long a caller is willing to queue. A press has an owner
 * waiting on an HTTP response, so it queues briefly and then answers; a
 * background job may wait longer. Zero means now or not at all.
 */
export async function acquireVendorSlot({ path, credential, waitMs = 30_000, now = Date.now }) {
  const lane = vendorLane(path);
  const scope = vendorScope(path);
  const cred = credential ?? 'dfs:unnamed';
  const state = laneState(`${cred}|${lane}`, LANE_PERMITS[lane]);

  if (state.free <= 0) {
    if (waitMs <= 0) {
      throw new VendorThrottleSaturated(lane, scope, 1, `${LANE_PERMITS[lane]} requests are already running`);
    }
    await new Promise((resolve, reject) => {
      const waiter = { resolve: null };
      const timer = setTimeout(() => {
        const at = state.waiters.indexOf(waiter);
        if (at >= 0) state.waiters.splice(at, 1);
        reject(
          new VendorThrottleSaturated(
            lane,
            scope,
            Math.max(1, Math.ceil(waitMs / 1000)),
            `we waited, and ${LANE_PERMITS[lane]} requests were still running`,
          ),
        );
      }, waitMs);
      waiter.resolve = () => {
        clearTimeout(timer);
        resolve();
      };
      state.waiters.push(waiter);
    });
  } else {
    state.free -= 1;
  }

  const at = now();
  const wkey = `${cred}|${scope}`;
  const limit = VENDOR_RATE_PER_MINUTE[scope];
  const start = Math.floor(at / 60_000) * 60_000;
  let window = vendorWindows.get(wkey);
  if (!window || window.start !== start) {
    window = { start, count: 0 };
    vendorWindows.set(wkey, window);
  }
  if (window.count >= limit) {
    releaseSlot(state);
    throw new VendorThrottleSaturated(
      lane,
      scope,
      Math.max(1, Math.ceil((start + 60_000 - at) / 1000)),
      `we have already made the ${limit} requests a minute they allow`,
    );
  }
  window.count += 1;

  let released = false;
  return {
    lane,
    scope,
    release() {
      if (released) return;
      released = true;
      releaseSlot(state);
    },
  };
}

/** Which credential's buckets a call belongs to. The login, never the secret —
 *  this string is used as a Map key and appears in log lines. */
export function vendorCredentialKey(env = {}) {
  const login =
    env.CONVERTLYFT_DATAFORSEO_LOGIN ?? env.DATAFORSEO_LOGIN ?? env.DATAFORSEO_BASE64 ?? 'unnamed';
  return `dfs:${String(login).slice(0, 24)}`;
}

/** Tests only: forget every bucket. Nothing in the service calls this. */
export function resetVendorThrottle() {
  vendorLanes.clear();
  vendorWindows.clear();
}

async function request(ctx, { method, path, headers = {}, body }) {
  const header = authHeader(ctx.env ?? {});
  const base = ctx.baseUrl ?? DFS_BASE;
  // THE THROTTLE, AND IT IS IN FRONT OF THE ONLY DOOR. Every paid and free
  // DataForSEO call this service makes goes through this function, so the slot
  // is taken here rather than at each of the callers — a caller that forgets
  // is the failure a throttle exists to prevent. Saturation THROWS
  // (VendorThrottleSaturated) rather than queueing for ever: an owner waiting
  // on an HTTP response is told what did not happen.
  const slot = await acquireVendorSlot({
    path,
    credential: vendorCredentialKey(ctx.env ?? {}),
    waitMs: ctx.throttleWaitMs ?? 10_000,
  });
  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: { authorization: header, ...headers },
      body,
      signal: AbortSignal.timeout(ctx.timeoutMs ?? TIMEOUT_MS),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new DataForSeoError(`search-data provider transport failed: ${message}`, 0, true);
  } finally {
    slot.release();
  }
  return res;
}

/**
 * What an error status's body says of itself when it is still the envelope: the envelope's own code and message when it
 * refused, else those of its first task that did. Null when the body is no envelope or names no refusal. (2026-11-17:
 * a 500 whose task said "50000 Internal Error." was reported by the first 200 characters of its body, all of them Ok.)
 */
function refusalIn(text) {
  let e;
  try { e = JSON.parse(text); } catch { return null; }
  const refused = (x) => typeof x?.status_code === 'number' && x.status_code !== STATUS_OK && x.status_code !== TASK_CREATED;
  if (typeof e?.status_code !== 'number') return null;
  const at = refused(e) ? e : (Array.isArray(e.tasks) ? e.tasks.find(refused) : null);
  return at ? `${at === e ? '' : 'task '}${at.status_code} ${String(at.status_message ?? '').replace(/\s+/g, ' ').slice(0, 160)}`.trim() : null;
}

async function readEnvelope(res) {
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const body = refusalIn(text) ?? text.slice(0, 200).replace(/\s+/g, ' ');
    throw new DataForSeoError(
      `search-data provider responded ${res.status}${body ? `: ${body}` : ''}`,
      res.status,
      classifyHttp(res.status),
    );
  }

  const envelope = await res.json().catch(() => null);
  if (!envelope || typeof envelope.status_code !== 'number') {
    throw new DataForSeoError('search-data provider returned an unreadable envelope', 0, false);
  }
  if (envelope.status_code !== STATUS_OK) {
    // HTTP 200 carrying a refusal — never an empty result. The refusal's own
    // cost and task count travel with the error (read, not inferred).
    throw new DataForSeoError(
      `search-data provider refused the request: ${envelope.status_code} ${envelope.status_message}`,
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
    // backstop that stops one tenant burning the shared balance.
    throw new DataForSeoMeteringError('search-data provider envelope carried no cost');
  }

  const out = {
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
      // EVERY task's cost, refusals included — the manual §3.4 assertion is
      // against the envelope total, and the vendor puts refusals inside it.
      out.taskCostSumUsd += cost;
      out.taskCostReported = true;
    }
    const refused =
      task.status_code !== TASK_CREATED &&
      task.status_code !== TASK_DONE &&
      !TASK_NOT_READY.has(task.status_code);
    if (refused) {
      // Nothing about the tenant may be inferred from a refusal — the caller
      // renders "we could not measure this today". The tag says WHICH keyword
      // was refused; the cost says whether that row may be bought again.
      out.failedTasks.push({
        id: task.id,
        statusCode: task.status_code,
        message: task.status_message,
        tag: task.data?.tag ?? null,
        costUsd: cost,
      });
      continue;
    }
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

/** True when this response can support a claim about EVERY keyword asked
 *  for. Rendering rankings while this is false reports our own failure as
 *  the tenant's position. */
export function isCompleteBatch(result) {
  return result.failedTasks.length === 0 && result.pending.length === 0;
}

/**
 * The vendor's batching limits. 100 tasks per POST is the payload cap.
 *
 * THE 30 DOES NOT GOVERN SERP, and this comment used to say it did. Read
 * 2026-08-25 from the vendor's own rate-limits page: "the maximum number of
 * simultaneous requests is limited to 30" applies to Content Analysis,
 * DataForSEO Trends, Labs, Backlinks, AI Optimization and OnPage — the six
 * named in `DB_BACKED_APIS`. SERP is not on that list; SERP falls under the
 * general 2,000 requests a minute. The page also does not say whether the 30
 * is per-API or shared across the six.
 *
 * The number is unchanged because the number was never wrong. What was wrong
 * was the claim that it bound rank tracking, and the stagger that was built on
 * that claim. See the throttle above for what replaced it.
 */
export const MAX_TASKS_PER_POST = 100;
export const MAX_CONCURRENT_REQUESTS = DB_BACKED_SIMULTANEOUS_PUBLISHED;

/**
 * Retry ONE post on envelope-level weather, with bounded backoff. Only an
 * envelope refusal may be reposted (nothing was created — see the error
 * class); a transport failure throws through, because the vendor may already
 * be billing the tasks and there is no idempotency key.
 */
export const POST_RETRY_ATTEMPTS = 3;
export const POST_RETRY_BASE_MS = 2_000;

export async function postWithRetry(path, payload, ctx = {}, sleep = defaultSleep) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await dataForSeoPost(path, payload, ctx);
    } catch (error) {
      const free = error instanceof DataForSeoError && error.retryable && error.fromEnvelope;
      if (!free || attempt >= POST_RETRY_ATTEMPTS - 1) throw error;
      await sleep(POST_RETRY_BASE_MS * 2 ** attempt);
    }
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ── Endpoint paths and payload builders ─────────────────────────────────────
// The version lives in DFS_BASE; each path is the part after it.

// Rank tracking (SERP, standard queue). task_get by stored id is free and
// retrievable for 30 days — the persisted id outlives the ready-list by 27.
export const SERP_TASK_POST_PATH = '/serp/google/organic/task_post';
export const SERP_TASK_GET_ADVANCED_PATH = '/serp/google/organic/task_get/advanced';
export const SERP_TASKS_READY_PATH = '/serp/google/organic/tasks_ready';

/** The Google domain every task is bought against, sent EXPLICITLY (manual
 *  §5(b): a valid se_domain we did not ask for returns a genuinely different
 *  SERP and nothing errors). One domain for the whole platform today. */
export const SERP_SE_DOMAIN = 'google.com';

// Competitor discovery + the free Labs status (the only date a Labs claim
// may carry — competitors_domain items carry no date of their own).
export const COMPETITORS_DOMAIN_PATH = '/dataforseo_labs/google/competitors_domain/live';
export const LABS_STATUS_PATH = '/dataforseo_labs/status';

// Keyword research (Labs keyword_ideas; volume is "approximate average
// monthly", KD and intent are modelled — rendered with "estimated").
export const KEYWORD_IDEAS_PATH = '/dataforseo_labs/google/keyword_ideas/live';
// SEO wave 2, P1 — research modes, as open-seo offers them: phrase match
// (keyword_suggestions, items shaped like keyword_ideas') and "people also
// search for" (related_keywords, whose items wrap the same shape in
// `keyword_data`). Same Labs family, same per-task + per-row billing.
export const KEYWORD_SUGGESTIONS_PATH = '/dataforseo_labs/google/keyword_suggestions/live';
export const RELATED_KEYWORDS_PATH = '/dataforseo_labs/google/related_keywords/live';
/** What a domain ALREADY ranks for. The honest starting set for an owner who
 *  cannot be expected to invent a keyword list from nothing. */
export const RANKED_KEYWORDS_PATH = '/dataforseo_labs/google/ranked_keywords/live';

// Backlinks. /backlinks/summary/live carries NO date of any kind — the only
// honest date on a figure is the day WE asked, said as that.
export const BACKLINKS_SUMMARY_PATH = '/backlinks/summary/live';
export const BACKLINKS_DOMAIN_INTERSECTION_PATH = '/backlinks/domain_intersection/live';
/** CVL-621 #2: one site's referring domains, a page at a time (cvl_seo_referring_domains). */
export const BACKLINKS_REFERRING_DOMAINS_PATH = '/backlinks/referring_domains/live';

// NO ON-PAGE PATHS (S34). The crawl is ours — `seo-spider-client.mjs` — and the
// vendor's on_page lane is deleted rather than kept beside it: the spider's
// adapter already emits that lane's summary vocabulary, so what a second set of
// paths bought was a second way to ask the same question, and a row nobody
// could answer if it were ever posted again. `on_page` stays in DB_BACKED_APIS
// above because that list is the VENDOR's published statement of which of its
// APIs share the 30-simultaneous cap, and that is still true of theirs.

// AI visibility — the vendor's tracked LLM prompt panel. Provenance
// `indexed`: say "in DataForSEO's tracked prompt panel", never "in ChatGPT".
export const LLM_MENTIONS_SEARCH_PATH = '/ai_optimization/llm_mentions/search_mentions/live';

// The free pre-flight: balance, account-wide daily limit, live price map.
export const USER_DATA_PATH = '/appendix/user_data';

/** One page of results — the vendor bills per page of 10. */
export const SERP_PAGE_SIZE = 10;
/** Task-mode SERP ceiling (live is 200 — this service posts task-mode only). */
export const MAX_SERP_TASK_DEPTH = 700;

/** Depth must land on a page boundary: a request for 35 is billed as 40.
 *  Rounding UP is the honest direction — quote what will actually be charged. */
export function pagesForDepth(depth) {
  if (!Number.isFinite(depth) || depth <= 0) return 1;
  return Math.min(Math.ceil(depth / SERP_PAGE_SIZE), MAX_SERP_TASK_DEPTH / SERP_PAGE_SIZE);
}

export function normaliseDepth(depth) {
  return pagesForDepth(depth) * SERP_PAGE_SIZE;
}

/** The pinned fallback rate, MEASURED 2026-08-13 by three metered task_post
 *  calls (depth 10/20/100 → $0.0006/$0.0012/$0.0060, purely linear). A quote
 *  should be built from the LIVE map; the pin is labelled as not re-checked. */
export const SERP_TASK_POST_USD_PER_PAGE_PINNED = 0.0006;
export const SERP_PRICE_PINNED_AT = '2026-08-13';

/**
 * The quote an owner sees BEFORE confirming. Depth is the largest cost lever
 * in the integration: at depth 10 a site ranking 40th reports "not in the
 * top 10" forever, so the quote travels with the setting it prices.
 */
export function quoteSerpBatch({ keywords, depth, runsPerMonth, usdPerPage }) {
  const pages = pagesForDepth(depth);
  const count = (value) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);
  const kw = count(keywords);
  // NOT FLOORED. A weekly check is 52 / 12 runs in an average month, and
  // flooring that to 4 would quote the month about 8% under the bill.
  const runs = Number.isFinite(runsPerMonth) ? Math.max(0, runsPerMonth) : 0;
  const live =
    typeof usdPerPage === 'number' && Number.isFinite(usdPerPage) && usdPerPage > 0
      ? usdPerPage
      : null;
  const rate = live ?? SERP_TASK_POST_USD_PER_PAGE_PINNED;
  const usdPerRun = kw * pages * rate;
  return {
    depth: pages * SERP_PAGE_SIZE,
    pages,
    keywords: kw,
    runsPerMonth: runs,
    usdPerRun,
    usdPerMonth: usdPerRun * runs,
    live: live !== null,
    basis: live
      ? `the provider's price today: $${rate} per keyword per page of ${SERP_PAGE_SIZE} results, standard queue`
      : `pinned ${SERP_PRICE_PINNED_AT}, not re-checked today: $${rate} per keyword per page of ${SERP_PAGE_SIZE} results, standard queue`,
  };
}

/** The live per-page standard-queue SERP price out of the account's own map
 *  (`price.serp.task_post.priority_normal`, shape measured 2026-08-13). Null
 *  when absent — contract drift, not a reason to quote the pin quietly. */
export function serpTaskPostUsdPerPage(price) {
  const node = price?.serp?.task_post?.priority_normal;
  if (!Array.isArray(node)) return null;
  const perRequest = node.find((entry) => entry?.cost_type === 'per_request');
  return typeof perRequest?.cost === 'number' ? perRequest.cost : null;
}

/**
 * `GET /appendix/user_data` — free. Balance, account-wide daily limit (a
 * blast-radius backstop shared by every tenant, never a per-tenant ceiling),
 * and the vendor's own live price map. Throws only when we never saw the
 * envelope, or when the envelope carried no usable balance (a spend against
 * an unknown balance is what the account backstop exists to prevent).
 */
export async function dataForSeoAccount(ctx = {}) {
  const header = authHeader(ctx.env ?? {});
  // `user_data` is the vendor's tightest published bucket — six a minute — and
  // this call sits on a READ route an owner is waiting on. It does not queue:
  // a full window degrades to the balance card saying it could not be read,
  // which is a state this screen already knows how to print.
  const slot = await acquireVendorSlot({
    path: USER_DATA_PATH,
    credential: vendorCredentialKey(ctx.env ?? {}),
    waitMs: ctx.throttleWaitMs ?? 0,
  });
  let res;
  try {
    res = await fetch(`${ctx.baseUrl ?? DFS_BASE}${USER_DATA_PATH}`, {
      method: 'GET',
      headers: { authorization: header },
      signal: AbortSignal.timeout(ctx.timeoutMs ?? 30_000),
    });
  } finally {
    slot.release();
  }
  if (!res.ok) {
    throw new DataForSeoError(`search-data provider responded ${res.status}`, res.status, classifyHttp(res.status));
  }
  const envelope = await res.json();
  const account = envelope.tasks?.[0]?.result?.[0];
  const balance = account?.money?.balance;
  if (typeof balance !== 'number') {
    throw new DataForSeoError('search-data provider account response carried no balance', 0, false);
  }
  return {
    balanceUsd: balance,
    dailyLimitAccountWide: account?.money?.limits?.day?.total ?? null,
    price: account?.price ?? null,
  };
}

/**
 * THE PRICE MAP ALONE — a quote is not a spend, so unlike dataForSeoAccount
 * this does not require a balance: an envelope carrying a complete price map
 * and no balance is a price map we are holding. Null when the envelope
 * carried none; throws when we never got the envelope.
 */
export async function dataForSeoPriceMap(ctx = {}) {
  const header = authHeader(ctx.env ?? {});
  // Same endpoint, same six-a-minute bucket, same refusal to queue. A quote is
  // not a spend, so a price map we could not fetch falls back to the pinned
  // rate saying it was not re-checked today — never to a fake zero.
  const slot = await acquireVendorSlot({
    path: USER_DATA_PATH,
    credential: vendorCredentialKey(ctx.env ?? {}),
    waitMs: ctx.throttleWaitMs ?? 0,
  });
  let res;
  try {
    res = await fetch(`${ctx.baseUrl ?? DFS_BASE}${USER_DATA_PATH}`, {
      method: 'GET',
      headers: { authorization: header },
      signal: AbortSignal.timeout(ctx.timeoutMs ?? 30_000),
    });
  } finally {
    slot.release();
  }
  if (!res.ok) {
    throw new DataForSeoError(`search-data provider responded ${res.status}`, res.status, classifyHttp(res.status));
  }
  const envelope = await res.json().catch(() => null);
  return envelope?.tasks?.[0]?.result?.[0]?.price ?? null;
}

// ── What a SERP is allowed to say ───────────────────────────────────────────

/** Compare hosts without punishing a www prefix or a trailing dot. */
export function normaliseDomain(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
}

/** Organic results only, inside the depth we paid for, bounded on
 *  `rank_group` — `rank_absolute` counts local packs and PAA boxes, so
 *  bounding on it silently drops real organic results near the bottom of
 *  the purchased depth (measured 2026-08-13). */
function organicWithin(items, depth) {
  const limit = normaliseDepth(depth);
  return items
    .filter(
      (item) =>
        item.type === 'organic' && typeof item.rank_group === 'number' && item.rank_group <= limit,
    )
    .sort((a, b) => a.rank_group - b.rank_group)
    // CVL-621: each result by the site behind it, never Google's goto redirect (seo-serp-site.mjs): a wrapped result
    // is its breadcrumb's site with no address, or unresolved (domain null) — never google.com, never this site.
    .map((item) => ({ ...item, ...siteFields(item) }));
}

/**
 * A rank observation. There is no "not ranking" variant: we bought N
 * results, so the only honest thing to say about a domain we did not find
 * is that we did not see it within N.
 */
export function rankOf(items, targetDomain, depth) {
  const target = normaliseDomain(targetDomain);
  for (const item of organicWithin(items, depth)) {
    if (item.domain && normaliseDomain(item.domain) === target) {
      return { kind: 'ranked', position: item.rank_group, url: item.url ?? null };
    }
  }
  return { kind: 'not_seen_within', depth: normaliseDepth(depth) };
}

/** The plain-words rendering. The owner never sees the union. */
export function rankSentence(observation, depth) {
  return observation.kind === 'ranked'
    ? `Position ${observation.position}.`
    : `Not seen in the top ${observation.depth ?? normaliseDepth(depth)}.`;
}

/** Every other domain on the SERP we already paid for — competitor rank is
 *  free because it is the same response. */
export function competitorsWithin(items, targetDomain, depth) {
  const target = normaliseDomain(targetDomain);
  const seen = new Set();
  const out = [];
  for (const item of organicWithin(items, depth)) {
    if (!item.domain) continue;
    const domain = normaliseDomain(item.domain);
    if (domain === target || seen.has(domain)) continue;
    seen.add(domain);
    out.push({ domain, position: item.rank_group, url: item.url ?? null });
  }
  return out;
}

/** The manual's fifth case: result present with items_count 0 while
 *  se_results_count > 0 means the SERP existed and nothing parsed. That is
 *  OUR parse failure — quarantine it; never record "not ranking". */
export function isParseFailure({ itemsCount, seResultsCount }) {
  return itemsCount === 0 && seResultsCount > 0;
}

// ── Keyword discovery (S34) ───────────────────────────────────

/**
 * THE KEYWORD GAP: what a rival ranks for and this site does not.
 *
 * It is the Labs intersection endpoint with `intersections: false`, which the
 * vendor documents as "target1 has results in SERP, and target2 doesn't". SO
 * THE RIVAL GOES IN SLOT 1 AND THE TENANT IN SLOT 2, and getting that the wrong
 * way round does not fail — it answers the opposite question, confidently, and
 * an owner would be shown their own keywords as their rival's advantage.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * and you do not" names a rival, and a blended call could not.
 */
export const KEYWORD_GAP_PATH = '/dataforseo_labs/google/domain_intersection/live';

/** Rows per rival. The vendor allows 1000; a hundred is what a person can read
 *  and what the Discover list orders. */
export const KEYWORD_GAP_ROW_LIMIT = 100;

export function keywordGapRequest(rivalDomain, tenantDomain, opts = {}) {
  return {
    payload: [
      {
        target1: normaliseDomain(rivalDomain),
        target2: normaliseDomain(tenantDomain),
        intersections: false,
        location_code: opts.locationCode,
        language_code: opts.languageCode,
        limit: opts.limit ?? KEYWORD_GAP_ROW_LIMIT,
        // Cheapest useful slice: the rival's best positions first.
        order_by: ['first_domain_serp_element.rank_group,asc'],
      },
    ],
    rival: normaliseDomain(rivalDomain),
    tenant: normaliseDomain(tenantDomain),
  };
}

/**
 * Read the gap reply into rows.
 *
 * FAIL CLOSED ON BOTH NAMES. A row with no keyword is dropped rather than
 * stored as "(unknown)", and every row carries the rival it is about — "a rival
 * ranks for this" with no rival named is not a fact anybody can check.
 *
 * NULL, NEVER ZERO, for a figure the reply did not carry: position zero is not
 * a thing, and a volume of 0 is a measurement the vendor did not make.
 */
/** A finite number, or null. Never 0 for "the reply did not say": position
 *  zero is not a thing and a volume of 0 is a measurement nobody made.
 *  Defined here rather than imported from seo-guards.mjs, which imports THIS
 *  module — one direction, no cycle. */
function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** A non-empty string, or null. */
function str(value) {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function readKeywordGap(items, rivalDomain) {
  const rival = normaliseDomain(rivalDomain);
  if (!rival) return [];
  const rows = [];
  for (const result of items ?? []) {
    for (const item of result?.items ?? []) {
      const keyword = item?.keyword_data?.keyword;
      if (typeof keyword !== 'string' || keyword.trim() === '') continue;
      const serp = item?.first_domain_serp_element ?? {};
      rows.push({
        keyword,
        rivalDomain: rival,
        volume: num(item?.keyword_data?.keyword_info?.search_volume),
        providerPosition: num(serp.rank_group ?? serp.rank_absolute),
        url: str(serp.url ?? serp.relative_url),
        // CVL-446 #11: what the reply already carries, so a gap row says how hard it is and what it is for.
        difficulty: num(item?.keyword_data?.keyword_properties?.keyword_difficulty),
        intent: str(item?.keyword_data?.search_intent_info?.main_intent),
      });
    }
  }
  return rows;
}

/**
 * Read the ranked-keywords reply into rows: what this site already appears for,
 * in the PROVIDER's database. Not a position we measured — the rank tracker is
 * the only thing here that measures one, and every render says which is which.
 */
export function readRankedKeywords(items) {
  const rows = [];
  for (const result of items ?? []) {
    for (const item of result?.items ?? []) {
      const keyword = item?.keyword_data?.keyword;
      if (typeof keyword !== 'string' || keyword.trim() === '') continue;
      const serp = item?.ranked_serp_element?.serp_item ?? {};
      rows.push({
        keyword,
        volume: num(item?.keyword_data?.keyword_info?.search_volume),
        providerPosition: num(serp.rank_absolute ?? serp.rank_group),
        url: str(serp.url ?? serp.relative_url),
      });
    }
  }
  return rows;
}

// ── Link gap ────────────────────────────────────────────────────────────────

/** The vendor's cap is twenty targets (MEASURED against the sandbox: 21
 *  returns a per-task 40501 inside a 20000 envelope; the docs say 20). Rivals
 *  fill slots 1..20 in the owner's own order, and the excess is NAMED in
 *  `dropped` — never silently omitted. */
export const MAX_INTERSECTION_TARGETS = 20;
export const LINK_GAP_ROW_LIMIT = 100;

/** U6 — stored as `asked_as` (0217): rivals in `targets`, our site in
 *  `exclude_targets`, which the provider documents as "the referring domains
 *  that link to targets but don't link to exclude_targets". The same value as
 *  lib/dataforseo-link-gap.ts, pinned by tests/seo-link-gap.test.ts. */
export const LINK_GAP_ASKED_AS = 'rivals-excluding-site';

export function linkGapRequest(tenantDomain, competitors, opts = {}) {
  const tenant = normaliseDomain(tenantDomain);
  const seen = new Set([tenant]);
  const kept = [];
  const dropped = [];
  for (const raw of competitors) {
    const domain = normaliseDomain(raw);
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    if (kept.length < MAX_INTERSECTION_TARGETS) kept.push(domain);
    else dropped.push(domain);
  }
  const targets = new Map(kept.map((domain, index) => [index + 1, domain]));
  return {
    payload: [
      {
        targets: Object.fromEntries(targets),
        exclude_targets: [tenant],
        rank_scale: 'one_hundred', // wave 4 (A): the lists' 0–100 scale; same price
        ...(opts.limit === undefined ? {} : { limit: opts.limit }),
      },
    ],
    targets,
    kept,
    dropped,
  };
}

/**
 * Read the reply into "who links to a rival and not to us". `results` are the
 * task's result entries; the rows are each one's `items` (the documented
 * reply). Every row is kept — the provider already left out what links to
 * us — except, FAIL CLOSED:
 *  - a row whose entries carry no name, or two different ones (the referring
 *    domain is `domain_intersection[i].target`; we cannot say who links);
 * [removed when published: a note that named a real site or a private business detail]
 * Without our domain nothing can be checked, and nothing is reported.
 */
export function readLinkGap(results, targets, tenantDomain) {
  const tenant = normaliseDomain(tenantDomain);
  if (tenant === '') return [];
  const rows = [];
  for (const item of (results ?? []).flatMap((r) => (Array.isArray(r?.items) ? r.items : []))) {
    const entries = Object.entries(item?.domain_intersection ?? {});
    const names = new Set(
      entries
        .map(([, entry]) => (typeof entry?.target === 'string' ? entry.target.toLowerCase() : null))
        .filter((name) => name !== null),
    );
    if (names.size !== 1) continue;
    const referringDomain = [...names][0];
    if (normaliseDomain(referringDomain) === tenant) continue;
    const linksTo = entries.map(([key]) => targets.get(Number(key))).filter(Boolean);
    if (linksTo.length === 0) continue;
    rows.push({ referringDomain, linksTo, missingFrom: [...linksTo], ...linkGapQuality(entries.map(([, e]) => e)) });
  }
  return rows;
}
