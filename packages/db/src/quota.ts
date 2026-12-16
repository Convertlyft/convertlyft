import type { PgDriver } from './driver';
import {
  DEMO_CREDENTIAL_PREFIX,
  DEMO_PER_IP,
  DEMO_TOTAL_DAY,
  PER_CREDENTIAL,
  PER_CREDENTIAL_WORKSPACE,
  SPANNING_CREDENTIAL_PREFIX,
  type QuotaBucket,
} from './quota-ceilings';

/**
 * CVL-173 — the durable side of the quota. One table, four bucket families,
 * one atomic increment.
 *
 * The in-memory limiter this sits beside (`apps/web/lib/rate-limit.ts`) says of
 * itself that N instances mean N times the ceiling and a restart resets every
 * window. Both statements stop being true here: the counter is a row, the
 * increment is `insert … on conflict do update`, and the window is a truncated
 * timestamp rather than a process-local epoch.
 */

/** One counter this request spends from. */
export interface QuotaSpend {
  /** '' credential-wide · 'ws:<uuid>' · 'ip:<addr>' · 'demo' */
  scope: string;
  bucket: QuotaBucket;
  limit: number;
}

/**
 * One bucket AFTER this call was charged against it.
 *
 * `spendQuota` already computed every one of these to decide whether anything
 * breached, and used to discard them on the way out. They are the only honest
 * source for a rate-limit header: a number read from this row is the number the
 * database holds, and a process-local counter cannot produce it.
 */
export interface QuotaState {
  scope: string;
  bucket: QuotaBucket;
  limit: number;
  count: number;
  /** Seconds until this bucket resets — never another bucket's. */
  retryAfter: number;
}

/** A `QuotaState` that is over its ceiling. Same shape; the name is the claim. */
export type QuotaBreach = QuotaState;

export type QuotaResult =
  | { ok: true; state: QuotaState[] }
  | { ok: false; breach: QuotaBreach; state: QuotaState[] };

/**
 * Which counters a request spends from.
 *
 * The demo case keys off the credential's scheme prefix rather than a new
 * `ApiPrincipal` kind: `Principal.credential` is already a scheme-prefixed
 * audit identity, and adding a state to that vocabulary for a credential
 * nothing mints yet would be a second copy of a thing that does not exist.
 *
 * A tenant credential ALWAYS spends both its own bucket and its per-workspace
 * [removed when published: a note that named a real site or a private business detail]
 * two per-workspace buckets, and both roll up to the credential ceiling" — the
 * roll-up is the credential-wide row being incremented on every call whichever
 * workspace it named.
 */
export function bucketsFor(credential: string, workspaceId: string, ip: string): QuotaSpend[] {
  if (credential.startsWith(DEMO_CREDENTIAL_PREFIX)) {
    return [
      { scope: `ip:${ip}`, bucket: 'minute', limit: DEMO_PER_IP.minute },
      { scope: `ip:${ip}`, bucket: 'day', limit: DEMO_PER_IP.day },
      { scope: 'demo', bucket: 'day', limit: DEMO_TOTAL_DAY },
    ];
  }
  const spends: QuotaSpend[] = [
    { scope: '', bucket: 'minute', limit: PER_CREDENTIAL.minute },
    { scope: '', bucket: 'day', limit: PER_CREDENTIAL.day },
  ];
  // The ticket's row is "Per (credential, workspace), WHEN A CREDENTIAL SPANS
  // MORE THAN ONE" — 60/5,000. Adding it unconditionally made it bind on every
  // caller, and since a PAT is bound to exactly one workspace
  // (`api_tokens.workspace_id` is not null) and an `sk` credential IS its
  // workspace id, the tighter bucket always tripped first and the headline
  // [removed when published: a note that named a real site or a private business detail]
  // [removed when published: a note that named a real site or a private business detail]
  // ticket's own "lowering one breaks a live integration".
  //
  // Only a session credential spans workspaces today; `pat:` and `sk:` cannot.
  // Read off the same scheme prefix the demo case uses rather than threading
  // the principal kind down here, so there is one place that knows.
  if (credential.startsWith(SPANNING_CREDENTIAL_PREFIX)) {
    spends.push(
      { scope: `ws:${workspaceId}`, bucket: 'minute', limit: PER_CREDENTIAL_WORKSPACE.minute },
      { scope: `ws:${workspaceId}`, bucket: 'day', limit: PER_CREDENTIAL_WORKSPACE.day },
    );
  }
  return spends;
}

/** Seconds from `now` to the end of the bucket it falls in. */
function secondsToReset(bucket: QuotaBucket, now: Date): number {
  const ms = bucket === 'minute' ? 60_000 : 86_400_000;
  const start = Math.floor(now.getTime() / ms) * ms;
  return Math.max(1, Math.ceil((start + ms - now.getTime()) / 1000));
}

/**
 * Spend one call against every bucket the credential is subject to, and report
 * the breach if there is one.
 *
 * EVERY bucket is incremented even when an earlier one has already breached.
 * The call happened; a counter that stops counting once it is over the line
 * cannot tell a caller who stopped from one who kept hammering, and the ticket
 * asks for the 429 metric precisely so a wrong ceiling shows up in week one.
 *
 * The window comes from the DATABASE's clock, not the caller's — `date_trunc`
 * over `now()` — so two instances with a second of skew between them cannot
 * land the same call in two different minutes. `at` is a test seam only.
 */
