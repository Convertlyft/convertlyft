import type { PgDriver } from './driver';
import type { OutsideSystems } from './gdpr-outside';
import type { RecPackLock } from './rec-pack';
import type { LockWait } from './gdpr-relist';
import { runGdpr } from './gdpr-run';
import { eraseShopper, exportShopper, findShopperVisitors, shopperReplayObjects } from './shopify-shopper';

/**
 * The processor behind Shopify's mandatory compliance webhooks (0337; owner
 * decisions 2026-10-15). The app only queues a request (shopify_compliance_requests);
 * this drains the queue on the Railway cron fleet, inside Shopify's 30 days.
 *
 * TWO CONNECTIONS. `books` is the fleet's cvl_cron: it reads the queue and the
 * shop -> workspace map and writes only completed_at, result and payload.
 * `eraser` is cvl_eraser with the system admin (gdpr-eraser.ts openEraser): it
 * runs every read of a shopper and every erase.
 *
 *   shop/redact            runGdpr on the shop's account when the account holds
 *                          no other workspace (D10), else on the workspace.
 *   customers/redact       the shop's workspace searched by Shopify's customer id
 *                          (visitors.external_id 'shopify:<id>') and by the
 *                          payload's email, any case; every match erased and its
 *                          packed replay bytes deleted from Storage.
 *   customers/data_request the same search; the export is stored on the request
 *                          for the merchant to download in the app.
 *
 * Every customers/* result says what was searched, matches or not. A finished
 * request keeps only ids in its payload (contact fields scrubbed), and an
 * export is purged (result nulled) 30 days after it was made. A request that
 * fails stays open and is retried next run.
 */

const BATCH = 25;
const EXPORT_KEEP_DAYS = 30;

interface Request {
  id: string;
  shop_domain: string;
  topic: 'customers/data_request' | 'customers/redact' | 'shop/redact';
  payload: { customer?: { id?: number | string; email?: string | null }; orders_to_redact?: unknown; data_request?: unknown };
  /** Open requests only: replay objects an earlier run erased the rows of but could not delete yet, and what
   *  that run erased (CVL-462 row 14). */
  result?: { replay_leftovers?: string[]; erased?: { matched: number; counts?: Record<string, number> } } | null;
}

export interface ComplianceDeps {
  books: PgDriver;
  eraser: PgDriver;
  actorId: string;
  systems: OutsideSystems;
  /** CVL-499 S1c: the rec1 packer lock a shop erase's cleanup try re-lists replays under (runGdpr). */
  packerLock: RecPackLock | null;
  /** How long that try waits for the lock (runGdpr's default; tests shorten it). */
  lockWait?: LockWait;
  /** CVL-839 P1b: a redact whose day-row steps take longer than this is reported as slow (default DAY_STEPS_ALERT_MS). */
  dayStepsAlertMs?: number;
  /** CVL-839 P1b: the redact's step clock (eraseShopper's default; tests inject one). */
  clock?: () => number;
  log: (line: string) => void;
}

export interface ComplianceRun {
  done: number;
  failed: string[];
  /** CVL-839 P1b: completed redacts whose day-row steps passed the threshold: the cron alerts on them. */
  slow: string[];
  purged: number;
}

/** CVL-839 P1b (BL #2645): a redact's day-row steps past this alert, so their growth is bounded before it hurts. */
export const DAY_STEPS_ALERT_MS = 30_000;

async function shopWorkspaceId(books: PgDriver, shop: string): Promise<string | null> {
  const [row] = await books.query<{ workspace_id: string }>('SELECT workspace_id FROM shopify_shops WHERE shop_domain = $1', [shop]);
  return row?.workspace_id ?? null;
}

/** Only ids survive in a finished request. */
function scrubbed(r: Request): Record<string, unknown> {
  if (r.topic === 'shop/redact') return r.payload as Record<string, unknown>;
  return {
    customer_id: r.payload.customer?.id ?? null,
    ...(r.payload.orders_to_redact !== undefined ? { orders_to_redact: r.payload.orders_to_redact } : {}),
    ...(r.payload.data_request !== undefined ? { data_request: r.payload.data_request } : {}),
  };
}

