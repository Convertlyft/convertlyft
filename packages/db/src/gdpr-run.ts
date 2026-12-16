import type { PgDriver } from './driver';
import {
  countPlan, discoverTables, eraseDb, executablePlan, exportPerson, exportRows, outsideTargets, resolveScope,
  superAdmin, unplannedTables, writeAudit, type OutsideTargets, type Scope, type StepCount,
} from './gdpr';
import { ERASE_BUCKETS, OUTSIDE_ENV, REPLAY_PREFIXES, type CallOutcome, type OutsideSystems } from './gdpr-outside';
import { ERASE_TRY_LOCK_RETRY_MS, ERASE_TRY_LOCK_WAIT_MS, listObjects, type LockWait } from './gdpr-relist';
import { queueOwed, tryOwed, type OwedItem } from './erase-owed';
import type { RecPackLock } from './rec-pack';

/**
 * One GDPR CLI run, start to finish (admin A10; decisions §6.4, §7, R24).
 *
 * Dry run is the default and changes nothing but admin_audit. `apply` erases;
 * `export` writes the person's rows to a JSON bundle. EVERY run, refused ones
 * included, leaves an admin_audit row, and no row ever carries the erased
 * person's address: ids and counts only (0253's redaction can null
 * actor_email, ip and user_agent, nothing else).
 *
 * ORDER OF AN APPLY, and why:
 *   1. spider runs, screenshot objects, Stripe customer, Mautic contact —
 *      each found through rows the erase is about to delete, so they go first;
 *      a failure stops the run with the database untouched, and a re-run
 *      picks up where it stopped (every delete treats "already gone" as done);
 *   2. the database, in one transaction with its own audit row AND what the erase still owes outside it
 *      (CVL-499 S1c, erase-owed.ts, 0501): one replay_storage row per erased site, one auth_user row per
 *      GoTrue user. They commit or roll back together;
 *   3. after the commit, one try at those items (the GoTrue user, then the replay folders listed again
 *      under the rec1 packer lock with a wait of seconds). The run then succeeds whatever the try did:
 *      what is left stays owed, and scripts/erase-owed-sweep.ts finishes it. Nothing after the commit
 *      can fail the run, so no caller ever re-runs an erase whose rows are gone.
 * External calls: intent row → call (idempotency key = intent id) → outcome row.
 */

export type GdprMode = 'dry-run' | 'apply' | 'export';

export interface GdprRunOptions {
  mode: GdprMode;
  target: { account?: string; workspace?: string };
  actorId: string | null;
  reason: string | null;
  systems: OutsideSystems;
  log: (line: string) => void;
  /** CVL-499 S1c: the rec1 packer lock the cleanup try's replay re-list runs under (rec-pack.ts openRecPackLock).
   *  null: the sites are left owed for the worker. */
  packerLock: RecPackLock | null;
  /** How long that try waits for the lock: ERASE_TRY_LOCK_WAIT_MS (tests shorten it). */
  lockWait?: LockWait;
  /** export only: where the bundle goes. */
  writeExport?: (bundle: unknown) => Promise<void>;
}

export interface GdprRunResult {
  /** 0 done, 1 an apply failed part-way, 2 refused before anything changed. */
  exitCode: 0 | 1 | 2;
  auditId: string | null;
  counts?: StepCount[];
  /** A failed apply: the step it stopped at (the audit row's stopped_at). */
  stoppedAt?: string;
  /** A finished apply: the erase_owed ids its cleanup try left for scripts/erase-owed-sweep.ts. */
  queued?: string[];
}

const MAX_REASON = 1000;

export const MANUAL_STEPS = [
  'Spider: there is no tenant-wide delete endpoint. Runs this database knows of are deleted one by one; ask the spider operator to purge anything else held under the workspace id (and the release cron, seo-audit-rows.mjs releaseDeletedRuns, removes held runs of deleted workspaces after 24 h).',
  'Backups and PITR (owner scope): the erased rows remain in Supabase daily backups until those age out; PITR is off. A restore must re-run this erase.',
];

