/**
 * ERROR STATE CHANGES, THROUGH THE WORKSPACE'S EXISTING DESTINATIONS
 * (docs/design/errors-room-2026-09-25.md §12, Q7; Task 13, plan correction C5).
 *
 * Nothing sent a finding to a Destination on its own before this: the rule (`routeFinding`), the
 * delivery (`deliverToDestination`) and the no-double-send index (0134) existed, and only a person
 * pressing "Send test" or "Send this somewhere" ever reached them. This is the producer, run by the
 * 5-minute watch sweep (scripts/watch-sweep.ts) — not a new notification surface, and not a new rule:
 * every change becomes a finding shaped like an `insights` row's (`stable_key`, `severity`, `status`)
 * and goes through the same rule, the same one toggle, the same daily ceiling and the same log.
 *
 * WHAT IS NEWS (§12, §4.1):
 *   - "Your code": new, escalating, came back — high impact (`broken`, so both settings pass it).
 *   - Everything adds: stayed fixed (`win`), and the same three for "Apps & plugins you added" (`info`).
 *   - Never: a set-aside owner (ours / browser / network), `unknown`, `platform`, an issue the owner set
 *     aside (`ignored`), an own visit ('own:', Ruling R1). Not a skipped row either — the log is where an
 *     owner asks "why did I not hear about this?", and noise set aside is not a question they asked.
 *   The owner and status are read off the issue AS IT IS NOW, not as the change saw it: an owner who
 *   corrected "yours" to "browser" a minute ago has already answered.
 *
 * EVERY CHANGE IS AN ACTIVITY ROW, AND THE ROW IS THE EPISODE (fix round 1, controller ruling). The
 * lifecycle sweep, the fix verdict and ingest each write an `issue_activity` system state row for every
 * move, in the move's own transaction; this reads those rows and nothing held in memory. The key is
 * `error:<fingerprint>:<state>:<row id>`, so one move is one message on each destination — the 0134
 * index still refuses a second — while a SECOND escalation, a second came-back (a second fix that did
 * not hold) or a return from being set aside is a new row and a new message. A flap is two moves, and
 * two messages: the lifecycle only escalates past the issue's own ceiling, and each time it does is
 * news.
 *
 * CLAIM → DELIVER → SETTLE (migration 0176). A sweep claims its rows with a lease (`notify_claimed_at`,
 * taken with `FOR UPDATE SKIP LOCKED`), so an overlapping sweep never sends one row twice and a sweep
 * that died mid-send gives the row back when the lease runs out. A row is settled (`notified_at`) when
 * no destination FAILED: a destination the rule declined — switched off, not on its plan, the toggle,
 * the ceiling — is settled too, by its own sentence in the log. On a failure only the destinations that
 * have not settled are tried again, next sweep, and after `MAX_NOTIFY_ATTEMPTS` sweeps the row is given
 * up on and the log says so.
 */
import { botOnlyGroupSql } from '../../../packages/db/src/error-bots.ts';
import { moneyVisitsSql } from '../../../packages/db/src/error-lane.ts';
import { isSetAside, type ErrorKind, type ErrorOwner } from '../../../packages/db/src/error-owner.ts';
import { deliverToDestination, type Transports } from '../../../packages/db/src/destination-deliver.ts';
import { buildFindingPayload } from '../../../packages/db/src/destination-payload.ts';
import { STATE_WORD } from '../../../packages/db/src/destination-log.ts';
import { routeFinding, webhookAccess, type RuleFinding } from '../../../packages/db/src/destination-rules.ts';
import {
  countDeliveredToday,
  listDestinations,
  type DestinationRow,
  type DestinationStore,
} from '../../../packages/db/src/destination-store.ts';
import { getWorkspacePlan } from '../../../packages/db/src/workspace-plan.ts';
import type { EnvMap } from './config.ts';
import type { PgDriver } from './connections-store.ts';
import { createTransports } from './destination-transports.ts';
import { destinationEmailSender } from './destination-email-sender.ts';

export interface ErrorNotifyDeps {
  transports: Transports;
  /** Origin of the dashboard, for the link in the message. `null` sends no link rather than a guess. */
  appBaseUrl: string | null;
}

/** Sweeps in which a destination failed to take a row, before it is given up on. */
export const MAX_NOTIFY_ATTEMPTS = 5;
/** How long a claim holds. A sweep takes seconds; Railway never starts one while the last still runs. */
const CLAIM_LEASE = '15 minutes';
/** Rows one sweep takes, oldest first; the rest wait for the next. */
const CLAIM_BATCH = 100;

