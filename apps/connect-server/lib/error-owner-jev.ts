/**
 * Jev on the residual — a second opinion, only where the rules could not place an error
 * (docs/design/errors-room-2026-09-25.md §4.4, §4.6, §1.3, §3.2; Task 12).
 *
 * WRAPS `askClosed` (./jev.ts) — it is not a second client. Session 2 (§1.3) found the rules place
 * every error the 65-error corpus had, so this path fires only on the true residual: `owner =
 * 'unknown'`. Ported from Sentry's `seer.py`/`event_manager.py`, in the ONE order that matters —
 * checking a rate limit is itself counted as an attempt, so it runs LAST, after every guard that can
 * still skip for free:
 *
 *   killswitch (env)  ->  circuit breaker (vendor health)  ->  an owner rule already covers it
 *   ->  rate limit (workspace, then global)  ->  ask Jev  ->  deterministic post-check
 *
 * CLAIM -> CALL -> WRITE (fix round 2, controller ruling). A single transaction spanning the whole
 * per-workspace sweep (fix round 1's design) held an ACCEPTED issue's `issue_groups` row lock across
 * every later candidate in that sweep — blocking ingest's own advance on that same row
 * (`error-ingest.ts`'s `issueTransaction`) and tying up a pooled connection for the sweep's whole
 * duration. There are now three short steps, per candidate, and NO transaction spans a call to Jev:
 *   (i)   CLAIM — one short transaction: acquire the per-workspace advisory lock, re-check the
 *         candidate still qualifies, run every guard, insert one `jev_call` row with
 *         `detail: {outcome: 'pending'}`, commit. This is the only place the lock is held, and it is
 *         released the instant this transaction commits — long before Jev is ever asked.
 *   (ii)  CALL — `askClosed`, with no transaction open at all.
 *   (iii) WRITE — a second short transaction: update that SAME `jev_call` row to its real outcome,
 *         and — only if accepted — the conditional `issue_groups` UPDATE and the prediction insert.
 * The committed 'pending' row from step (i) is what keeps a second, overlapping sweep out (the
 * existing "no live claim" check, below) — the lock only needs to be held long enough to write it.
 * A process that dies between (i) and (iii) leaves a `pending` row with no owner; `CLAIM_STALE_MINUTES`
 * (15) is how long that row blocks a retry before it is treated as absent (grep "STALE").
 *
 * NO GUARD SKIP EVER WRITES A ROW. Only a genuine claim attempt — killswitch through rate-limit are
 * pure reads (or no read at all) — writes the one `issue_activity` row (`kind = 'jev_call'`) that
 * doubles as the audit trail AND the rate-limit/circuit-breaker counter. A skip that wrote a row
 * would count against a limit it never actually spent (acceptance: "the rate-limit counter is not
 * incremented when an earlier guard skipped"). The circuit breaker ignores a `pending` row (it has
 * not failed — or succeeded — yet); the rate limit counts it (a claim IS an attempt about to be made,
 * and undercounting in-flight claims would let a sweep burst past its own limit).
 *
 * THE CLOSED SET HAS NO "YOURS". `askClosed`'s own defence is that an answer outside the set it is
 * given is discarded (jev.ts, end of `askClosed`) — so simply never offering `yours`/`site_code` as an option is
 * what makes "Jev may only answer apps|platform|browser|network" true by construction, not by a
 * second check re-parsing free text.
 *
 * THE POST-CHECK, TWO WAYS (fix round 1; citation removed in fix round 2 — no brief, plan or spec
 * ever wrote the two example sentences an earlier draft of this comment quoted, and one of them did
 * not even agree with way 2 below):
 *
 *   1. THE RULES, RE-RUN FRESH, NO LONGER AGREE. An issue is `unknown` only because none of rules
 *      1-8 (`error-owner.ts`) matched its stored facts at classification time — so re-running those
 *      same rules on the same facts right before accepting, and finding one now FIRES, means
 *      something changed in between (a signature learned from another workspace's answer, a new
 *      owner rule) and the rules have an answer of their own. This is a real but RARE race — in
 *      steady state the rules simply repeat `unknown`, because that is what `unknown` already means:
 *      nothing here compares Jev's chosen bucket against any ONE rule's own pattern (that would
 *      reject nearly every real answer Jev could give); it only asks whether the rules, run fresh,
 *      still fail to place the issue at all. The write itself carries a second, narrower guard for
 *      the same race (a conditional UPDATE requiring `owner = 'unknown' AND owner_source = 'rule'`
 *      still be true), which also catches an owner's own manual correction landing in the gap.
 *   2. A PLAIN FACT THE EVENT ITSELF CARRIES. `kind = 'request'` with a non-null HTTP status means
 *      the server answered — which already rules out `network` (nothing ever came back) and
 *      `browser` (a completed HTTP round trip is not a fact about the visitor's own environment).
 *      Cheap, needs no rule engine, and — unlike (1) — fires in ordinary operation.
 *
 * JEV MAY ONLY MOVE AN ERROR *OUT* OF "YOUR CODE" (§4.4) — it is never asked about, and can never
 * write, `owner = 'yours'`.
 */