export async function runGdpr(db: PgDriver, opts: GdprRunOptions): Promise<GdprRunResult> {
  const { log } = opts;
  const targetType = opts.target.account ? 'billing_account' : 'workspace';
  const targetId = (opts.target.account ?? opts.target.workspace ?? null)?.slice(0, 200) ?? null;
  const action = opts.mode === 'apply' ? 'gdpr.erase' : opts.mode === 'export' ? 'gdpr.export' : 'gdpr.dry_run';

  const admin = opts.actorId ? await superAdmin(db, opts.actorId) : null;
  const actorId = admin ? opts.actorId : null;
  const actorEmail = admin?.email ?? null;
  const refuse = async (why: string): Promise<GdprRunResult> => {
    log(`REFUSED: ${why}`);
    const auditId = await writeAudit(db, {
      actorId: opts.actorId && /^[0-9a-f-]{36}$/i.test(opts.actorId) ? opts.actorId : null,
      actorEmail, action, targetType, targetId, after: { refused: why }, reason: opts.reason?.slice(0, MAX_REASON) ?? null, outcome: 'refused',
    });
    return { exitCode: 2, auditId };
  };

  if (!admin) return refuse('--actor must be the user id of a current super_admin (admin_users)');
  const reason = opts.reason?.trim() ?? '';
  if (!reason) return refuse('--reason is required');
  if (reason.length > MAX_REASON) return refuse(`--reason is longer than ${MAX_REASON} characters`);

  const found = await discoverTables(db);
  const unplanned = unplannedTables(found);
  if (unplanned.length > 0) return refuse(`tables not in TABLE_PLAN (packages/db/src/gdpr-plan.ts): ${unplanned.join(', ')}`);

  const resolved = await resolveScope(db, opts.target);
  if (!resolved.ok) return refuse(resolved.refused);
  const scope = resolved.scope;
  const steps = executablePlan(found);
  const counts = await countPlan(db, steps, scope);
  const outside = await outsideTargets(db, scope);
  const replays = await listObjects(opts.systems, ERASE_BUCKETS.replays, scope.workspaceIds, REPLAY_PREFIXES);
  outside.replayPaths = replays.paths;
  outside.replaysListed = replays.listed;
  if (replays.error && opts.mode === 'apply') return refuse(replays.error);
  const reviews = await listObjects(opts.systems, ERASE_BUCKETS.reviews, scope.workspaceIds, (ws) => [`${ws}/`]);
  outside.reviewPaths = reviews.paths;
  outside.reviewsListed = reviews.listed;
  if (reviews.error && opts.mode === 'apply') return refuse(reviews.error);
  report(log, opts.mode, scope, counts, outside);
  const summary = summarise(counts, outside, scope);
  const base = { actorId, actorEmail, targetType, targetId, reason } as const;

  if (opts.mode === 'dry-run') {
    const auditId = await writeAudit(db, { ...base, action, after: summary, outcome: 'ok' });
    log('Dry run: nothing was changed. Re-run with --apply to erase.');
    return { exitCode: 0, auditId, counts };
  }

  if (opts.mode === 'export') {
    if (!opts.writeExport) return refuse('--out is required for export');
    const tables = await exportRows(db, steps, scope);
    const person = await exportPerson(db, scope.userIds);
    await opts.writeExport({ generated_at: new Date().toISOString(), target: { type: targetType, id: targetId }, person, tables });
    const rowCounts = Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, rows.length]));
    const auditId = await writeAudit(db, { ...base, action, after: { tables: rowCounts }, outcome: 'ok' });
    log(`Export written: ${Object.keys(tables).length} table(s).`);
    return { exitCode: 0, auditId, counts };
  }

  // ── apply ──
  const missing = missingSystems(opts.systems, outside);
  if (missing.length > 0) return refuse(`not configured, and there is work for them: ${missing.join('; ')}`);

  const root = await writeAudit(db, { ...base, action, before: summary, outcome: 'intent' });
  const finish = async (ok: boolean, after: unknown): Promise<GdprRunResult> => {
    await writeAudit(db, { ...base, action, after, outcome: ok ? 'ok' : 'failed', relatedId: root });
    const stoppedAt = (after as { stopped_at?: string }).stopped_at;
    return { exitCode: ok ? 0 : 1, auditId: root, counts, ...(stoppedAt ? { stoppedAt } : {}) };
  };

  const external = async (system: string, target: string, items: number, call: (key: string) => Promise<CallOutcome[]>) => {
    const intent = await writeAudit(db, { ...base, action: `gdpr.erase.${system}`, targetType: system, targetId: target, before: { items }, outcome: 'intent', relatedId: root });
    let outcomes: CallOutcome[];
    try {
      outcomes = await call(intent);
    } catch (err) {
      outcomes = [{ ok: false, status: null, detail: err instanceof Error ? err.message.slice(0, 200) : 'call failed' }];
    }
    const failed = outcomes.filter((o) => !o.ok);
    await writeAudit(db, {
      ...base, action: `gdpr.erase.${system}`, targetType: system, targetId: target,
      after: { done: outcomes.length - failed.length, already_gone: outcomes.filter((o) => o.gone).length, failed: failed.length, statuses: failed.map((o) => o.status), detail: failed[0]?.detail ?? null },
      outcome: failed.length ? 'failed' : 'ok', relatedId: intent,
    });
    const statuses = failed.length ? ` (status ${failed.map((o) => o.status ?? 'none').join(', ')})` : '';
    log(`${system}: ${outcomes.length - failed.length} done, ${failed.length} failed${statuses}`);
    return failed.length === 0;
  };

  const s = opts.systems;
  if (outside.spiderRuns.length && !await external('spider', scope.target, outside.spiderRuns.length,
    (key) => seq(outside.spiderRuns, (r) => s.spider!.deleteRun(r.ws, r.runId, key)))) return finish(false, { stopped_at: 'spider' });
  // CVL-461 S41: the kept crawl summaries, by tenant (after the runs: the run delete takes each run's own).
  if (outside.spiderSummaryTenants.length && !await external('spider.summaries', scope.target, outside.spiderSummaryTenants.length,
    (key) => seq(outside.spiderSummaryTenants, (ws) => s.spider!.eraseSummaries(ws, key)))) return finish(false, { stopped_at: 'spider.summaries' });
  if (outside.screenshotPaths.length && !await external('storage', scope.target, outside.screenshotPaths.length,
    (key) => seq(outside.screenshotPaths, (p) => s.storage!.deleteObject(ERASE_BUCKETS.screenshots, p, key)))) return finish(false, { stopped_at: 'storage' });
  if (outside.replayPaths.length && !await external('storage.replays', scope.target, outside.replayPaths.length,
    (key) => s.storage!.deleteObjects(ERASE_BUCKETS.replays, outside.replayPaths, key))) return finish(false, { stopped_at: 'storage.replays' });
  if (outside.reviewPaths.length && !await external('storage.reviews', scope.target, outside.reviewPaths.length,
    (key) => s.storage!.deleteObjects(ERASE_BUCKETS.reviews, outside.reviewPaths, key))) return finish(false, { stopped_at: 'storage.reviews' });
  for (const cus of outside.stripeCustomers) {
    if (!await external('stripe', cus, 1, async (key) => [await s.stripe!.deleteCustomer(cus, key)])) return finish(false, { stopped_at: 'stripe' });
  }
  for (const [i, email] of outside.mauticEmails.entries()) {
    const ok = await external('mautic', `${scope.target}#${i}`, 1, async (key) => {
      const found = await s.mautic!.findContacts(email);
      if (!found.ok) return [{ ok: false, status: null, detail: found.detail.slice(0, 200) }];
      return seq(found.ids, (id) => s.mautic!.deleteContact(id, key));
    });
    if (!ok) return finish(false, { stopped_at: 'mautic' });
  }

  let residual: StepCount[];
  let owed: OwedItem[];
  try {
    ({ residual, owed } = await db.transaction(async (tx) => {
      const after = await eraseDb(tx, steps, scope, actorId!);
      // CVL-499 S1c: what is left outside the database, owed in the same transaction (erase-owed.ts).
      const items = await queueOwed(tx, root, scope.workspaceIds, outside.gotrueUsers);
      await writeAudit(tx, {
        ...base, action: 'gdpr.erase.db', targetType, targetId,
        before: { tables: nonZero(counts) }, after: { tables: nonZero(after), owed: items.map((o) => o.id) }, outcome: 'ok', relatedId: root,
      });
      return { residual: after, owed: items };
    }));
  } catch (err) {
    log(`database erase failed and was rolled back: ${err instanceof Error ? err.message : String(err)}`);
    return finish(false, { stopped_at: 'database', detail: err instanceof Error ? err.message.slice(0, 500) : null });
  }
  log(`database: erased; ${nonZeroCount(residual)} kept or anonymised table(s) still hold rows by design.`);

  // One try at what is owed (the GoTrue user, then each site's replay folders under the rec1 packer lock). Each call
  // keeps its intent/outcome audit pair. Whatever does not finish stays owed: the run has succeeded either way.
  let queued = owed.map((o) => o.id);
  try {
    queued = (await tryOwed(db, owed, {
      systems: s, packerLock: opts.packerLock, wait: opts.lockWait ?? { waitMs: ERASE_TRY_LOCK_WAIT_MS, retryMs: ERASE_TRY_LOCK_RETRY_MS },
      call: async (system, target, items, call) => ((await external(system, target, items, call)) ? null : `${system}: a call failed (see its gdpr.erase.${system} audit row)`),
    })).left;
  } catch (err) {
    log(`cleanup try failed: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`);
  }
  log(`${queued.length} cleanup item(s) queued${queued.length ? `: ${queued.join(', ')}` : ''}`);
  if (queued.length) log('  scripts/erase-owed-sweep.ts finishes them (hourly at :50); one erase now: npm run --silent erase-owed-sweep -- --audit ' + root);
  for (const line of manualSteps(outside)) log(`MANUAL: ${line}`);
  return { ...(await finish(true, { manual_steps: manualSteps(outside).length, cleanup_queued: queued })), queued };
}