/**
 * CVL-388 S21 — THE ALERT BUDGET (errors-seer.md item 10; owner grill Q25b): no per-error pings. Only two
 * changes are worth an instant message: an error that CAME BACK after it was fixed, and a NEW error in the
 * owner's own code on a money page that at least MONEY_VISITS_FLOOR visits hit. Everything else — getting worse,
 * stayed fixed, a new error elsewhere — waits for the weekly "top 3 to fix" (the Monday report) and the room.
 */
export const MONEY_VISITS_FLOOR = 5;
/** How long a new error of the owner's own may wait to reach the floor; "new" is its first 7 days. */
export const NEW_WAIT_DAYS = 7;
const inNewWait = (row: { at: Date | string }): boolean => Date.now() - new Date(row.at).getTime() < NEW_WAIT_DAYS * 86_400_000;
/** `afterFlood` (CVL_ERRORS_HOME_VISIT on): bots may have escalated the group, so an escalating one still waits (review of #1897). */
const waitsForMoneyVisits = (to: string, issue: { owner: string; status: string }, row: { at: Date | string }, afterFlood: boolean): boolean =>
  to === 'new' && issue.owner === 'yours' && (issue.status === 'new' || (afterFlood && issue.status === 'escalating')) && inNewWait(row);

/**
 * The finding one change makes, or null when it is not news — spec §4.1's "Notifies" column, a line
 * per row. `episode` is the activity row's id; `issue` is the issue as it is now.
 */
export function errorFinding(
  change: { fingerprint: string; to: string; episode: string },
  issue: { owner: string; status: string; money_visits?: number | null },
): RuleFinding | null {
  if (change.fingerprint.startsWith('own:')) return null;
  // Set aside never notifies: an owner in ours / browser / network, or status `ignored`. BOTH, never
  // status alone — Jev placing an issue with the browser changes only its owner; its status stays `new`.
  if (isSetAside(issue.owner as ErrorOwner) || issue.status === 'ignored') return null;
  // "We don't know whose code this is" (§4.3), and the platform's own code: never.
  if (issue.owner === 'unknown' || issue.owner === 'platform') return null;
  const cameBack = change.to === 'regressed';
  const newOnMoneyPage = change.to === 'new' && issue.owner === 'yours' && (issue.money_visits ?? 0) >= MONEY_VISITS_FLOOR;
  if (!cameBack && !newOnMoneyPage) return null;
  return {
    stableKey: `error:${change.fingerprint}:${change.to}:${change.episode}`,
    // "Your code" is high impact; "Apps & plugins you added" reach "everything" only.
    severity: issue.owner === 'yours' ? 'broken' : 'info',
    // "Came back" is the one return this contract has a word for — whatever it came back from.
    status: change.to === 'regressed' ? 'regressed' : 'open',
  };
}

/* ------------------------------------------------------------------------- *
 * the words
 * ------------------------------------------------------------------------- */

/** The room's own names for the states (§7.1), so the message and the room say the same thing.
 *  Kept in destination-log.ts, which joins them back onto the Destinations log's titles. */

const WHOSE: Readonly<Record<string, string>> = {
  yours: 'It is in your code — a file you can change.',
  apps: 'It comes from an app or plugin you added, not from your own code.',
};
/**
 * Final review, item 7: an owner Jev placed is modelled, and a message outside the room is still never
 * a fact — it says "Our estimate" and is said as an estimate (constraints.md; the classifier's name and
 * method never leave the server, owner ruling 2026-10-14). Jev never places
 * `yours` (`JEV_ANSWERS`), so there is no sentence for it: none is better than a stated guess.
 */
const JEV_WHOSE: Readonly<Record<string, string>> = {
  apps: 'Our estimate: it comes from an app or plugin you added, not from your own code.',
};

/** What happened, in one sentence, and whose it is. No number: the row carries none we could stand behind. */
export function bodyFor(from: string | null, to: string, owner: string, ownerSource: string): string {
  const what =
    to === 'new'
      ? from === 'ignored'
        ? 'You set this error aside until something happened. It has, so it is back on your list.'
        : 'This error has not been seen on the site before.'
      : to === 'escalating'
        ? 'This error is happening far more often than it usually does.'
        : to === 'regressed'
          ? 'This error was marked fixed, and it has been seen again since.'
          // Page loads, not people — what the close counts (error-verdict-store.ts; final review, item 14).
          : 'This error was marked fixed. Since then, the pages it was on have been loaded enough times that it would have shown up again at its old rate — and it has not.';
  return `${what} ${(ownerSource === 'jev' ? JEV_WHOSE : WHOSE)[owner] ?? ''}`.trim();
}

