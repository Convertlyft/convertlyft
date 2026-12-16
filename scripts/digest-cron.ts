/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Runs at 06:00 UTC against the service-role Postgres connection, computes one
 * digest per workspace for the last complete UTC day, and upserts it: a retry
 * or a second run replaces that day's row rather than appending to it. It then
 * mails the same briefing (CVL-76 / T1) and reconciles release markers
 * (CVL-77 / T2).
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent digest >> /var/log/cvl-digest.log 2>&1
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent digest -- --skip-compute --email=weekly >> /var/log/cvl-digest.log 2>&1
 *
 * [removed when published: a note that named a real site or a private business detail]
 * written into the crontab, so `crontab -l` carries no credential — a crontab
 * is trivially dumped into a log or a support bundle. This is the form actually
 * [removed when published: a note that named a real site or a private business detail]
 * comment used to show never ran, because nothing was installed at all until
 * then (CVL-206).
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with
 * extensionless relative imports, which Node's ESM resolver cannot follow.
 *
 * THE CRON CALLS THE PACKAGE SCRIPT, and `vite-node` is a pinned entry in
 * `dependencies` — not `node_modules/.bin/vite-node` and not a transitive
 * dependency of vitest. As a devDependency's dependency it would be deleted by
 * `npm ci --omit=dev` and could be dropped by any vitest bump, and the failure
 * would be invisible to the customer: no row is ever written, so the panel
 * goes on promising a first digest tomorrow forever. Declared and called this
 * way, a missing runtime is a non-zero exit with npm's own error in
 * /var/log/cvl-digest.log.
 *
 * ORDER MATTERS, AND SO DOES THE SEPARATION. Compute → store → mail. The mail
 * step reads the rows the job has already committed, catches its own failures
 * per recipient into digest_email_log, and can therefore never leave a digest
 * half-written or make the job re-run. A morning with a dead mail provider is
 * a morning with a complete dashboard and an empty inbox — never the reverse.
 *
 * Arguments (all optional):
 *   --as-of=<ISO>        pretend the job ran then; defaults to now.
 *   --date=<YYYY-MM-DD>  recompute one specific day (a backfill or a repair).
 *   --workspace=<uuid>   compute for ONE workspace instead of the estate.
 *                        REQUIRED alongside --date= (below).
 *   --email=<daily|weekly|none>  which edition to send; defaults to daily,
 *                        and to NONE when --date= names a day (below).
 *                        weekly (no --date=) is the Monday report tick: it mails
 *                        only the sites where it is Monday 07:30–12:00 now (S22).
 *   --skip-compute       send only; do not recompute or overwrite any digest.
 *
 * A --date= RUN NEEDS A --workspace=. The selection was unconditional, so
 * repairing one customer's Tuesday recomputed EVERY customer's Tuesday against
 * today's data — one tenant's support action silently rewriting the estate's
 * stored history, with the upsert making it look like a normal night's work.
 * The nightly run (no --date=) still covers everyone, which is its job.
 *
 * A --date= RUN MAILS NOTHING unless the operator asks for mail explicitly.
 * `--date=` sets the period end as well as the computed day, and
 * `alreadyDelivered` can only suppress an edition that HAS reached somebody —
 * so repairing a three-week-old digest would otherwise mail every subscribed
 * member a briefing headed with that date. Pass `--email=daily` alongside it
 * to override, which is then a decision somebody made rather than a default
 * they inherited.
 *
 * DATABASE_URL is REQUIRED and deliberately unguessed: `openDriver` silently
 * falls back to a local pglite directory without it, which on a server would
 * mean a job that reports success every morning and writes nothing anyone can
 * read.
 *
 * RESEND_API_KEY is not required: without it every send is logged as our own
 * failure (with that exact wording) and the briefing is unaffected.
 * CONVERTLYFT_SESSION_SECRET IS required to mail at all. The cron host signs
 * every unsubscribe link and the web app verifies it; without a shared secret
 * the signature is a random per-boot value, every link in the batch 400s, and
 * nobody in the estate can unsubscribe from mail we just sent them. So the
 * mail step is skipped and the run exits non-zero — the digest itself is
 * already computed and stored, and is unaffected.
 */
import { openDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { allowPartialFor, mailHeldForRetry, runDigestJob } from '../packages/db/src/digest-store';
import { syncReleaseMarkers } from '../packages/db/src/change-markers';
import { deliveryLog } from '../packages/db/src/digest-email-store';
// REPOINTED. This imported `../.archive/web/lib/digest-email` — a live daily
// cron reaching into the Next app archived on 2026-08-20 — under a note saying
// "repoint when the new site lands". The rendering, the provider seam and the
// unsubscribe token now live in packages/db alongside the digest itself, which
// is the only tree this job is allowed to depend on.
import { sendDigestEmails } from '../packages/db/src/digest-email-send';
import { sendMondayReports } from '../packages/db/src/monday-report';
import { pruneAlertChecks } from '../packages/db/src/alert-store';
import { ALERT_CHECK_RETENTION_DAYS } from '../packages/db/src/alert-store';
import { archivedReach, digestReach } from '../packages/db/src/events-read';

function arg(name: string): string | undefined {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
}

function flag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

if (!process.env.DATABASE_URL) {
  console.error('digest-cron: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}

const asOf = arg('as-of') ?? new Date().toISOString();
const digestDate = arg('date');
const workspaceId = arg('workspace');
// A backfill or a repair is not a morning appointment: it mails nothing unless
// --email= says so (see the header).
const edition = arg('email') ?? (digestDate ? 'none' : 'daily');
if (edition !== 'daily' && edition !== 'weekly' && edition !== 'none') {
  console.error(`digest-cron: --email must be daily, weekly or none (got "${edition}")`);
  process.exit(1);
}
// CVL-25 / M6. Refusing here, before the driver opens, is the whole guard: a
// repair aimed at one customer must never be able to recompute the estate.
if (digestDate && !workspaceId && !flag('skip-compute')) {
  console.error(
    `digest-cron: --date=${digestDate} needs --workspace=<uuid> — without one this recomputes EVERY workspace's ${digestDate} against today's data`,
  );
  process.exit(1);
}
if (workspaceId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspaceId)) {
  console.error(`digest-cron: --workspace must be a workspace id (got "${workspaceId}")`);
  process.exit(1);
}

const driver = await openDriver();
// A8: the two scheduled runs (daily 06:00, weekly Monday 07:30) each write one
// job_runs marker under their Railway service's name (the job registry,
// packages/db/src/job-registry.mjs). A backfill or a repair (--date or
// --workspace) is not a scheduled run and writes none.
const marker = !digestDate && !workspaceId && edition !== 'none'
  ? (edition === 'weekly' ? 'digest-cron-weekly' : 'digest-cron')
  : null;
let crashed: string | null = null;
// CVL-863: the sites whose digest failed on an attempt that run-job will retry. The mail step skips them, alerts
// included: checked now, with no digest row, every alert would be recorded as "no briefing for this day", and the
// retry could not check them again. The retry computes, checks and mails them. If no retry comes, that site has no
// check for the day, and its alert history says no check ran.
let held: string[] = [];
try {
  // CVL-582 S17c GATE 7: a --date reads that day, its 7-day baseline and the week before it (the weekly edition). Over
  // an archived month that would count as nothing, so the repair refuses, naming it, before anything is computed.
  const archived = digestDate && workspaceId && !flag('skip-compute')
    ? await archivedReach(driver, workspaceId, ...digestReach(digestDate))
    : null;
  if (archived) {
    // Review of #2031 (MED-2): the run ends here: nothing recomputed, so nothing mailed and no alert re-checked.
    console.error(`digest-cron: --date=${digestDate}: ${archived} Nothing was recomputed or mailed.`);
    process.exitCode = 1;
  } else if (!flag('skip-compute')) {
    // CVL-863: run-job (scripts/run-job.ts) sets CVL_JOB_ATTEMPT; see allowPartialFor.
    const allowPartial = allowPartialFor(process.env.CVL_JOB_ATTEMPT);
    const summary = await runDigestJob(driver, {
      asOf,
      allowPartial,
      ...(digestDate ? { digestDate } : {}),
      ...(workspaceId ? { workspaceId } : {}),
    });
    console.log(JSON.stringify({ at: asOf, ...summary }));
    if (summary.failed.length > 0) {
      console.error(`digest-cron: ${summary.failed.length} workspace(s) failed: ${summary.failed.join(', ')}`);
      process.exitCode = 1;
    }
    held = mailHeldForRetry(summary.failed, allowPartial);
    if (held.length > 0) {
      console.error(`digest-cron: alerts and mail held for the retry: ${held.join(', ')}`);
    }

    // CVL-77 / T2: one marker per release the site's own events carry, from
    // the first event carrying it. Idempotent, and only ever additive — a site
    // that never sets data-release gets nothing, which is the common case.
    // Scoped by --workspace= for the same reason the compute is (M6).
    const workspaces = await driver.query<{ id: string }>(
      'SELECT id FROM workspaces WHERE $1::text IS NULL OR id::text = $1',
      [workspaceId ?? null],
    );
    let markers = 0;
    for (const { id } of workspaces) {
      try {
        const added = await syncReleaseMarkers(driver, id, asOf);
        markers += added;
        // CVL-991: which site got markers, so a site whose earlier scans never finished shows here.
        if (added > 0) console.log(`digest-cron: release markers added for ${id.slice(0, 8)}: ${added}`);
      } catch (cause) {
        console.error(`digest-cron: release marker sync failed for ${id}: ${String(cause)}`);
      }
    }
    if (markers > 0) console.log(JSON.stringify({ at: asOf, release_markers: markers }));

    // Alert checks past their retention window. Every run, because a table that
    // is only pruned when somebody remembers is a table that is never pruned.
    const cutoff = new Date(Date.parse(asOf) - ALERT_CHECK_RETENTION_DAYS * 86_400_000)
      .toISOString()
      .slice(0, 10);
    try {
      await pruneAlertChecks(driver, cutoff);
    } catch (cause) {
      // Housekeeping never costs the estate its briefing.
      console.error(`digest-cron: pruning alert checks before ${cutoff} failed: ${String(cause)}`);
    }
  }

  if (edition !== 'none' && !archived) {
    if (!process.env.CONVERTLYFT_SESSION_SECRET) {
      // Known-dead links, in the whole batch, before a single one is rendered.
      // Mailing anyway would send every member a briefing they cannot switch
      // off, and the only trace would be one stderr line nobody read.
      console.error(
        'digest-cron: CONVERTLYFT_SESSION_SECRET is not set — every unsubscribe link this host signs would fail to verify, so no mail was sent',
      );
      process.exitCode = 1;
    } else {
      if (!process.env.RESEND_API_KEY) {
        console.error('digest-cron: RESEND_API_KEY is not set — every send will be logged as failed');
      }
      // S22: the scheduled weekly run ticks every 15 minutes; each site gets its Monday report at
      // 07:30 on its own clock (packages/db/src/monday-report.ts). A --date= repair keeps the old path.
      const mail =
        edition === 'weekly' && !digestDate
          ? (await sendMondayReports(driver, { asOf })).mail
          : await sendDigestEmails(driver, {
              edition,
              asOf,
              ...(digestDate ? { periodEnd: digestDate } : {}),
              // A send-only run must not re-check alerts: the digest it would read was
              // not recomputed, so every rule would transition off a stale day.
              runAlerts: !flag('skip-compute'),
              holdWorkspaceIds: held,
            });
      console.log(JSON.stringify({ at: asOf, email: mail }));
      // THE BATCH WAS REFUSED. Nothing was sent, and the reason is a whole
      // sentence rather than a code, because the person reading it at 06:05 is
      // deciding whether the estate's mail is broken or its unsubscribe route
      // is. Non-zero, so the run cannot look like a quiet morning.
      if (mail.refused) {
        console.error(`digest-cron: ${mail.refused}`);
        process.exitCode = 1;
      }
      if (mail.failed > 0 || mail.errored.length > 0) {
        console.error(
          `digest-cron: ${mail.failed} email(s) failed, ${mail.errored.length} workspace(s) errored`,
        );
        // A workspace id is not a diagnosis. Its delivery rows are: they say
        // which addresses were tried, what the provider said, and — when the
        // list comes back empty — that the failure happened before a single
        // attempt was recorded.
        for (const id of mail.errored) {
          const rows = await deliveryLog(driver, id);
          console.error(
            `digest-cron: ${id} delivery log: ${rows.length === 0 ? '(no attempt recorded)' : JSON.stringify(rows)}`,
          );
        }
        process.exitCode = 1;
      }
    }
  }
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
  throw error;
} finally {
  if (marker) {
    await recordJobRun(driver, {
      job: marker,
      outcome: crashed || process.exitCode === 1 ? 'failed' : 'ok',
      detail: crashed ? crashed.slice(0, 2000) : process.exitCode === 1 ? 'the run exited 1; its log names the cause' : null,
    }).catch((error: unknown) => console.error(`digest-cron: could not record the run marker: ${String(error).slice(0, 200)}`));
  }
  await driver.close();
}
