/**
 * THE WATCHER'S SWEEP (§8) — the thing that replaces the nightly digest.
 *
 *   node --import tsx scripts/watch-sweep.ts            # sweep every workspace
 *   node --import tsx scripts/watch-sweep.ts --dry-run  # evaluate, write nothing
 *
 * The owner asked for live rather than nightly: "I dont want Nighlty Digest!!
 * I want it live, and running". A digest arriving at 06:00 about yesterday
 * cannot answer "what just broke", and that is the question worth opening the
 * product for.
 *
 * IT PAYS NO MODEL. Every rule in `watch-rules.ts` is arithmetic, so this can
 * run every couple of minutes for the price of a few queries. Running the
 * EXISTING nightly batch that often would cost roughly £216 a month across
 * [removed when published: a note that named a real site or a private business detail]
 * every run whether or not anything happened. Here the model is paid later and
 * only for trips that actually fired — cost scales with findings rather than
 * with time.
 *
 * IT IS IDEMPOTENT, and that is what makes the cadence safe: `watch_trips` is
 * unique on (workspace, trip_key) while uncleared, so a form broken since
 * Tuesday is one row seen many times rather than a row every sweep. A trip that
 * stops firing is CLEARED, so the same thing can legitimately alarm again when
 * it comes back — without that, a form fixed on Monday could never trip when it
 * breaks again on Friday.
 *
 * WHAT IT SENDS IS THE TRIGGER'S OWN WORDS, never a conclusion about the site.
 * Turning a trip into advice is the assistant's job, under `voice.md`, with the
 * readings in front of it. A cron with no readings and no model must not be the
 * thing that tells an owner what their numbers mean.
 */
import { openDriver, type PgDriver } from '@convertlyft/db';
import type { StateChange } from '../packages/db/src/error-lifecycle';
import { FILE_CHECK_RUN_MS, rotate, sweepErrorLifecycle } from '../packages/db/src/error-lifecycle-store';
import { quietCloses } from '../packages/db/src/error-quiet-close';
import { sweepJev } from '../apps/connect-server/lib/error-owner-jev';
import { notifyErrorChanges, sweepNotifyDeps } from '../apps/connect-server/lib/error-notify';
import { sweepNotifications } from '../apps/connect-server/lib/notify-sweep';
import { evaluate, tripKey } from '../packages/db/src/watch-rules';
import { SPEED_ROLLUP_SQL } from '../packages/db/src/watch-speed-rollup';
import { phaseTimer, recordJobRun } from '../packages/db/src/job-runs';
import { afterProducer } from '../packages/db/src/todos';
import { sendToWorkspaceChats } from '../packages/db/src/workspace-telegram';
import { recordFire } from '../packages/db/src/ops-alerter-checks';
import {
  activeWorkspaces,
  clearMissing,
  gather,
  recordTrips,
  unreadFailures,
} from '../packages/db/src/watch-store';
import { sendUrgentNotices } from '../packages/db/src/urgent-notices';
import { getEmailProvider } from '../packages/db/src/digest-email-provider';
import { appOrigin } from '../packages/db/src/digest-email-send';
import type { UnreadPart } from '../packages/db/src/watch-store';

const dryRun = process.argv.includes('--dry-run');

/** Host and database only — the URL carries a password and this line is a log,
 *  the same reasoning `rank-cron.ts` gives for its own label. */
function databaseLabel(): string {
  try {
    const parsed = new URL(process.env.DATABASE_URL ?? '');
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return 'DATABASE_URL is set but is not a URL we can read';
  }
}

/**
 * CVL-388 S23: the urgent alert's channels. Email to the people with Urgent alerts on, and the site's
 * own linked Telegram chats (incident 2026-10-16: never a fixed chat id), under ONE budget of 2 per
 * site per 24 hours (packages/db/src/urgent-notices.ts). This replaced the push of every trip to
 * Telegram, which had no budget.
 *
 * NOTIFICATION IS BEST-EFFORT AND NEVER FATAL: a Telegram or email outage must not stop the sweep
 * recording what it saw. The trip and the to-do are the durable part.
 */
function urgentDeps(db: PgDriver) {
  const provider = getEmailProvider();
  return {
    origin: appOrigin(),
    sendEmail: (m: Parameters<typeof provider.send>[0]) => provider.send(m),
    hasTelegram: async (ws: string) =>
      ((await db.query<{ n: number }>('select count(*)::int n from telegram_links where workspace_id = $1', [ws]))[0]?.n ?? 0) > 0,
    sendTelegram: async (ws: string, text: string) => {
      const sent = await sendToWorkspaceChats(db, ws, text, { token: process.env.CVL_TELEGRAM_BOT_TOKEN });
      // Spine PR4 (0342): the send is one ops_alert_fires row. Workspace id only (R21): the text stays in the chat.
      if (sent) {
        await recordFire(db, new Date(), 'watch_sweep', 'event', `Urgent alert sent to workspace ${ws}.`, 'sent', null, null)
          .catch((error: unknown) => console.error(`watch-sweep: fire not recorded: ${String(error).slice(0, 200)}`));
      }
      return sent;
    },
  };
}