async function seq<T>(items: readonly T[], fn: (item: T) => Promise<CallOutcome>): Promise<CallOutcome[]> {
  const out: CallOutcome[] = [];
  for (const item of items) out.push(await fn(item));
  return out;
}

function missingSystems(s: OutsideSystems, o: OutsideTargets): string[] {
  const need: [keyof OutsideSystems, boolean][] = [
    ['spider', o.spiderRuns.length > 0 || o.spiderSummaryTenants.length > 0], ['storage', o.screenshotPaths.length > 0 || !o.replaysListed || !o.reviewsListed], ['stripe', o.stripeCustomers.length > 0],
    ['mautic', o.mauticEmails.length > 0], ['gotrue', o.gotrueUsers.length > 0],
  ];
  return need.filter(([k, needed]) => needed && !s[k]).map(([k]) => `${k} (${OUTSIDE_ENV[k].join(', ')})`);
}

function manualSteps(o: OutsideTargets): string[] {
  const steps = [...MANUAL_STEPS];
  if (o.pipedreamConnections > 0) {
    steps.unshift(`Pipedream: ${o.pipedreamConnections} connection(s) held a Pipedream account; this CLI does not revoke them. Revoke those accounts in Pipedream.`);
  }
  return steps;
}

const nonZero = (c: StepCount[]) => Object.fromEntries(c.filter((x) => x.count > 0).map((x) => [`${x.table}:${x.action}`, x.count]));
const nonZeroCount = (c: StepCount[]) => c.filter((x) => x.count > 0).length;

