import { ERASE_BUCKETS, type OutsideSystems, type StorageBucket } from './gdpr-outside';
import { REC_PACK_BUDGET_MS, REC_PACK_LOCK_SETTLE_MS, type RecPackLock } from './rec-pack';

/**
 * CVL-499 S1c: the replay re-list after a workspace erase, the step erase-owed.ts runs for each owed site.
 *
 * WHY A RE-LIST. The rec1 packer reads a recording, then writes its pack.json.br later, through the day. A pack
 * written after the erase's first listing would outlive the erase. Once the rows are gone no packer can start that
 * recording again, so the site's replay folders are listed again and emptied (shopify-compliance.ts deleteFolder does
 * the same).
 *
 * UNDER THE PACKER LOCK (review M1). A packer that wrote a pack and then stopped before stamping or removing it (a lost
 * lock, a size check, a DB error, a kill) leaves it behind. The re-list takes the same rec1 lock every packer runs
 * under (rec-pack.ts withRecPackLock, key REC_PACK_LOCK_KEY), so no packer is writing while the final listing runs.
 * The erase itself waits only ERASE_TRY_LOCK_WAIT_MS for it; the worker (scripts/erase-owed-sweep.ts) waits a whole
 * day packer's run, ERASE_LOCK_WAIT_MS. Either way, a lock still held leaves the site owed, never "stopped".
 */

/** How many times a folder is listed again before one that will not empty stays owed. */
export const ERASE_RELIST_ROUNDS = 5;
/** The worker's wait for the packer lock: one day packer's whole run (budget plus its settle) and a settle of our own. */
export const ERASE_LOCK_WAIT_MS = REC_PACK_BUDGET_MS + 2 * REC_PACK_LOCK_SETTLE_MS;
export const ERASE_LOCK_RETRY_MS = 15_000;
/** The erase's own try after its commit (owner, 2026-10-29: seconds, not minutes): then the site is the worker's. */
export const ERASE_TRY_LOCK_WAIT_MS = 10_000;
export const ERASE_TRY_LOCK_RETRY_MS = 5_000;

export interface LockWait { waitMs?: number; retryMs?: number }

/** The workspaces' objects in a bucket the database keeps no list of (replays, reviews). Storage not
 *  configured → not listed (an apply then refuses); a missing bucket → none. */
export async function listObjects(
  s: OutsideSystems, bucket: StorageBucket, workspaceIds: readonly string[], prefixes: (ws: string) => string[],
): Promise<{ paths: string[]; listed: boolean; error?: string }> {
  if (workspaceIds.length === 0) return { paths: [], listed: true };
  if (!s.storage) return { paths: [], listed: false };
  const paths: string[] = [];
  for (const ws of workspaceIds) {
    for (const prefix of prefixes(ws)) {
      const res = await s.storage.listPrefix(bucket, prefix);
      if (!res.ok) return { paths, listed: false, error: res.detail };
      paths.push(...res.paths);
    }
  }
  return { paths, listed: true };
}

/**
 * Runs `fn` under the packer lock, asking again every `retryMs` while a packer holds it, until `waitMs`.
 * `{ held }` says why it did not run: the lock still held, or the lock itself failing.
 */
export async function underPackerLock<T>(
  lock: RecPackLock, fn: (signal: AbortSignal) => Promise<T>, wait: LockWait,
): Promise<{ ran: true; value: T } | { ran: false; held: string }> {
  const waitMs = wait.waitMs ?? ERASE_LOCK_WAIT_MS;
  const deadline = Date.now() + waitMs;
  for (;;) {
    let out: { value: T } | null;
    try {
      // withRecPackLock answers null while a packer holds the lock; the box tells that apart from fn's own value.
      out = await lock(async (signal) => ({ value: await fn(signal) }));
    } catch (error) {
      return { ran: false, held: `the re-list under the rec1 packer lock failed: ${String((error as Error)?.message ?? error).slice(0, 200)}` };
    }
    if (out) return { ran: true, value: out.value };
    if (Date.now() >= deadline) return { ran: false, held: `a rec1 packer held the lock for ${Math.round(waitMs / 1000)} s` };
    await new Promise((resolve) => setTimeout(resolve, wait.retryMs ?? ERASE_LOCK_RETRY_MS));
  }
}

/**
 * Lists `prefixes` in the replays bucket and deletes until they are empty, inside the packer lock (`signal` aborts when
 * it is lost). null when empty; otherwise why not. `del` deletes one batch and answers null, or why it failed.
 */
export async function relistPrefixes(
  storage: NonNullable<OutsideSystems['storage']>, prefixes: readonly string[], signal: AbortSignal,
  del: (paths: string[]) => Promise<string | null>,
): Promise<string | null> {
  for (let round = 0; ; round++) {
    if (signal.aborted) return 'the rec1 packer lock was lost during the re-list';
    const paths: string[] = [];
    for (const prefix of prefixes) {
      const res = await storage.listPrefix(ERASE_BUCKETS.replays, prefix);
      if (!res.ok) return `listing ${prefix} failed: ${res.detail}`.slice(0, 300);
      paths.push(...res.paths);
    }
    if (paths.length === 0) return null;
    if (round >= ERASE_RELIST_ROUNDS) return `${paths.length} object(s) still listed after ${ERASE_RELIST_ROUNDS} rounds`;
    const failed = await del(paths);
    if (failed) return failed;
  }
}
