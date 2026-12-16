/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent mautic-sync >> /var/log/cvl-mautic-sync.log 2>&1
 *
 * 06:20, twenty minutes AFTER the digest job. Not an aesthetic choice: the
 * digest run is the one with a deadline (people expect the briefing in the
 * morning) and it holds the same Postgres connection this does. A CRM sync
 * that overran must never be the reason a briefing was late, and running them
 * in the other order makes that possible for no gain — nothing in the digest
 * reads Mautic.
 *
 * SEPARATE FROM digest-cron ON PURPOSE. The digest's own header states the
 * rule it lives by: a provider having a bad morning may cost the mail, never
 * the briefing. Bolting the CRM sync into that process would give the digest a
 * second external system that can make it exit non-zero, and would put a
 * marketing concern inside the job that computes product data.
 *
 * vite-node rather than bare node, and `vite-node` pinned in `dependencies`
 * rather than reached through devDependencies — same reasoning as digest-cron:
 * packages/db is TypeScript with extensionless relative imports, and a runtime
 * that `npm ci --omit=dev` deletes fails invisibly at 06:20 with nobody
 * watching.
 *
 * DATABASE_URL is REQUIRED and deliberately unguessed: `openDriver` falls back
 * to a local pglite directory without it, which on a server means a sync that
 * reports success every morning having read an empty database and pushed
 * nobody.
 *
 * Arguments (all optional):
 *   --dry-run   read and collapse, print what WOULD be pushed, write nothing.
 */
import { runMauticSync, collapseContacts, memberRows, waitlistRows } from '../packages/db/src/mautic-sync';
import { JOB_MAUTIC_SYNC, recordJobRun } from '../packages/db/src/job-runs';
import { isUnmailableAddress } from '../packages/db/src/digest-email-store';
import { openDriver } from '../packages/db/src/driver';

function flag(name: string): boolean {
  return process.argv.slice(2).includes(`--${name}`);
}

if (!process.env.DATABASE_URL) {
  console.error('mautic-sync: DATABASE_URL is required (service-role Postgres connection)');
  process.exit(1);
}

const at = new Date().toISOString();
const driver = await openDriver();
try {
  if (flag('dry-run')) {
    const contacts = collapseContacts(await memberRows(driver), await waitlistRows(driver));
    for (const c of contacts) {
      console.log(
        JSON.stringify({
          email: c.email,
          lifecycle: c.lifecycle,
          primary_workspace: c.tenant.workspaceName ?? c.tenant.workspaceId,
          workspaces: c.allWorkspaceIds?.length ?? 0,
          role: c.role ?? null,
          digest_subscribed: c.digestSubscribed !== false,
          would_skip_unmailable: isUnmailableAddress(c.email),
        }),
      );
    }
    console.log(JSON.stringify({ at, dry_run: true, contacts: contacts.length }));
  } else {
    const summary = await runMauticSync(driver);
    console.log(JSON.stringify({ at, ...summary }));
    const failed = summary.failed > 0 || summary.errors.length > 0;

    // CVL-217's rule, and this job needs it as much as any: without a marker,
    // "the sync ran and everybody was already up to date" and "the sync has
    // not run since the box was rebuilt" are the same empty query result.
    // Recorded whatever the outcome, and a marker that cannot be written never
    // fails the run — the contacts are already in Mautic by this point.
    await recordJobRun(driver, {
      job: JOB_MAUTIC_SYNC,
      outcome: failed ? 'failed' : 'ok',
      counts: {
        candidates: summary.candidates,
        upserted: summary.upserted,
        failed: summary.failed,
        skipped_unmailable: summary.skipped_unmailable,
        skipped_long_local_part: summary.skipped_long_local_part,
        fields_created: summary.fields_created.length,
      },
      detail: failed ? summary.errors.slice(0, 3).join('; ').slice(0, 500) : null,
    }).catch((error: unknown) => {
      console.error(`mautic-sync: could not record the run marker: ${String(error).slice(0, 200)}`);
    });

    // A sync that reached nobody is not a quiet success. Non-zero so the cron
    // log has something a human grepping for failure can actually find.
    if (failed) {
      for (const error of summary.errors) console.error(`mautic-sync: ${error}`);
      process.exitCode = 1;
    }
  }
} finally {
  await driver.close();
}