async function shopRedact(deps: ComplianceDeps, r: Request): Promise<Record<string, unknown>> {
  const ws = await shopWorkspaceId(deps.books, r.shop_domain);
  if (!ws) return { erased: null, note: 'already erased' };
  const [acct] = await deps.eraser.query<{ id: string; sites: number }>(
    `SELECT w.billing_account_id AS id,
            (SELECT count(*)::int FROM workspaces o WHERE o.billing_account_id = w.billing_account_id) AS sites
       FROM workspaces w WHERE w.id = $1`,
    [ws],
  );
  const whole = acct?.id && acct.sites === 1;
  const lines: string[] = [];
  const out = await runGdpr(deps.eraser, {
    mode: 'apply',
    target: whole ? { account: acct.id } : { workspace: ws },
    actorId: deps.actorId,
    reason: `Shopify shop/redact for ${r.shop_domain}`,
    systems: deps.systems,
    packerLock: deps.packerLock,
    ...(deps.lockWait ? { lockWait: deps.lockWait } : {}),
    log: (l) => lines.push(l),
  });
  if (out.exitCode !== 0) {
    // CVL-385: the step it stopped at and its failing line; the last lines are the long MANUAL notes. A database
    // failure's line holds the statement error, which can echo row values (customer data): a fixed string instead.
    const cause = out.stoppedAt === 'database'
      ? 'database step failed'
      : lines.find((l) => /^REFUSED: | [1-9]\d* failed/.test(l)) ?? lines.slice(-3).join(' | ');
    throw new Error(`runGdpr exit ${out.exitCode}${out.stoppedAt ? ` (stopped at ${out.stoppedAt})` : ''}: ${cause}`);
  }
  return { erased: whole ? 'account' : 'workspace', audit_id: out.auditId };
}

/**
 * A rec1 recording's object_path is its session folder (rec-ingest.ts recSessionPrefix), one file per
 * upload under it (CVL-384 S1). Deletes everything listed, re-listing until the folder is empty; a
 * failed list or delete, or a folder that will not empty, is a leftover and the request retries.
 */
async function deleteFolder(storage: OutsideSystems['storage'], prefix: string, requestId: string): Promise<boolean> {
  if (!storage) return false;
  for (let round = 0; round < 5; round++) {
    const listed = await storage.listPrefix('replays', prefix);
    if (!listed.ok) return false;
    if (listed.paths.length === 0) return true;
    const outcomes = await storage.deleteObjects('replays', listed.paths, `shopify-redact:${requestId}:${prefix}:${round}`);
    if (outcomes.some((o) => !o.ok)) return false;
  }
  return false;
}

async function customer(deps: ComplianceDeps, r: Request): Promise<Record<string, unknown>> {
  const customerId = r.payload.customer?.id;
  const email = r.payload.customer?.email?.trim() || undefined;
  const externalId = customerId != null && String(customerId) !== '' ? `shopify:${customerId}` : undefined;
  const searched = { external_id: externalId ?? null, email: Boolean(email) };
  // CVL-400 (DB-161): files an earlier run could not delete. Its rows are already gone, so the
  // search below finds no shopper; the request completes only once these are deleted too.
  const carried = r.topic === 'customers/redact' ? (r.result?.replay_leftovers ?? []) : [];
  if (carried.length) await deleteReplays(deps, r, carried, r.result?.erased);
  // A retry finds no shopper (the rows went on the run that wrote these): the result says what that run erased.
  const earlier = r.topic === 'customers/redact' && r.result?.erased ? { earlier: r.result.erased, replay_leftovers_deleted: carried.length } : {};
  const ws = await shopWorkspaceId(deps.books, r.shop_domain);
  if (!ws) return { searched, matched: 0, note: 'shop already erased', ...earlier };

  const ids = await findShopperVisitors(deps.eraser, ws, { externalId, email });
  deps.log(`${r.topic} ${r.shop_domain}: searched external_id=${searched.external_id ?? '-'} email=${searched.email}; ${ids.length} visitor(s)`);
  if (ids.length === 0) return { searched, matched: 0, note: 'no shopper-identifying data held', ...earlier };

  if (r.topic === 'customers/data_request') {
    return { searched, matched: ids.length, export: await exportShopper(deps.eraser, ws, ids) };
  }
  // The files are written down on the open request BEFORE the rows go, so no crash or failed write between
  // the erase and the deletes can leave files nobody will look for (review). A file recorded in the moment
  // between this read and the erase is still in erased.replayObjects below; only a crash in that moment misses it.
  // Only the paths here: nothing is erased yet. An earlier run's record (if any) is kept.
  await noteLeftovers(deps, r, await shopperReplayObjects(deps.eraser, ws, ids), r.result?.erased);
  const erased = await eraseShopper(deps.eraser, ws, ids, r.id, deps.clock);
  await deleteReplays(deps, r, erased.replayObjects, { matched: ids.length, counts: erased.counts });
  return { searched, matched: ids.length, counts: erased.counts, replay_objects: erased.replayObjects.length, day_steps_ms: erased.dayStepsMs, ...earlier };
}