import type { PgDriver } from '../../../packages/db/src/driver';
import { classifyErrorOwner, type OwnerFrame } from '../../../packages/db/src/error-owner';
import { errorContextFor, errorFacts, matchOwnerRule, type ErrorFacts } from '../../../packages/db/src/error-ingest';
import { isFlagOn } from '../../../packages/db/src/runtime-flags';
import { GDPR_SYSTEM_ACTOR_ID } from '../../../packages/db/src/gdpr';
import { scrubText } from '../../../packages/db/src/scrub-text';
import { collapseWhitespace } from '../../../packages/db/src/text-guards';
import { askClosed, jevCostUsd, lastSkip, JEV_MODEL, type JevDeps, type JevScores, type JevUsage } from './jev';
// The same vendor-cost write the SEO pulls use, so this spend counts toward the daily ceiling.
import { JEV_ERROR_OWNER_RUN_TYPE, meterJevCost } from '../../web/seo-meter.mjs';
import { recordVendorCall } from '../../web/vendor-calls.mjs';
import type { VendorCallFacts } from '../../../packages/db/src/vendor-calls';

/** `JevDeps` plus an injectable clock. Every real caller leaves `now` unset (a genuine `new Date()`);
 *  tests set it so a run never stamps a `jev_call` row with real wall-clock time — the circuit
 *  breaker and both rate limits read GLOBALLY, across every workspace and every test, and a real
 *  timestamp landing inside another test's simulated window is exactly the cross-contamination fix
 *  round 1 found and fixed once already (see `error-owner-jev.test.ts`'s own `BASE` note). */
export interface JevOwnerDeps extends JevDeps {
  readonly now?: () => string;
  /** CVL-846 S42: ask, and keep the answer as a prediction only: the issue is not placed (sweepJev's shadow pass). */
  readonly shadow?: boolean;
}

const nowOf = (deps: JevOwnerDeps): string => (deps.now ?? (() => new Date().toISOString()))();

// --------------------------------------------------------------------------------- the question ---

export const JEV_ANSWERS = ['apps', 'platform', 'browser', 'network'] as const;
export type JevOwnerAnswer = (typeof JEV_ANSWERS)[number];

/**
 * CVL-382 — THE QUESTION, REWRITTEN TO THE VENDOR'S GUIDANCE: a short question naming its fields, a
 * labelled object for state (now with the site's own domain, which the old text never said), one
 * { what, not_for } per answer and an `unclear` answer, no "answer with one word" tail. Replayed on
 * the 260 placements in prod (2026-10-17), graded on the 122 whose stored facts settle the owner:
 * [removed when published: a note that named a real site or a private business detail]
 * bugs (the store's own theme.js, so "yours", which is not ours to say) all went to "platform"
 * under the old text; under this one none is placed at or above JEV_MIN_CONFIDENCE.
 *
 * Still no "yours" in the set, ever (§4.4) — "unclear" is where the site's own code lands, and an
 * unclear answer places nothing: the issue stays `unknown`, in front of the owner.
 */
const QUESTION = 'Whose code or service caused `error` on the website in `site`?';
export const JEV_ASKED = [...JEV_ANSWERS, 'unclear'] as const;
type JevAsked = (typeof JEV_ASKED)[number];
const JEV_CRITERIA: Record<JevAsked, { what: string; not_for: string }> = {
  apps: { what: 'An app, plugin, widget or tag the site owner installed (chat, reviews, maps, payments, analytics, ads) — its script or its own server.', not_for: "The platform's own scripts, or the site's own theme code." },
  platform: { what: "The site's platform or hosting itself (for example Shopify's own cdn.shopify.com/static or shopifycloud scripts, WordPress core) that the owner did not write and cannot edit.", not_for: "A file on the site's own domain, or an app the owner installed." },
  browser: { what: "The visitor's browser: an extension, an in-app browser (Instagram, TikTok, Facebook), autofill, or a browser too old for the code.", not_for: 'An error thrown by a script the site or an app loaded.' },
  network: { what: "The visitor's connection: the request dropped, was blocked by an ad blocker or privacy setting, or was cancelled when they left.", not_for: 'A server that answered with an error code such as 400 or 500 — the connection worked.' },
  unclear: { what: "Too little information to tell, including errors that may come from the site's own theme or code.", not_for: 'An error whose script files or address name who owns it.' },
};
/** Below this the answer places nothing (the same replay: 0.5 kept every right answer and placed no theme bug). */
export const JEV_MIN_CONFIDENCE = 0.5;

const MAX_FRAME_FILES = 5;
const TITLE_MAX = 280;
const CULPRIT_MAX = 280;
const FRAME_FILE_MAX = 200;

/** Never a customer page URL with its query string OR fragment. */
const stripQuery = (url: string): string => url.split('?')[0]!.split('#')[0]!;

/**
 * Fix round 1 (2): a frame `file` is not always a script asset — for an inline or injected throw
 * with no real stack, `file` IS THE PAGE URL (`error-fingerprint.ts`'s own `SCRIPT_PATH` comment),
 * so it can carry anything a page URL can: an email in a path segment, a token, a reset link, an
 * embedded newline meant to fake a second line of our own template. Query-string stripping alone
 * catches none of that. Every file runs the SAME `scrubText`+`collapseWhitespace` pipeline as
 * `title`/`culprit`, then a cap — never joined into the state one character less sanitised than the
 * fields beside it.
 */
const sanitizeFrameFile = (file: string): string => scrubText(collapseWhitespace(stripQuery(file))).slice(0, FRAME_FILE_MAX);

export interface JevOwnerState {
  site: { domain: string | null };
  error: { kind: string; title: string; culprit: string | null; script_files: string[] };
}