/* ------------------------------------------------------------------------- *
 * the rows
 * ------------------------------------------------------------------------- */

interface ClaimedRow {
  id: string;
  fingerprint: string;
  from_value: string | null;
  to_value: string;
  detail: unknown;
  at: Date | string;
  notify_attempts: number;
}

interface IssueRow {
  fingerprint: string;
  title: string;
  owner: ErrorOwner;
  owner_source: string;
  status: string;
  kind: ErrorKind;
  first_seen: Date | string;
  last_seen: Date | string;
  /** Visits it hit on a money page (error-lane.ts moneyVisitsSql): the budget's "new" test. */
  money_visits: number;
}

const iso = (value: Date | string): string => new Date(value).toISOString();

/**
 * The state a row moved the issue to, as a message names it: the verdict's close is `resolved` with
 * `detail.verdict = 'stayed_fixed'` (error-verdict-store.ts); any other `resolved` is not news.
 */
function stateOf(row: ClaimedRow): string {
  if (row.to_value !== 'resolved') return row.to_value;
  const detail = row.detail !== null && typeof row.detail === 'object' ? (row.detail as Record<string, unknown>) : {};
  return detail.verdict === 'stayed_fixed' ? 'stayed_fixed' : 'resolved';
}

/**
 * CVL-516 (owner 2026-10-31): a change only likely bots have seen waits NEW_WAIT_DAYS, on its age alone, for a person to
 * see it: a new error of the owner's own (even after a bot flood escalated the group) and a came-back. A person in time
 * and it goes the sweep it would have gone anyway, once; if none comes it settles unsent. What would never be news, a
 * person or not, does not wait.
 */
function waitsForAPerson(row: ClaimedRow, to: string, issue: IssueRow, botOnly: boolean | undefined): boolean {
  return botOnly === true && inNewWait(row)
    && errorFinding({ fingerprint: row.fingerprint, to, episode: row.id }, { ...issue, money_visits: MONEY_VISITS_FLOOR }) !== null;
}

/** This workspace's unsettled system state rows whose claim is free or has run out — claimed, atomically. */
async function claimRows(store: DestinationStore, workspaceId: string): Promise<ClaimedRow[]> {
  const rows = await store.query<ClaimedRow>(
    `update issue_activity a set notify_claimed_at = now()
      where a.id in (
        select id from issue_activity
         where workspace_id = $1 and notified_at is null and kind = 'state' and actor = 'system'
           and (notify_claimed_at is null or notify_claimed_at < now() - interval '${CLAIM_LEASE}')
         -- CVL-462 row 26 (CON-466): rows never claimed first, then released ones, longest-released first. Ordered by
         -- \`at\` alone, 100+ rows waiting for the money-page floor kept the oldest \`at\` and filled every batch.
         order by notify_claimed_at nulls first, at, id
         limit ${CLAIM_BATCH}
         for update skip locked)
      returning a.id, a.fingerprint, a.from_value, a.to_value, a.detail, a.at, a.notify_attempts`,
    [workspaceId],
  );
  return rows.sort((a, b) => iso(a.at).localeCompare(iso(b.at)) || a.id.localeCompare(b.id));
}

/** The destinations that already have a settled answer for this key — delivered, or declined by the rule. */
async function settledFor(store: DestinationStore, workspaceId: string, stableKey: string): Promise<Set<string>> {
  const rows = await store.query<{ destination_id: string }>(
    `select distinct destination_id from destination_deliveries
      where workspace_id = $1 and stable_key = $2 and reason = 'finding' and outcome <> 'failed'`,
    [workspaceId, stableKey],
  );
  return new Set(rows.map((r) => r.destination_id));
}

/** Settled, or back for the next sweep with one more attempt counted — or, at the cap, given up. */
async function settle(store: DestinationStore, row: ClaimedRow, failed: boolean, key: string): Promise<void> {
  if (!failed) {
    await store.exec(`update issue_activity set notified_at = now(), notify_claimed_at = null where id = $1`, [row.id]);
    return;
  }
  const attempts = row.notify_attempts + 1;
  const giveUp = attempts >= MAX_NOTIFY_ATTEMPTS;
  await store.exec(
    `update issue_activity set notify_attempts = $2, notify_claimed_at = null,
       notified_at = case when $3::boolean then now() else null end
     where id = $1`,
    [row.id, attempts, giveUp],
  );
  if (giveUp) console.error(`error notify: gave up on ${key} after ${attempts} sweeps with a destination failing`);
}