/** What a retry must still delete, on the open request (`cvl_cron` may update `result`, 0337). */
async function noteLeftovers(deps: ComplianceDeps, r: Request, paths: readonly string[], erased?: { matched: number; counts?: Record<string, number> }): Promise<void> {
  if (paths.length === 0) return;
  await deps.books.exec('UPDATE shopify_compliance_requests SET result = $2 WHERE id = $1 AND completed_at IS NULL', [r.id, JSON.stringify({ replay_leftovers: paths, ...(erased ? { erased } : {}) })]);
}

/** Deletes each object or rec1 folder; any left over is written on the open request, then retried. */
async function deleteReplays(deps: ComplianceDeps, r: Request, paths: readonly string[], erased?: { matched: number; counts?: Record<string, number> }): Promise<void> {
  const storage = deps.systems.storage;
  const leftovers: string[] = [];
  for (const path of paths) {
    const gone = path.endsWith('/')
      ? await deleteFolder(storage, path, r.id)
      : Boolean(storage && (await storage.deleteObject('replays', path, `shopify-redact:${r.id}:${path}`)).ok);
    if (!gone) leftovers.push(path);
  }
  if (leftovers.length === 0) return;
  await noteLeftovers(deps, r, leftovers, erased);
  throw new Error(`replay objects not deleted (${leftovers.length}); rows erased, retrying`);
}

export async function processComplianceQueue(deps: ComplianceDeps): Promise<ComplianceRun> {
  const open = await deps.books.query<Request>(
    `SELECT id, shop_domain, topic, payload, result FROM shopify_compliance_requests
      WHERE completed_at IS NULL ORDER BY received_at LIMIT ${BATCH}`,
  );
  let done = 0;
  const failed: string[] = [];
  const slow: string[] = [];
  const limit = deps.dayStepsAlertMs ?? DAY_STEPS_ALERT_MS;
  for (const r of open) {
    try {
      const result = r.topic === 'shop/redact' ? await shopRedact(deps, r) : await customer(deps, r);
      await deps.books.exec(
        'UPDATE shopify_compliance_requests SET completed_at = now(), result = $2, payload = $3 WHERE id = $1',
        [r.id, JSON.stringify(result), JSON.stringify(scrubbed(r))],
      );
      done += 1;
      const ms = (result as { day_steps_ms?: number }).day_steps_ms;
      if (typeof ms === 'number' && ms > limit) slow.push(`${r.id} ${r.topic}: erased, but its day-row steps took ${ms} ms (over ${limit}): bound them to the shopper's days`);
    } catch (error) {
      failed.push(`${r.id} ${r.topic}: ${(error as Error).message}`);
    }
  }
  const purged = await deps.books.query<{ id: string }>(
    `UPDATE shopify_compliance_requests SET result = NULL
      WHERE topic = 'customers/data_request' AND result IS NOT NULL
        AND completed_at < now() - interval '${EXPORT_KEEP_DAYS} days'
      RETURNING id`,
  );
  return { done, failed, slow, purged: purged.length };
}