/** The whole payload: the site's own domain, and the title, culprit and up to five frame files from
 *  the latest non-own event — stored facts only, scrubbed once, here. */
export function stateOf(siteDomain: string | null, kind: string, title: string, culprit: string | null, frames: readonly OwnerFrame[]): JevOwnerState {
  const files = [...new Set(
    frames.map((f) => (typeof f.file === 'string' ? sanitizeFrameFile(f.file) : '')).filter((f) => f !== ''),
  )].slice(0, MAX_FRAME_FILES);
  return {
    site: { domain: siteDomain },
    error: {
      kind,
      title: scrubText(collapseWhitespace(title)).slice(0, TITLE_MAX),
      culprit: culprit ? scrubText(collapseWhitespace(culprit)).slice(0, CULPRIT_MAX) : null,
      script_files: files,
    },
  };
}

// -------------------------------------------------------------------------------------- guards ---

/** `CVL_ERROR_JEV=off`, or no key at all — the same key `askClosed` itself reads, checked here too so a
 *  missing key skips before any of the (cheap but not free) DB guards run. */
function killswitchOn(env: Record<string, string | undefined>): boolean {
  return env.CVL_ERROR_JEV === 'off' || !env.TYPESAFE_API_KEY;
}

/** ≥ 3 consecutive failed `jev_call` rows in the last 15 minutes. GLOBAL, not per-workspace — a
 *  vendor outage is not one workspace's problem. `outcome <> 'pending'`: a claim about to be made
 *  has neither failed nor succeeded yet, and must never count as one of the 3. Self-expiring: once
 *  the third-most-recent failure is more than 15 minutes old, the window no longer returns 3 rows
 *  and the breaker closes on its own — no separate "open until" state to store or forget to clear. */
const BREAKER_FAILURES = 3;

async function breakerOpen(driver: PgDriver, at: string): Promise<boolean> {
  const rows = await driver.query<{ outcome: string | null }>(
    `SELECT detail->>'outcome' AS outcome FROM issue_activity
       WHERE kind = 'jev_call' AND detail->>'outcome' <> 'pending'
         AND at BETWEEN $1::timestamptz - interval '15 minutes' AND $1::timestamptz
       ORDER BY at DESC LIMIT $2`,
    [at, BREAKER_FAILURES],
  );
  return rows.length === BREAKER_FAILURES && rows.every((r) => r.outcome === 'failed');
}

const RATE_LIMIT_WORKSPACE_PER_HOUR = 20;
const RATE_LIMIT_GLOBAL_PER_HOUR = 200;

/** Checked LAST (§4.4) — everything above this is a free read; this is the one whose own row IS the
 *  thing being limited, so it must never be consulted before a cheaper guard has had the chance to
 *  skip for nothing. Counted from EVERY `jev_call` row, `pending` included — a claim is an attempt
 *  about to be made, and a sweep that did not count its own in-flight claims could burst past its
 *  own cap before any of them resolve. A guard skip never appears here: it is never written at all. */
async function rateLimited(driver: PgDriver, workspaceId: string, at: string): Promise<boolean> {
  const [row] = await driver.query<{ workspace_count: number; global_count: number }>(
    `SELECT
        count(*) FILTER (WHERE workspace_id = $2)::int AS workspace_count,
        count(*)::int AS global_count
       FROM issue_activity
       WHERE kind = 'jev_call' AND at BETWEEN $1::timestamptz - interval '1 hour' AND $1::timestamptz`,
    [at, workspaceId],
  );
  return !!row && (row.workspace_count >= RATE_LIMIT_WORKSPACE_PER_HOUR || row.global_count >= RATE_LIMIT_GLOBAL_PER_HOUR);
}

/** A `pending` or `failed` claim is live for this long. `pending` because a claim whose WRITE step
 *  never ran (the process died between claiming and finalising) would otherwise block that one issue
 *  from ever being asked again (fix round 2, finding 2). `failed` for the same reason, arrived at the
 *  hard way: the broken request shape #297 fixed 400'd every call, and the 7 issues asked about
 *  during that window were disqualified for good — a transport failure is NOT an answer, so it must
 *  not be filed as one. An outcome Jev actually produced — `accepted`, `discarded` or `not_in_set` —
 *  is still live forever: once Jev has a real answer, win or lose, we never ask twice. What bounds a
 *  vendor outage is the global breaker (`breakerOpen`), not this predicate. */
const CLAIM_STALE_MINUTES = 15;
/** error-owner.ts rule 8's reason for a site file the sweep has not fetched yet: not Jev's to place. */
const UNCONFIRMED_FILE = 'resource_unconfirmed';

// The "is there a live jev_call claim" predicate below appears twice — once as a correlated
// subquery in `jevCandidates` (aliased off `issue_groups g`), once as a standalone check in
// `claimForJev` (its own params) — same rule both times: an answer is live forever, a `pending` or
// `failed` one only for `CLAIM_STALE_MINUTES`. Written twice rather than shared because the two
// call sites bind it to different outer aliases and driver instances; a shared string built from
// `alias` interpolation would just move that difference into string concatenation instead.

// -------------------------------------------------------------------------------------- the call ---

export type JevOutcome =
  | 'skip:killswitch' | 'skip:breaker' | 'skip:not_found' | 'skip:owner_rule' | 'skip:rate_limit'
  | 'skip:workspace_busy' | 'skip:claimed'
  | 'failed' | 'not_in_set' | 'discarded' | 'accepted' | 'shadow';