/* ------------------------------------------------------------------------- *
 * the producer
 * ------------------------------------------------------------------------- */

export interface NotifyTally { delivered: number; skipped: number; failed: number }

/**
 * Claim this workspace's unsettled state rows, send each that is news to every destination that has not
 * settled it, and settle or release each row. Returns what the log now says. One row's failure is logged
 * and counted against it; the rows after it still go.
 */
export async function notifyErrorChanges(
  store: DestinationStore,
  ws: { id: string; name: string | null },
  deps: ErrorNotifyDeps,
): Promise<NotifyTally> {
  const tally: NotifyTally = { delivered: 0, skipped: 0, failed: 0 };
  const rows = await claimRows(store, ws.id);
  if (rows.length === 0) return tally;

  const destinations = await listDestinations(store, ws.id);
  const issues = new Map<string, IssueRow>();
  /** CVL-516 (flag on): no person has seen this change since it happened (error-bots.ts), so it is not news yet. */
  const botOnlyRows = new Map<string, boolean>();
  let planAllowsWebhook = false;
  if (destinations.length > 0) {
    // CVL-516 (owner 2026-10-31, CVL_ERRORS_HOME_VISIT): a change only likely bots have seen is not announced, and the
    // budget's money-page floor counts people's visits only. Off, both are empty: the old statement.
    const flagOn = botOnlyGroupSql('g') !== '';
    const notBotEvent = flagOn
      ? ' and not exists (select 1 from sessions bs where bs.workspace_id = e.workspace_id and bs.session_id = e.session_id and bs.likely_bot)' : '';
    const found = await store.query<IssueRow>(
      `select g.fingerprint, g.title, g.owner, g.owner_source, g.status, g.kind, g.first_seen, g.last_seen,
              -- Only where the budget reads it (a NEW error in the owner's own code), and only over the error's first
              -- NEW_WAIT_DAYS: a came-back alert never needs it, and an old busy group cost ~300 ms unbounded (Pane 4,
              -- PRE-PASS #1072, measured on prod).
              case when g.owner = 'yours' and g.fingerprint = any($3::text[])
                then ${moneyVisitsSql('g.fingerprint', ` and e.occurred_at < g.first_seen + interval '${NEW_WAIT_DAYS} days'${notBotEvent}`)}
                else 0 end as money_visits
         from issue_groups g
        where g.workspace_id = $1 and g.fingerprint = any($2::text[]) and g.merged_into is null`,
      [ws.id, [...new Set(rows.map((r) => r.fingerprint))], [...new Set(rows.filter((r) => r.to_value === 'new').map((r) => r.fingerprint))]],
    );
    for (const issue of found) issues.set(issue.fingerprint, issue);
    if (flagOn) {
      // Per row (Orch ruling of #1897 review): the change's own episode, from its row's time less ingest's 5-minute clamp.
      // A fix verdict's row is written at the sweep's time, up to a day after the events that brought the error back (a
      // merge-marked fix holds a came-back as "seen after the merge"), so its episode starts at the fix marker (review
      // of #1897 r2). Ingest rows carry no markedAt: their `at` is the event's own time.
      const seen = await store.query<{ id: string; bot_only: boolean }>(
        `select a.id, ${botOnlyGroupSql('g', `coalesce((a.detail->>'markedAt')::timestamptz, a.at) - interval '5 minutes'`)} as bot_only
           from issue_activity a join issue_groups g on g.workspace_id = a.workspace_id and g.fingerprint = a.fingerprint
          where a.workspace_id = $1 and a.id = any($2::uuid[]) and g.merged_into is null`, [ws.id, rows.map((r) => r.id)]);
      for (const r of seen) botOnlyRows.set(r.id, r.bot_only);
    }
    planAllowsWebhook = webhookAccess(await getWorkspacePlan(store, ws.id)).allowed;
  }

  for (const row of rows) {
    const to = stateOf(row);
    const issue = issues.get(row.fingerprint);
    // CVL-516: a change only bots have seen is not news; a new one or a came-back waits (below) for a person to see it.
    const botOnly = botOnlyRows.get(row.id);
    const finding = issue === undefined || botOnly ? null : errorFinding({ fingerprint: row.fingerprint, to, episode: row.id }, issue);
    let failed = false;
    try {
      if (issue !== undefined && finding !== null) {
        failed = await sendRow(store, ws, deps, destinations, planAllowsWebhook, row, to, issue, finding, tally);
      }
    } catch (error) {
      failed = true;
      console.error(`error notify: ${ws.id} ${row.id} failed:`, (error as Error).message);
    }
    // A new error of the owner's own that has not reached the money-page floor YET stays pending (claim released)
    // for NEW_WAIT_DAYS, so it is sent the sweep it gets there — not settled unsent at first sight.
    if (finding === null && issue !== undefined && (waitsForMoneyVisits(to, issue, row, botOnly !== undefined) || waitsForAPerson(row, to, issue, botOnly))) {
      try {
        // Released as a claim already past its lease: free for the next sweep, and marked, so the claim above takes
        // rows never looked at before it (CON-466).
        await store.exec(
          `update issue_activity set notify_claimed_at = now() - interval '${CLAIM_LEASE}' - interval '1 second' where id = $1`,
          [row.id],
        );
      } catch (error) {
        console.error(`error notify: ${ws.id} ${row.id} could not be released:`, (error as Error).message);
      }
      continue;
    }
    try {
      await settle(store, row, failed, finding?.stableKey ?? row.id);
    } catch (error) {
      // Left claimed: its lease runs out and a later sweep takes it again.
      console.error(`error notify: ${ws.id} ${row.id} could not be settled:`, (error as Error).message);
    }
  }
  return tally;
}

