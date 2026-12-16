/**
 * ERASE-OWED SWEEP — CVL-499 S1c (owner redesign, 2026-10-29): the ONE worker that finishes what GDPR erases still owe
 * outside the database (erase_owed, 0501; packages/db/src/erase-owed.ts).
 *
 *   npm run --silent erase-owed-sweep                      # Railway cron, hourly at :50 (clear of the :25 packer)
 *   npm run --silent erase-owed-sweep -- --audit <id>      # an operator: one erase's items now, no marker
 *
 * Every erase (scripts/gdpr.ts, lifecycle-email, account-retention, shopify-compliance) writes its owed items in the
 * same transaction as its database erase and tries them once; this drains the rest, oldest first:
 *   auth_user       the GoTrue delete (a 404 counts as done);
 *   replay_storage  the site's three replay prefixes, listed again and emptied under the rec1 packer lock, waiting up to
 *                   one day packer's run for it (gdpr-relist.ts ERASE_LOCK_WAIT_MS). The night sweep holds it 02:05–03:40
 *                   UTC: those runs leave the items owed, and the next hour takes them.
 * Each try bumps attempts and keeps last_error. The marker FAILS only when an item has been owed for more than 24 h
 * (erase-owed.ts OWED_STALE_HOURS), naming each with its erase's audit id, so the alerter's 2-in-a-row rule pages.
 *
 * `--audit <id>` takes the erase's admin_audit id (the `admin_audit:` line scripts/gdpr.ts prints, or erase_owed.audit_id):
 * exit 0 when nothing of that erase is owed any more, 1 when something still is, 2 for an id with no item.
 *
 * An item that can never finish (the marker names it with its last error: a refused subject, a site that exists again)
 * is dismissed by hand, once a person has checked why. done_at takes it off the marker, so the next run is ok again:
 *   update erase_owed set done_at = now(), last_error = 'dismissed: <reason>' where id = '<item id>';
 *
 * DATABASE_URL (cvl_cron: select and settle erase_owed, read workspaces, the marker), SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY (Storage and GoTrue). vite-node: packages/db is TypeScript.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { auditOwed, owedItems, staleOwed, tryOwed, OWED_STALE_HOURS, type StaleOwed } from '../packages/db/src/erase-owed';
import type { OutsideSystems } from '../packages/db/src/gdpr-outside';
import type { LockWait } from '../packages/db/src/gdpr-relist';
import { openRecPackLock, type RecPackLock } from '../packages/db/src/rec-pack';
import { replayStoreFromEnv, type ReplayObjectStore } from '../packages/db/src/replay-store';
import { eraseSystems } from './erase-systems';

export const JOB = 'erase-owed-sweep';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSweepArgs(argv: readonly string[]): { ok: true; auditId: string | null } | { ok: false; error: string } {
  const unknown = argv.find((a) => a.startsWith('--') && a !== '--audit');
  if (unknown) return { ok: false, error: `unknown option ${unknown}` };
  const at = argv.indexOf('--audit');
  if (at === -1) return { ok: true, auditId: null };
  const id = argv[at + 1] ?? '';
  return UUID_RE.test(id) ? { ok: true, auditId: id.toLowerCase() } : { ok: false, error: '--audit needs the admin_audit id of the erase (a uuid)' };
}

export interface SweepDeps {
  systems: OutsideSystems;
  packerLock: RecPackLock | null;
  /** CVL-582 S17c: the store the cold events archive is in (events_cold items). */
  coldStore?: ReplayObjectStore | null;
  /** The worker's wait for the packer lock (gdpr-relist.ts ERASE_LOCK_WAIT_MS; tests shorten it). */
  wait?: LockWait;
  /** One erase only: no marker. */
  auditId?: string;
  log: (line: string) => void;
}

export interface SweepResult { exitCode: 0 | 1 | 2; tried: number; done: string[]; left: string[] }

export async function runEraseOwedSweep(db: PgDriver, deps: SweepDeps): Promise<SweepResult> {
  const { auditId, log } = deps;
  if (auditId && (await auditOwed(db, auditId)).total === 0) {
    log(`${JOB}: no erase_owed item for audit ${auditId}`);
    return { exitCode: 2, tried: 0, done: [], left: [] };
  }
  const items = await owedItems(db, auditId ? { auditId } : {});
  const { done, left } = await tryOwed(db, items, { systems: deps.systems, packerLock: deps.packerLock, wait: deps.wait ?? {}, coldStore: deps.coldStore ?? null });
  log(`${JOB}: ${items.length} owed, ${done.length} done, ${left.length} still owed${left.length ? `: ${left.join(', ')}` : ''}`);
  if (auditId) return { exitCode: (await auditOwed(db, auditId)).owed === 0 ? 0 : 1, tried: items.length, done, left };

  const stale = await staleOwed(db);
  const detail = stale.length ? staleDetail(stale) : left.length ? `${left.length} item(s) still owed, tried again next run` : null;
  await recordJobRun(db, {
    job: JOB,
    outcome: stale.length ? 'failed' : 'ok',
    counts: { owed: items.length, done: done.length, left: left.length, stale: stale.length },
    deployedSha: process.env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha(),
    detail,
  });
  return { exitCode: stale.length ? 1 : 0, tried: items.length, done, left };
}

/** The failed marker's detail: every stale erase's audit id first, in full however many there are; then each item,
 *  and only that per-item text is cut (at 500 characters overall). */
function staleDetail(stale: readonly StaleOwed[]): string {
  const audits = [...new Set(stale.map((s) => s.audit_id))];
  const head = `${stale.length} cleanup item(s) owed for more than ${OWED_STALE_HOURS} h, from audit(s) ${audits.join(', ')} ` +
    '(finish one erase: npm run --silent erase-owed-sweep -- --audit <audit>)';
  const each = stale.map((s) => `${s.id} (${s.kind}, audit ${s.audit_id}, ${s.attempts} tries${s.last_error ? `: ${s.last_error.slice(0, 80)}` : ''})`);
  return `${head}: ${each.join('; ')}`.slice(0, Math.max(500, head.length));
}

export async function main(argv: readonly string[], env: Record<string, string | undefined>): Promise<number> {
  const args = parseSweepArgs(argv);
  if (!args.ok) {
    console.error(`${JOB}: ${args.error}`);
    return 2;
  }
  if (!env.DATABASE_URL) {
    console.error(`${JOB}: DATABASE_URL is required`);
    return 1;
  }
  const db = await openDriver();
  const packer = openRecPackLock(env.DATABASE_URL, JOB);
  try {
    const out = await runEraseOwedSweep(db, {
      systems: await eraseSystems(env), packerLock: packer.lock, coldStore: replayStoreFromEnv(env), log: (line) => console.log(line),
      ...(args.auditId ? { auditId: args.auditId } : {}),
    });
    return out.exitCode;
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    console.error(`${JOB}: FAILED — ${why.slice(0, 300)}`);
    if (!args.auditId) {
      await recordJobRun(db, { job: JOB, outcome: 'failed', counts: {}, detail: why.slice(0, 500) })
        .catch((e: unknown) => console.error(`${JOB}: could not record the run marker: ${String(e).slice(0, 200)}`));
    }
    return 1;
  } finally {
    await packer.close();
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (rank-cron.ts): vite-node puts no script path in process.argv
// (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  process.exit(await main(process.argv.slice(2), process.env as Record<string, string | undefined>));
}