export async function spendQuota(
  db: PgDriver,
  credential: string,
  spends: readonly QuotaSpend[],
  at?: Date,
): Promise<QuotaResult> {
  if (spends.length === 0) return { ok: true, state: [] };
  // ONE statement for every bucket, not one per bucket. A loop of four awaited
  // upserts put four network round-trips in front of every report query on the
  // hot path, and left the spend non-atomic as a SET: a throw on the third
  // meant two were already counted. `unnest` makes it one row-set, one trip,
  // one transaction.
  const rows = await db.query<{ scope: string; bucket: string; count: string }>(
    `insert into api_quota (credential, scope, bucket, bucket_start, count)
     select $1, s.scope, s.bucket, date_trunc(s.bucket, coalesce($4::timestamptz, now())), 1
       from unnest($2::text[], $3::text[]) as s(scope, bucket)
     on conflict (credential, scope, bucket, bucket_start)
     do update set count = api_quota.count + 1
     returning scope, bucket, count`,
    [
      credential,
      spends.map((s) => s.scope),
      spends.map((s) => s.bucket),
      at?.toISOString() ?? null,
    ],
  );
  const counted = new Map(rows.map((r) => [`${r.scope}\u0000${r.bucket}`, Number(r.count)]));
  // EVERY bucket ends up here, not only the breached ones. These were already
  // being built to decide the breach and then discarded; returning them is what
  // lets a door report consumption without a second query, and the numbers are
  // the database row this call just incremented rather than a process counter.
  const state: QuotaState[] = spends.map((spend) => ({
    scope: spend.scope,
    bucket: spend.bucket,
    limit: spend.limit,
    count: counted.get(`${spend.scope}\u0000${spend.bucket}`) ?? 0,
    retryAfter: secondsToReset(spend.bucket, at ?? new Date()),
  }));
  const breaches = state.filter((s) => s.count > s.limit);
  if (breaches.length === 0) return { ok: true, state };
  // The SOONEST reset among the breached buckets, which is the criterion
  // "never the day bucket when the minute bucket tripped". Sorting by the
  // reset rather than hardcoding minute-before-day keeps that true if a
  // third window is ever added.
  breaches.sort((a, b) => a.retryAfter - b.retryAfter);
  return { ok: false, breach: breaches[0] as QuotaBreach, state };
}

/**
 * The bucket a single rate-limit header should describe: the one CLOSEST TO ITS
 * LIMIT, which is the one that will refuse the next call.
 *
 * A credential can be subject to four counters at once, so a header that named
 * a different one call to call would be worse than no header. The choice is
 * made HERE, once, and the manifest publishes the rule in the same breath as
 * the header names — an unstated selection is a number nobody can act on.
 */
export function tightestBucket(state: readonly QuotaState[]): QuotaState | null {
  let tightest: QuotaState | null = null;
  for (const s of state) {
    if (tightest === null) {
      tightest = s;
      continue;
    }
    const left = Math.max(0, s.limit - s.count);
    const best = Math.max(0, tightest.limit - tightest.count);
    if (left < best || (left === best && s.retryAfter < tightest.retryAfter)) tightest = s;
  }
  return tightest;
}

export interface QuotaRemaining {
  scope: string;
  bucket: QuotaBucket;
  limit: number;
  used: number;
  /** Never negative: a breached bucket keeps counting past its ceiling (see
   *  spendQuota), and "-37 calls left" is not an answer anyone can act on. */
  remaining: number;
}

/**
 * What is left in the CURRENT window of every bucket a credential spends from.
 * Read-only — it spends nothing, so asking does not cost the caller a call.
 *
 * CVL-180 added this for `cvl_whoami`, whose whole reason to exist is that a
 * credential cannot introspect itself: every 429 today ends in "ask a human"
 * because the agent that hit the ceiling cannot see where the ceiling is. It
 * lives here rather than in the MCP tool because `bucketsFor` already owns
 * which counters a credential is subject to, and computing that a second time
 * beside it is exactly the duplicate the review rules fail.
 *
 * The window boundary is the DATABASE's clock via `date_trunc(now())` — the
 * same expression `spendQuota` writes with, so a read and a write in the same
 * second cannot disagree about which minute they are in.
 */
export async function quotaRemaining(
  db: PgDriver,
  credential: string,
  spends: readonly QuotaSpend[],
  at?: Date,
): Promise<QuotaRemaining[]> {
  if (spends.length === 0) return [];
  const rows = await db.query<{ scope: string; bucket: string; count: string }>(
    `select s.scope, s.bucket, coalesce(q.count, 0) as count
       from unnest($2::text[], $3::text[]) as s(scope, bucket)
       left join api_quota q
         on q.credential = $1
        and q.scope = s.scope
        and q.bucket = s.bucket
        and q.bucket_start = date_trunc(s.bucket, coalesce($4::timestamptz, now()))`,
    [credential, spends.map((s) => s.scope), spends.map((s) => s.bucket), at?.toISOString() ?? null],
  );
  const counted = new Map(rows.map((r) => [`${r.scope} ${r.bucket}`, Number(r.count)]));
  return spends.map((spend) => {
    const used = counted.get(`${spend.scope} ${spend.bucket}`) ?? 0;
    return {
      scope: spend.scope,
      bucket: spend.bucket,
      limit: spend.limit,
      used,
      remaining: Math.max(0, spend.limit - used),
    };
  });
}

/**
 * Drop counters whose window closed more than `days` ago. Nothing reads a
 * closed bucket — the ceiling only ever compares against the current one — so
 * this table is append-and-forget without it.
 */
export async function sweepQuota(db: PgDriver, days = 8, at?: Date): Promise<number> {
  const gone = await db.query<{ credential: string }>(
    `delete from api_quota
      where bucket_start < coalesce($2::timestamptz, now()) - make_interval(days => $1::int)
      returning credential`,
    [days, at?.toISOString() ?? null],
  );
  return gone.length;
}