function summarise(counts: StepCount[], o: OutsideTargets, scope: Scope) {
  return {
    mode: scope.mode,
    workspaces: scope.workspaceIds.length,
    people: scope.userIds.length,
    tables: nonZero(counts),
    outside: {
      spider_runs: o.spiderRuns.length, spider_summary_tenants: o.spiderSummaryTenants.length, screenshots: o.screenshotPaths.length, replay_objects: o.replayPaths.length, review_objects: o.reviewPaths.length, stripe_customers: o.stripeCustomers.length,
      mautic_addresses: o.mauticEmails.length, gotrue_users: o.gotrueUsers.length, pipedream_connections: o.pipedreamConnections,
    },
  };
}

const maskEmail = (e: string) => e.replace(/^(.).*(@.*)$/, '$1***$2');

function report(log: (l: string) => void, mode: GdprMode, scope: Scope, counts: StepCount[], o: OutsideTargets) {
  log(`${mode === 'apply' ? 'ERASE' : mode === 'export' ? 'EXPORT' : 'DRY RUN'} — ${scope.mode} ${scope.target}`);
  log(`  workspaces: ${scope.workspaceIds.join(', ') || 'none'}`);
  log(`  people: ${scope.userIds.join(', ') || 'none'}${scope.emails.length ? ` (${scope.emails.map(maskEmail).join(', ')})` : ''}`);
  log('Database, rows per table:');
  for (const c of counts.filter((x) => x.count > 0)) log(`  ${c.action.padEnd(9)} ${String(c.count).padStart(8)}  ${c.table} — ${c.why}`);
  log(`  (${counts.filter((x) => x.count === 0).length} other planned table(s) hold no rows for this target)`);
  log('Outside systems:');
  log(`  spider runs to delete: ${o.spiderRuns.length}`);
  log(`  spider crawl summaries to erase (sites): ${o.spiderSummaryTenants.length}`);
  log(`  screenshot objects to delete: ${o.screenshotPaths.length}`);
  log(`  replay objects to delete (bucket replays): ${o.replaysListed ? o.replayPaths.length : 'not listed (storage not configured, or the listing failed)'}`);
  log(`  review PDFs to delete (bucket reviews): ${o.reviewsListed ? o.reviewPaths.length : 'not listed (storage not configured, or the listing failed)'}`);
  log(`  Stripe customers to delete: ${o.stripeCustomers.join(', ') || 'none'}`);
  log(`  Mautic contacts to delete (by address): ${o.mauticEmails.length}`);
  log(`  GoTrue users to delete: ${o.gotrueUsers.join(', ') || 'none'}`);
  for (const line of manualSteps(o)) log(`  manual: ${line}`);
}