/**
 * The conditional write: owner, owner_source and (only) the short reason code move; `rules_version`
 * is a rule-engine concept and is left exactly as the rule engine last set it. The `WHERE` requires
 * `owner = 'unknown' AND owner_source = 'rule'` STILL be true — the concurrency half of the
 * post-check described in the file header. False means someone else (a fresh event, the owner)
 * already moved this issue; Jev's answer is then not adopted, only logged.
 *
 * TAKES WHATEVER DRIVER IT IS GIVEN, no transaction of its own — called only from inside the WRITE
 * step's own short transaction (fix round 2), so the two statements are atomic together without
 * needing their own `BEGIN`: this driver has no savepoints, and a second `.transaction()` call on an
 * already-open one throws in production and deadlocks pglite (confirmed empirically in fix round 1).
 */
async function acceptJevAnswer(
  driver: PgDriver, workspaceId: string, fingerprint: string, answer: JevOwnerAnswer, scores: JevScores | undefined, shadow = false,
): Promise<boolean> {
  // CVL-846 S42: a shadow answer is a prediction only, for a person to grade; the issue keeps its owner and reason. It
  // still needs the issue to be unknown and rule-placed, as the UPDATE below does (review of #2393): a person who
  // answered while Jev was answering wins, and no ungraded prediction lands on an answered issue.
  const rows = shadow
    ? await driver.query<{ fingerprint: string }>(
      `SELECT fingerprint FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2 AND owner = 'unknown' AND owner_source = 'rule'
          AND owner_reason IS DISTINCT FROM '${UNCONFIRMED_FILE}' FOR UPDATE`,
      [workspaceId, fingerprint],
    )
    : await driver.query<{ fingerprint: string }>(
    `UPDATE issue_groups SET owner = $3, owner_source = 'jev', owner_reason = 'jev'
       WHERE workspace_id = $1 AND fingerprint = $2 AND owner = 'unknown' AND owner_source = 'rule'
         AND owner_reason IS DISTINCT FROM '${UNCONFIRMED_FILE}'
       RETURNING fingerprint`,
    [workspaceId, fingerprint, answer],
  );
  if (rows.length !== 1) return false;
  await driver.exec(
    `INSERT INTO error_owner_predictions (workspace_id, fingerprint, predicted, source, reason, confidence, probabilities)
     VALUES ($1, $2, $3, 'jev', $4, $5, $6::jsonb)`,
    [workspaceId, fingerprint, answer, JEV_MODEL, scores?.confidence ?? null,
      scores?.probabilities ? JSON.stringify(scores.probabilities) : null],
  );
  return true;
}

interface Candidate { title: string; culprit: string | null; facts: ErrorFacts }

/** The issue's own facts, from the latest non-own event — own-visit events store `'own:' ||
 *  fingerprint` (Ruling R1) and this join never matches that prefixed value, so it is naturally
 *  excluded without a second condition. Null for anything that is no longer a live `unknown/rule`
 *  candidate (already re-placed, merged away) or has no error event at all. */
async function loadCandidate(driver: PgDriver, workspaceId: string, fingerprint: string): Promise<Candidate | null> {
  const [issue] = await driver.query<{ title: string; culprit: string | null; owner: string; owner_source: string; owner_reason: string | null; merged_into: string | null }>(
    `SELECT title, culprit, owner, owner_source, owner_reason, merged_into FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`,
    [workspaceId, fingerprint],
  );
  if (!issue || issue.owner !== 'unknown' || issue.owner_source !== 'rule' || issue.merged_into !== null) return null;
  // A file on the site waits on the sweep's own fetch of it (error-lifecycle-store.ts
  // `checkUnconfirmedFiles`), a checkable fact — never a guess from Jev (2026-10-17).
  if (issue.owner_reason === UNCONFIRMED_FILE) return null;
  const [event] = await driver.query<{ event_key: string; properties: Record<string, unknown> }>(
    `SELECT event_key, properties FROM events_v2
       WHERE workspace_id = $1 AND issue_fingerprint = $2
       ORDER BY occurred_at DESC LIMIT 1`,
    [workspaceId, fingerprint],
  );
  if (!event) return null;
  const facts = errorFacts(event.event_key, event.properties ?? {});
  if (!facts) return null;
  return { title: issue.title, culprit: issue.culprit, facts };
}

type ClaimResult =
  | { kind: 'busy' }
  | { kind: 'skip'; outcome: JevOutcome }
  | { kind: 'claimed'; claimId: string; state: JevOwnerState; facts: ErrorFacts };

/**
 * STEP (i), the whole of it in one short transaction: acquire the per-workspace advisory lock (skip
 * the rest of this workspace's sweep if another one already holds it), re-check the candidate still
 * qualifies (an owner or a fresher event may have moved it since it was listed), run every guard,
 * and — only if every guard passes — insert the `pending` claim and commit. Nothing here calls Jev;
 * nothing here holds the lock, or any row lock, a moment longer than these few statements take.
 */