/** One row to every destination that has not settled it. True when any destination failed. */
async function sendRow(
  store: DestinationStore,
  ws: { id: string; name: string | null },
  deps: ErrorNotifyDeps,
  destinations: readonly DestinationRow[],
  planAllowsWebhook: boolean,
  row: ClaimedRow,
  to: string,
  issue: IssueRow,
  finding: RuleFinding,
  tally: NotifyTally,
): Promise<boolean> {
  const settled = await settledFor(store, ws.id, finding.stableKey);
  let failed = false;
  for (const d of destinations) {
    if (settled.has(d.id)) continue;
    const verdict = routeFinding(
      finding,
      { id: d.id, kind: d.kind, label: d.label, enabled: d.enabled, severityThreshold: d.severity_threshold },
      // Never delivered here: a delivery is a settled answer, and settled destinations were skipped.
      { alreadyDelivered: false, deliveredToday: await countDeliveredToday(store, d.id), planAllowsWebhook },
    );
    const payload = buildFindingPayload(
      {
        id: issue.fingerprint,
        workspace_id: ws.id,
        stable_key: finding.stableKey,
        rule_id: `error.${to}`,
        surface: 'errors',
        severity: finding.severity,
        title: `${STATE_WORD[to]}: ${issue.title}`,
        body: bodyFor(row.from_value, to, issue.owner, issue.owner_source),
        fix: null,
        subject_kind: issue.kind,
        subject: issue.fingerprint,
        evidence: [],
        evidence_class: null,
        metric_name: null,
        metric_value: null,
        denominator: null,
        rate: null,
        confidence: null,
        impact_sessions: null,
        impact_value: null,
        impact_note: null,
        below_floor: null,
        // How big the fix is, nobody has said — and a guess would be a number we invented.
        effort: 'unknown',
        status: to,
        first_seen_at: iso(issue.first_seen),
        last_seen_at: iso(issue.last_seen),
      },
      {
        workspaceName: ws.name,
        appBaseUrl: deps.appBaseUrl,
        deliveryId: crypto.randomUUID(),
        sentAt: new Date().toISOString(),
        reason: 'finding',
        currency: null,
      },
    );
    const result = await deliverToDestination(store, {
      destination: d,
      payload,
      transports: deps.transports,
      verdict,
      reason: 'finding',
      findingId: null,
      stableKey: finding.stableKey,
    });
    tally[result.outcome] += 1;
    if (result.outcome === 'failed') failed = true;
  }
  return failed;
}

/**
 * What the watch sweep needs to send: the four transports over this process's environment. On Railway
 * the watch-sweep job carries `CVL_TELEGRAM_BOT_TOKEN`; a webhook needs nothing; Slack has no credential
 * and email needs `RESEND_API_KEY` (else it logs its own honest failure). The link needs
 * `CONVERTLYFT_APP_URL` (the digest's name for the dashboard origin); without it the message has none.
 */
export function sweepNotifyDeps(store: PgDriver, env: EnvMap): ErrorNotifyDeps {
  const appBaseUrl = env.CONVERTLYFT_APP_URL?.trim() || null;
  return { appBaseUrl, transports: createTransports({ store, env, fetchImpl: fetch, appBaseUrl, sendEmail: destinationEmailSender(env) }) };
}
