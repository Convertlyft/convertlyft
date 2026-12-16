/**
 * CVL-949: scripts/relabel-sessions.ts's flags, pure so a test sees exactly what a run would do. An apply is one site,
 * the CVL-941 scope, capped and backed up to a new file; an apply or a restore runs only 02:00–04:00 UTC unless the
 * owner's --any-hour override is given. A dry run may be whole (every site) or one site, scoped or not.
 */
/**
 * CVL-949: every run caps each statement at statementTimeoutS (--statement-timeout, default 120 s, at most 300 s).
 * [removed when published: a note that named a real site or a private business detail]
 * <file> (apply only) first brings the listed sessions' events to their current entry channel: the forward finish
 * of the 20 Nov stop, whose last batch had its sessions written and its events not.
 */
export type RelabelRun = { statementTimeoutS: number; batchSize?: number } & (
  | { mode: 'dry-run'; workspace?: string; scope?: RelabelScope }
  | { mode: 'apply'; workspace: string; scope: RelabelScope; maxChanges: number; backup: { file: string; flag: 'wx' }; eventsFor?: string }
  | { mode: 'restore'; workspace: string; restoreFile: string });

/** CVL-1005: --scope values and the scope each one names (packages/db/src/session-relabel.ts). */
const SCOPES = { 'product-sync-paid': 'product_sync_paid', 'app-referrer': 'app_referrer' } as const;
type RelabelScope = (typeof SCOPES)[keyof typeof SCOPES];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function relabelArgs(argv: string[], hourUtc: number): RelabelRun | { error: string } {
  const flag = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const apply = argv.includes('--apply');
  const restoreFile = flag('--restore');
  const workspace = flag('--workspace');
  const scopeArg = flag('--scope');
  const maxArg = flag('--max-changes');
  const backupFile = flag('--backup');
  const capArg = flag('--statement-timeout');
  const statementTimeoutS = capArg === undefined ? 120 : Number(capArg);
  const batchArg = flag('--batch-size');
  const batchSize = batchArg === undefined ? undefined : Number(batchArg);
  const eventsFor = flag('--events-for');

  if (!Number.isInteger(statementTimeoutS) || statementTimeoutS < 1 || statementTimeoutS > 300) {
    return { error: '--statement-timeout takes whole seconds, 1 to 300' };
  }
  if (argv.includes('--batch-size') && (!Number.isInteger(batchSize) || batchSize! < 1 || batchSize! > 1000)) {
    return { error: '--batch-size takes whole sessions, 1 to 1000' };
  }
  if (argv.includes('--events-for') && !apply) return { error: '--events-for needs --apply' };
  if (argv.includes('--events-for') && (!eventsFor || eventsFor.startsWith('--'))) return { error: '--events-for needs a file' };
  const sized = batchSize === undefined ? {} : { batchSize };
  if (workspace !== undefined && !UUID.test(workspace)) return { error: '--workspace takes a workspace id' };
  if (scopeArg !== undefined && !Object.hasOwn(SCOPES, scopeArg)) return { error: '--scope takes product-sync-paid or app-referrer' };
  const scope = scopeArg === undefined ? undefined : SCOPES[scopeArg as keyof typeof SCOPES];
  if (scopeArg !== undefined && !workspace) return { error: '--scope needs --workspace' };
  if (apply && restoreFile) return { error: '--apply and --restore are two runs' };
  if ((apply || restoreFile) && !workspace) return { error: '--apply and --restore need --workspace' };
  // CVL-949: only the scoped relabel is applied; a whole one (every field, every drift) is a dry run only.
  if (apply && !scope) return { error: '--apply needs --scope product-sync-paid or app-referrer' };
  const maxChanges = maxArg === undefined ? undefined : Number(maxArg);
  if (apply && (maxChanges === undefined || !Number.isInteger(maxChanges) || maxChanges < 0)) {
    return { error: '--apply needs --max-changes <N> (the approved dry run count)' };
  }
  if (apply && !backupFile) return { error: '--apply needs --backup <file>' };
  // --any-hour: the owner's explicit override of the off-peak window for one run (CVL-340 relabel, 2026-10-17).
  if ((apply || restoreFile) && !argv.includes('--any-hour') && (hourUtc < 2 || hourUtc >= 4)) {
    return { error: `--apply and --restore run only 02:00–04:00 UTC (now ${hourUtc}:xx UTC)` };
  }
  if (restoreFile) return { statementTimeoutS, ...sized, mode: 'restore', workspace: workspace!, restoreFile };
  if (apply) {
    // 'wx': an existing file is never overwritten, so an earlier run's backup survives a second apply.
    return {
      statementTimeoutS, ...sized, mode: 'apply', workspace: workspace!, scope: scope!, maxChanges: maxChanges!,
      backup: { file: backupFile!, flag: 'wx' }, ...(eventsFor ? { eventsFor } : {}),
    };
  }
  return { statementTimeoutS, ...sized, mode: 'dry-run', ...(workspace ? { workspace } : {}), ...(scope ? { scope } : {}) };
}