async function claimForJev(driver: PgDriver, workspaceId: string, fingerprint: string, at: string): Promise<ClaimResult> {
  return driver.transaction(async (tx) => {
    const [lock] = await tx.query<{ locked: boolean }>(
      `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked`, [`jev-sweep:${workspaceId}`],
    );
    if (!lock?.locked) return { kind: 'busy' };

    if (await breakerOpen(tx, at)) return { kind: 'skip', outcome: 'skip:breaker' };

    const candidate = await loadCandidate(tx, workspaceId, fingerprint);
    if (!candidate) return { kind: 'skip', outcome: 'skip:not_found' };
    // Re-check: is there already a live claim (the listing that produced this fingerprint can be
    // stale by the time its turn comes up in the sweep's loop, or this is a direct call that never
    // went through a listing at all).
    const [claimed] = await tx.query<{ exists: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM issue_activity a
          WHERE a.workspace_id = $1 AND a.fingerprint = $2 AND a.kind = 'jev_call'
            AND (a.detail->>'outcome' NOT IN ('pending', 'failed') OR a.at >= $3::timestamptz - interval '${CLAIM_STALE_MINUTES} minutes')
       ) AS exists`,
      [workspaceId, fingerprint, at],
    );
    if (claimed?.exists) return { kind: 'skip', outcome: 'skip:claimed' };

    const ctx = await errorContextFor(tx, workspaceId);
    if (matchOwnerRule(ctx.rules, candidate.facts) !== null) return { kind: 'skip', outcome: 'skip:owner_rule' };
    if (await rateLimited(tx, workspaceId, at)) return { kind: 'skip', outcome: 'skip:rate_limit' };

    const state = stateOf(ctx.siteHosts[0] ?? null, candidate.facts.kind, candidate.title, candidate.culprit, candidate.facts.frames);
    const [inserted] = await tx.query<{ id: string }>(
      `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, detail)
       VALUES ($1, $2, $3, 'jev', 'jev_call', 'unknown', $4) RETURNING id`,
      [workspaceId, fingerprint, at, JSON.stringify({ outcome: 'pending' })],
    );
    return { kind: 'claimed', claimId: inserted!.id, state, facts: candidate.facts };
  });
}

/** STEP (iii): a second short transaction, opened only after Jev has already answered (or failed) —
 *  never while (ii) is in flight. Updates the SAME row (i) inserted, to its real outcome; the
 *  conditional owner UPDATE and prediction insert ride along in the same transaction when accepted,
 *  atomic with the row's own outcome without either statement opening a transaction of its own. */
async function writeOutcome(
  driver: PgDriver, workspaceId: string, fingerprint: string, claimId: string,
  outcome: 'failed' | 'not_in_set' | 'discarded' | 'accepted', answer: JevOwnerAnswer | null, detail: Record<string, unknown> = {},
  scores?: JevScores, shadow = false,
): Promise<JevOutcome> {
  return driver.transaction(async (tx) => {
    let finalOutcome: JevOutcome & ('failed' | 'not_in_set' | 'discarded' | 'accepted' | 'shadow') = outcome === 'accepted' && shadow ? 'shadow' : outcome;
    let finalDetail: Record<string, unknown> = detail;
    if (outcome === 'accepted' && answer !== null) {
      const accepted = await acceptJevAnswer(tx, workspaceId, fingerprint, answer, scores, shadow);
      if (!accepted) {
        finalOutcome = 'discarded';
        finalDetail = { reason: 'owner_changed' };
      }
    }
    await tx.exec(
      `UPDATE issue_activity SET to_value = $2, detail = $3 WHERE id = $1`,
      // CVL-846 S42: a shadow ask is never shown, however it ended. readActivity sends this row to the owner's browser, so
      // it carries no answer and says shadow (the timeline drops it); the outcome keeps its name, so a failed one stays
      // retryable and the breaker still counts it (review of #2393).
      [claimId, shadow ? null : answer, JSON.stringify({ outcome: finalOutcome, ...finalDetail, ...(shadow ? { shadow: true } : {}) })],
    );
    return finalOutcome;
  });
}

/**
 * One issue, every guard, at most one call to Jev — claim, call, write (file header). Exported for
 * focused tests; `sweepJev` below is the one `scripts/watch-sweep.ts` actually calls.
 */
export async function maybeAskJev(
  driver: PgDriver, workspaceId: string, fingerprint: string, deps: JevOwnerDeps = {},
): Promise<JevOutcome> {
  const env = deps.env ?? process.env;
  if (killswitchOn(env)) return 'skip:killswitch';
  const at = nowOf(deps);
  const shadow = deps.shadow === true; // CVL-846 S42: every write of this ask is a shadow one

  const claim = await claimForJev(driver, workspaceId, fingerprint, at);
  if (claim.kind === 'busy') return 'skip:workspace_busy';
  if (claim.kind === 'skip') return claim.outcome;

  // STEP (ii) — no transaction open here, whatever happens: `askClosed` can take up to JEV_TIMEOUT_MS.
  const billed: { usage?: JevUsage; call?: VendorCallFacts; scores?: JevScores } = {};
  const answer = await askClosed(
    QUESTION, claim.state, JEV_ASKED,
    { ...deps, onUsage: (u) => { billed.usage = u; }, onCall: (c) => { billed.call = c; }, onScores: (s) => { billed.scores = s; } },
    JEV_CRITERIA,
  );
  const skipped = lastSkip; // read before the await below, while it is still this call's
  // THE BILL, whatever the answer (a discarded reply was still paid for), onto today's
  // `error_owner_jev` row — the ledger the workspace's daily ceiling sums — and, through the same
  // write, onto vendor_calls (0265: the credit charge). A failed ledger write is logged and never
  // thrown: it must not strand this claim at 'pending' and buy the answer twice.
  if (billed.usage) {
    await meterJevCost(driver, workspaceId, jevCostUsd(billed.usage), JEV_ERROR_OWNER_RUN_TYPE, { ...(billed.call ?? {}), actionKind: 'background' }) // 0330: never pressed — ours to pay
      .catch((e: Error) => console.error(`error-owner-jev: meter failed for ${workspaceId}:`, e.message));
  } else if (billed.call) {
    // 0265: a call the vendor refused or that died on the wire is still a call, recorded unpriced.
    await recordVendorCall(driver, { ...billed.call, workspaceId, feature: `run:${JEV_ERROR_OWNER_RUN_TYPE}`, costUsd: null, actionKind: 'background' });
  }
  if (answer === null) {
    const outcome = skipped !== null ? 'failed' : 'not_in_set';
    return writeOutcome(driver, workspaceId, fingerprint, claim.claimId, outcome, null, outcome === 'failed' ? { skip: skipped } : {}, undefined, shadow);
  }
  // CVL-382: "unclear", or an answer the vendor is not sure of, places nothing — the issue stays
  // `unknown` in front of the owner. A real answer, so the claim is spent (never asked again).
  if (answer === 'unclear') {
    return writeOutcome(driver, workspaceId, fingerprint, claim.claimId, 'discarded', null, { reason: 'unclear' }, undefined, shadow);
  }
  if ((billed.scores?.confidence ?? null) === null || billed.scores!.confidence! < JEV_MIN_CONFIDENCE) {
    return writeOutcome(driver, workspaceId, fingerprint, claim.claimId, 'discarded', answer, { reason: 'low_confidence', confidence: billed.scores?.confidence ?? null }, undefined, shadow);
  }

  // Post-check, way 2 (file header): a request the server actually answered cannot be "network" or
  // "browser" — checked first because it needs no rule engine and, unlike way 1 below, actually
  // fires in ordinary operation. Pure, no I/O: `claim.facts` is what was loaded at claim time.
  if (claim.facts.kind === 'request' && claim.facts.status !== null && (answer === 'network' || answer === 'browser')) {
    return writeOutcome(driver, workspaceId, fingerprint, claim.claimId, 'discarded', answer, { reason: 'contradicts_facts' }, undefined, shadow);
  }

  // Post-check, way 1 (file header): the rules, run fresh on the same facts, must still say
  // `unknown`. `ctx` is re-read here, not carried from the claim — real time has passed while
  // Jev was answering, and this is exactly the gap way 1 exists to catch.
  const ctx = await errorContextFor(driver, workspaceId);
  const fresh = classifyErrorOwner({ ...claim.facts, siteHosts: ctx.siteHosts, signatures: ctx.signatures });
  if (fresh.owner !== 'unknown') {
    return writeOutcome(driver, workspaceId, fingerprint, claim.claimId, 'discarded', answer, { reason: 'rule_now_fires', contradicts: fresh.owner }, undefined, shadow);
  }

  return writeOutcome(driver, workspaceId, fingerprint, claim.claimId, 'accepted', answer, {}, billed.scores, shadow);
}

/** At most this many calls per workspace, per sweep — the rate limit governs the steady state; this
 *  just bounds one sweep's own runtime against a workspace with hundreds of `unknown` issues. */
const MAX_CALLS_PER_SWEEP = 5;

/**
 * Every `unknown`, rule-placed issue in this workspace with no LIVE claim yet. `rule_id IS NULL AND
 * status <> 'ignored'` (fix round 1, finding 1) excludes an issue an owner rule already covers —
 * without it, up to `MAX_CALLS_PER_SWEEP` silenced, already-`ignored` issues (ordered newest first)
 * would take every slot on a noisy workspace, forever, and no other `unknown` issue would ever reach
 * Jev. This is belt-and-braces with `claimForJev`'s own `matchOwnerRule` re-check, kept for a rule
 * created AFTER an issue already exists (`error-ingest.ts`'s "seen again" path never re-applies
 * `rule_id`, so the column can lag a rule that would otherwise match today). The live-claim check is
 * the SAME staleness-aware predicate `claimForJev` re-checks per candidate (see `CLAIM_STALE_MINUTES`
 * above) — without it, a listing that only ever excluded ANY `jev_call` row, stale or not, would let
 * one crashed claim block its issue forever. A `resolved` issue is not asked about either (final
 * review, item 12): it is on nobody's list, so a paid call to place it buys nothing.
 */
async function jevCandidates(
  driver: PgDriver, workspaceId: string, at: string, onlyKinds: readonly string[] | null = null, stackless = false, limit = MAX_CALLS_PER_SWEEP,
): Promise<string[]> {
  const rows = await driver.query<{ fingerprint: string }>(
    `SELECT g.fingerprint FROM issue_groups g
       WHERE g.workspace_id = $1 AND g.owner = 'unknown' AND g.owner_source = 'rule'
         AND g.owner_reason IS DISTINCT FROM '${UNCONFIRMED_FILE}'
         AND g.merged_into IS NULL AND g.rule_id IS NULL AND g.status NOT IN ('ignored', 'resolved')
         -- CVL-779 item 3: a paused row is never asked again (a paid re-ask), and with the gate on only a proven kind is.
         AND g.owner_reason IS DISTINCT FROM 'jev_paused'
         AND ($4::text[] IS NULL OR g.kind = ANY($4::text[]))
         AND ($5::boolean IS NOT TRUE OR g.has_stack IS FALSE) -- CVL-846 S42: the shadow pass asks stackless ones only
         AND NOT EXISTS (
           SELECT 1 FROM issue_activity a
            WHERE a.workspace_id = g.workspace_id AND a.fingerprint = g.fingerprint AND a.kind = 'jev_call'
              AND (a.detail->>'outcome' NOT IN ('pending', 'failed') OR a.at >= $3::timestamptz - interval '${CLAIM_STALE_MINUTES} minutes')
         )
       ORDER BY g.last_seen DESC
       LIMIT $2`,
    [workspaceId, limit, at, onlyKinds === null ? null : [...onlyKinds], stackless],
  );
  return rows.map((r) => r.fingerprint);
}

// ------------------------------------------------------------------------ the bar per error kind ---

/**
 * CVL-779 item 3 (owner decision 30 Oct, CVL-620: "measure Jev precision per error kind from graded rows; below 95% (with a
 * minimum sample, state it), Jev stops placing that kind, and it shows as not placed yet until precision recovers").
 * Orch 3 Nov, the safe side: a kind places only once PROVEN on our own grades, at least JEV_KIND_MIN_GRADED graded in the
 * last JEV_KIND_WINDOW_DAYS, right at JEV_KIND_BAR or better; fewer grades prove nothing, so that kind does not place
 * either (measured 30 Oct: Jev right on 60 of 1,055 graded). While a kind does not place, its candidates are not asked,
 * and the open rows Jev already placed in it go back to unknown (owner_reason 'jev_paused'; Jev's answer kept in the
 * system's owner activity row); once it is proven they get Jev's answer back. A person's label (owner_source 'owner',
 * 'judged') and a resolved or joined row are never touched. Behind JEV_KIND_GATE_FLAG (default off): it rewrites stored
 * labels. Computed here, in the Jev pass, which already reads the graded predictions; nothing in a customer's request.
 */
export const JEV_KIND_GATE_FLAG = 'jev_kind_gate';
export const JEV_KIND_MIN_GRADED = 30;
export const JEV_KIND_BAR = 0.95;
export const JEV_KIND_WINDOW_DAYS = 90;
export const JEV_PAUSED = 'jev_paused';
const ERROR_KINDS = ['exception', 'resource', 'request'] as const;

export interface JevKindGate { kind: string; graded: number; right: number; placing: boolean }

/** Every error kind's graded Jev answers in the window, and whether it places. A kind with no grade does not place. */
export async function jevKindGates(driver: PgDriver, at: string): Promise<Map<string, JevKindGate>> {
  const rows = await driver.query<{ kind: string; graded: number; right: number }>(
    `SELECT g.kind, count(*)::int AS graded, count(*) FILTER (WHERE p.truth = p.predicted)::int AS right
       FROM error_owner_predictions p
       JOIN issue_groups g ON g.workspace_id = p.workspace_id AND g.fingerprint = p.fingerprint
      WHERE p.source = 'jev' AND p.truth IS NOT NULL
        -- CVL-846 S42: a person's grades only. Not the GDPR system actor's automatic ones, and not one with no grader.
        AND p.truth_by IS NOT NULL AND p.truth_by <> $2::uuid
        AND p.truth_at >= $1::timestamptz - interval '${JEV_KIND_WINDOW_DAYS} days' AND p.truth_at <= $1::timestamptz
      GROUP BY g.kind`,
    [at, GDPR_SYSTEM_ACTOR_ID],
  );
  const out = new Map<string, JevKindGate>();
  for (const kind of ERROR_KINDS) {
    const r = rows.find((x) => x.kind === kind);
    const graded = r?.graded ?? 0;
    const right = r?.right ?? 0;
    out.set(kind, { kind, graded, right, placing: graded >= JEV_KIND_MIN_GRADED && right / graded >= JEV_KIND_BAR });
  }
  return out;
}

/** This workspace's open Jev rows of a kind that does not place go back to unknown; a proven kind's get Jev's answer back. */
async function applyKindGates(driver: PgDriver, workspaceId: string, at: string, gates: Map<string, JevKindGate>): Promise<void> {
  const stopped = [...gates.values()].filter((g) => !g.placing).map((g) => g.kind);
  const placing = [...gates.values()].filter((g) => g.placing).map((g) => g.kind);
  if (stopped.length) {
    await driver.exec(
      `WITH p AS (SELECT fingerprint, owner, kind FROM issue_groups
                   WHERE workspace_id = $1 AND owner_source = 'jev' AND kind = ANY($2::text[]) AND merged_into IS NULL
                     AND status <> 'resolved'),
       u AS (UPDATE issue_groups g SET owner = 'unknown', owner_source = 'rule', owner_reason = '${JEV_PAUSED}'
               FROM p WHERE g.workspace_id = $1 AND g.fingerprint = p.fingerprint AND g.owner_source = 'jev'
             RETURNING p.fingerprint, p.owner, p.kind AS error_kind)
       INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
       SELECT $1, u.fingerprint, $3, 'system', 'owner', u.owner, 'unknown', jsonb_build_object('reason', '${JEV_PAUSED}', 'kind', u.error_kind)
         FROM u`,
      [workspaceId, stopped, at],
    );
  }
  if (placing.length) {
    await driver.exec(
      `WITH r AS (SELECT g.fingerprint,
                         (SELECT a.from_value FROM issue_activity a
                           WHERE a.workspace_id = g.workspace_id AND a.fingerprint = g.fingerprint AND a.kind = 'owner'
                             AND a.detail->>'reason' = '${JEV_PAUSED}' ORDER BY a.at DESC LIMIT 1) AS was
                    FROM issue_groups g
                   WHERE g.workspace_id = $1 AND g.owner = 'unknown' AND g.owner_source = 'rule' AND g.owner_reason = '${JEV_PAUSED}'
                     AND g.kind = ANY($2::text[]) AND g.merged_into IS NULL AND g.status <> 'resolved'),
       u AS (UPDATE issue_groups g SET owner = r.was, owner_source = 'jev', owner_reason = 'jev'
               FROM r WHERE g.workspace_id = $1 AND g.fingerprint = r.fingerprint AND r.was IS NOT NULL
                 AND g.owner_reason = '${JEV_PAUSED}' AND g.owner_source = 'rule' AND g.owner = 'unknown'
             RETURNING r.fingerprint, r.was)
       INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
       SELECT $1, u.fingerprint, $3, 'system', 'owner', 'unknown', u.was, jsonb_build_object('reason', 'jev_restored')
         FROM u`,
      [workspaceId, placing, at],
    );
  }
}

/**
 * Every candidate in this workspace, claimed and asked one at a time (fix round 2). Stops the
 * REST of this workspace's candidates the moment one claim reports the advisory lock busy (another
 * sweep is already working this same workspace) — a missed sweep is free; a queued one is not.
 * Nothing here spans a call to Jev with an open transaction; see the file header for why.
 */
export async function sweepJev(driver: PgDriver, workspaceId: string, deps: JevOwnerDeps = {}): Promise<JevOutcome[]> {
  if (killswitchOn(deps.env ?? process.env)) return [];
  const at = nowOf(deps);
  let onlyKinds: string[] | null = null;
  let gates: Map<string, JevKindGate> | null = null;
  if (await isFlagOn(driver, JEV_KIND_GATE_FLAG)) {
    gates = await jevKindGates(driver, at);
    await applyKindGates(driver, workspaceId, at, gates);
    onlyKinds = [...gates.values()].filter((g) => g.placing).map((g) => g.kind);
  } else {
    // Review of #2207 (MEDIUM): the switch off is the rollback. Every paused row gets Jev's answer back.
    await applyKindGates(driver, workspaceId, at, new Map(ERROR_KINDS.map((kind) => [kind, { kind, graded: 0, right: 0, placing: true }])));
  }
  const candidates = await jevCandidates(driver, workspaceId, at, onlyKinds);
  const outcomes: JevOutcome[] = [];
  for (const fingerprint of candidates) {
    // eslint-disable-next-line no-await-in-loop -- bounded by MAX_CALLS_PER_SWEEP; each guard must
    // re-read state left by the previous iteration (a freshly-open breaker, a spent rate limit).
    const outcome = await maybeAskJev(driver, workspaceId, fingerprint, deps);
    outcomes.push(outcome);
    if (outcome === 'skip:workspace_busy') break;
  }
  // CVL-846 S42 (owner 8 Nov): while "exception" does not place, Jev still answers new stackless exceptions, kept as
  // predictions only (nothing placed or shown), until JEV_SHADOW_WAITING_MAX wait ungraded for a person to grade blind.
  if (gates && !gates.get('exception')?.placing && outcomes.at(-1) !== 'skip:workspace_busy') {
    const room = JEV_SHADOW_WAITING_MAX - (await shadowWaiting(driver));
    for (const fingerprint of room > 0 ? await jevCandidates(driver, workspaceId, at, ['exception'], true, Math.min(room, MAX_CALLS_PER_SWEEP)) : []) {
      // eslint-disable-next-line no-await-in-loop -- bounded as above
      const outcome = await maybeAskJev(driver, workspaceId, fingerprint, { ...deps, shadow: true });
      outcomes.push(outcome);
      if (outcome === 'skip:workspace_busy') break;
    }
  }
  return outcomes;
}

/** CVL-846 S42: the shadow pass stops once this many stackless exception guesses wait for a person's grade. */
export const JEV_SHADOW_WAITING_MAX = 30;

/** Jev's ungraded guesses on stackless exceptions, every site together (the gate is global too). */
async function shadowWaiting(driver: PgDriver): Promise<number> {
  const [r] = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM error_owner_predictions p
       JOIN issue_groups g ON g.workspace_id = p.workspace_id AND g.fingerprint = p.fingerprint
      WHERE p.source = 'jev' AND p.truth IS NULL AND g.kind = 'exception' AND g.has_stack IS FALSE`,
  );
  return r?.n ?? 0;
}

// --------------------------------------------------------------------------------- ground truth ---

export interface JevAgreement { agree: number; total: number }

/**
 * Jev's measured accuracy against real owner answers (§4.6) — "a number the system reports about
 * itself", not a customer-facing statistic: the 65-error corpus (§1.3) is a test fixture, and this
 * loop is what is allowed to replace it once it has produced real data. `error-owner-jev.test.ts`
 * pins that no `apps/web` or `Home Page/site` file ever references this.
 */
export async function jevAgreement(driver: PgDriver): Promise<JevAgreement> {
  const rows = await driver.query<{ predicted: string; truth: string }>(
    `SELECT predicted, truth FROM error_owner_predictions WHERE source = 'jev' AND truth IS NOT NULL`,
  );
  return { agree: rows.filter((r) => r.predicted === r.truth).length, total: rows.length };
}