/**
 * CVL-582 S8 follow-up: where a pass's time goes, summed over the sites, in the job marker (counts.phase_ms). A pass
 * took 19 s at the median and 40 s at p95 on 11–12 Nov (job_runs duration_ms, 289 passes); on 1 Nov about 8 s of a
 * 93 s pass was inside the database's statements (pg_stat_statements). This names the phase the rest is in. `boot` is
 * the process's age when main() starts.
 */
const phases = phaseTimer();

async function sweepWorkspace(
  db: PgDriver,
  ws: { id: string; name: string },
  fileChecks: AbortSignal,
): Promise<{ trips: number; changes: StateChange[]; unreadParts?: string[]; waitingParts?: string[] }> {
  // THE ERRORS ROOM'S LIFECYCLE (spec §7.1–7.2), FIRST AND IN ITS OWN TRY: new → ongoing after 7
  // days, escalation, set-aside issues coming back. A failure here must not cost the workspace its
  // trips, nor a trip failure its lifecycle. It writes, so a dry run skips it. Each change is also an
  // activity row, which the notifier below sends (Task 13); the list is handed back for the log line.
  let changes: StateChange[] = [];
  if (!dryRun) {
    try {
      changes = await sweepErrorLifecycle(db, ws.id, new Date(), { signal: fileChecks });
    } catch (error) {
      console.error(`watch-sweep: ${ws.id} error lifecycle failed:`, (error as Error).message);
    }
    phases.lap('lifecycle');
    // CVL-388 S20-4: quiet errors close on exposure (error-quiet-close.ts), once a night: the first tick of the 02:00
    // [removed when published: a note that named a real site or a private business detail]
    // Pane 4, PRE-PASS #1071). ponytail: a tick that misses 02:00–02:04 skips that night; a last-run mark if it matters.
    const t = new Date();
    if (t.getUTCHours() === 2 && t.getUTCMinutes() < 5) {
      try {
        const quiet = await quietCloses(db, ws.id, t);
        if (quiet.closed > 0) console.log(`watch-sweep: ${ws.id} quiet errors closed ${quiet.closed} (too few visits to tell: ${quiet.tooFew})`);
      } catch (error) {
        console.error(`watch-sweep: ${ws.id} quiet close failed:`, (error as Error).message);
      }
    }
    phases.lap('quiet_close');
    // Jev on the residual (docs/design/errors-room-2026-09-25.md §4.4, Task 12) — its own try/catch,
    // same reasoning as lifecycle above: a vendor having a bad minute must not cost the workspace its
    // trips, and a trip failure must not cost an `unknown` issue its one shot at a second opinion.
    try {
      const jevOutcomes = await sweepJev(db, ws.id);
      const accepted = jevOutcomes.filter((o) => o === 'accepted').length;
      if (jevOutcomes.length > 0) console.log(`watch-sweep: ${ws.id} jev ${accepted}/${jevOutcomes.length} accepted`);
    } catch (error) {
      console.error(`watch-sweep: ${ws.id} jev failed:`, (error as Error).message);
    }
    phases.lap('jev');
    // THE CHANGES, THROUGH THE WORKSPACE'S DESTINATIONS (spec §12, Task 13) — its own try, after the
    // lifecycle and BEFORE the trips, so a trip failure below never costs a change its message. Every
    // change is read off the activity row its writer committed (lifecycle, verdict, ingest), and one a
    // destination failed to take is still there for the next sweep.
    try {
      const sent = await notifyErrorChanges(db, ws, sweepNotifyDeps(db, process.env));
      if (sent.delivered + sent.failed > 0) {
        console.log(`watch-sweep: ${ws.id} error notifications ${sent.delivered} delivered, ${sent.failed} failed`);
      }
    } catch (error) {
      console.error(`watch-sweep: ${ws.id} error notifications failed:`, (error as Error).message);
    }
    phases.lap('error_notify');
  }

  // A read that fails stands in as empty and is reported; its rule's open trips are kept, not cleared,
  // and the parts come back so main() still counts the workspace as failed: the job marker stays honest.
  const unread: UnreadPart[] = [];
  const input = await gather(db, ws.id, (u) => {
    unread.push(u);
    console.error(`watch-sweep: ${ws.id} ${u.part} unread:`, u.message);
  }, { writeBaselines: !dryRun, speedFromRollup: SPEED_ROLLUP_SQL });
  phases.lap('gather');
  const keepKinds = unread.flatMap((u) => u.kinds);
  const trips = evaluate(input).map((t) => ({ ...t, key: tripKey(ws.id, t) }));

  if (dryRun) {
    for (const t of trips) console.log(`  would trip [${t.kind}] ${t.what}`);
    return { trips: trips.length, changes };
  }

  await recordTrips(db, ws.id, trips);
  // CLEARED BEFORE NOTIFYING, so a thing that stopped firing this sweep is not
  // announced as if it were still happening.
  await clearMissing(db, ws.id, trips.map((t) => t.key), keepKinds);
  phases.lap('trips');

  // CVL-711: each part with why it went unread, so the job marker carries the error (it was only in the logs). A part
  // [removed when published: a note that named a real site or a private business detail]
  const unreadParts = unreadFailures(unread);
  const waitingParts = unread.filter((u) => u.waiting).map((u) => u.part);
  return { trips: trips.length, changes, unreadParts, waitingParts };
}

async function main(): Promise<void> {
  if (!process.env.DATABASE_URL?.trim()) throw new Error('watch-sweep: DATABASE_URL is not set');
  console.log(`watch-sweep: ${databaseLabel()}${dryRun ? ' (dry run)' : ''}`);
  phases.ms.boot = Math.round(process.uptime() * 1000);
  const db = await openDriver();
  // A8: one job_runs marker per pass (the job registry, packages/db/src/job-registry.mjs),
  // so the ops alerter and cron-health can tell "never ran" from "runs and fails".
  const failed: string[] = [];
  const waiting: string[] = [];
  let crashed: string | null = null;
  let total = 0;
  let moved = 0;
  let workspaceCount = 0;
  try {
    // CVL-620 (review of #1814 round 2): the file checks share one deadline across the run, which starts one
    // workspace later each tick, so a slow host on one site can't cost every other site its checks.
    const workspaces = rotate(await activeWorkspaces(db), Date.now());
    phases.lap('start');
    workspaceCount = workspaces.length;
    const fileChecks = AbortSignal.timeout(FILE_CHECK_RUN_MS);
    for (const ws of workspaces) {
      // ONE WORKSPACE'S FAILURE IS NOT EVERY WORKSPACE'S. A sweep that dies on
      // the first bad row leaves every later site unwatched, and the site that
      // broke the sweep is exactly the one most likely to need watching.
      try {
        const swept = await sweepWorkspace(db, ws, fileChecks);
        total += swept.trips;
        moved += swept.changes.length;
        if (swept.unreadParts?.length) failed.push(`${ws.id} (unread: ${swept.unreadParts.join(', ')})`);
        if (swept.waitingParts?.length) waiting.push(`${ws.id} (${swept.waitingParts.join(', ')})`);
        // CVL-388 S8: trips still firing and errors that need the owner become to-dos; a partial
        // pass (a part it could not read) only marks them stale, so nothing is called gone on a guess.
        const whole = !swept.unreadParts?.length && !swept.waitingParts?.length;
        if (!dryRun) for (const source of ['watch', 'errors'] as const) await afterProducer(db, ws.id, source, whole);
        phases.lap('todos');
        // CVL-388 S23: the urgent alert reads the to-dos just synced. Its own try: a send failure must not
        // count the site's sweep as failed.
        if (!dryRun) {
          try {
            const u = await sendUrgentNotices(db, ws, urgentDeps(db));
            if (u.urgent + u.backToNormal + u.capped > 0) {
              console.log(`watch-sweep: ${ws.id} urgent ${u.urgent}, back to normal ${u.backToNormal}, waiting (over the day's 2) ${u.capped}`);
            }
          } catch (error) {
            console.error(`watch-sweep: ${ws.id} urgent alert failed:`, (error as Error).message);
          }
        }
        phases.lap('urgent');
      } catch (error) {
        failed.push(ws.id);
        if (!dryRun) for (const source of ['watch', 'errors'] as const) await afterProducer(db, ws.id, source, false);
        console.error(`watch-sweep: ${ws.id} failed:`, (error as Error).message);
        phases.lap('failed'); // a site that threw: its time since the last lap, and the to-dos marked stale
      }
    }
    console.log(`watch-sweep: ${workspaces.length} workspaces, ${total} trips firing, ${moved} error state changes`);
    // #7 NOTIFICATIONS (app touch-ups 2026-10-11) — once a pass across every site, not per workspace:
    // the stuck-brief cap is the whole sweep's. Its own try, after the workspaces, so neither can cost
    // the other; it writes (briefs, items, the delivery log), so a dry run skips it.
    if (!dryRun) {
      try {
        const n = await sweepNotifications(db, process.env);
        console.log(`watch-sweep: notifications ${n.created} new, ${n.delivered} delivered, ${n.failed} failed`);
      } catch (error) {
        console.error('watch-sweep: notifications failed:', (error as Error).message);
      }
    }
    phases.lap('notifications');
  } catch (error) {
    crashed = (error as Error).message;
    throw error;
  } finally {
    if (!dryRun) {
      await recordJobRun(db, {
        job: 'watch-sweep',
        outcome: crashed || failed.length > 0 ? 'failed' : 'ok',
        counts: { workspaces: workspaceCount, trips: total, error_changes: moved, failed: failed.length, waiting: waiting.length, phase_ms: phases.ms },
        detail: crashed ?? (failed.length > 0 ? `workspaces failed: ${failed.join(', ')}`.slice(0, 2000)
          : waiting.length > 0 ? `waiting for a store's slot: ${waiting.join(', ')}`.slice(0, 2000) : null),
      }).catch((error: unknown) => console.error(`watch-sweep: could not record the run marker: ${String(error).slice(0, 200)}`));
    }
    await db.close?.();
  }
}

main().catch((error) => {
  console.error('watch-sweep failed:', (error as Error).message);
  process.exitCode = 1;
});
