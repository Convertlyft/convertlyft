import type { PgDriver } from './driver';
import { ERASE_BUCKETS, REPLAY_PREFIXES, type CallOutcome, type OutsideSystems } from './gdpr-outside';
import { relistPrefixes, underPackerLock, type LockWait } from './gdpr-relist';
import type { RecPackLock } from './rec-pack';
import { eraseColdSubject } from './events-read';
import type { ReplayObjectStore } from './replay-store';

/**
 * CVL-499 S1c, owner redesign (2026-10-29): what an erase still owes outside the database, as durable rows (0501).
 *
 *   queueOwed   in the erase's own transaction (gdpr-run.ts): one replay_storage row per erased site, with exactly the
 *               prefixes the re-list covers (REPLAY_PREFIXES: <ws>/, rec/<ws>/, assets/<ws>/, events/<ws>/), and one auth_user row
 *               per GoTrue user an account erase deletes. A database erase that fails takes them with it.
 *   tryOwed     one try at items: the GoTrue users first, then each site's folders under the rec1 packer lock. A
 *               finished item gets done_at; any other bumps attempts and keeps last_error. Every call is idempotent
 *               (a 404 or a missing object counts as gone), so trying again is always safe.
 *   owedItems   what is still owed, oldest first (one erase's, given its audit id).
 *   staleOwed   what has been owed for more than OWED_STALE_HOURS: scripts/erase-owed-sweep.ts fails its marker on it.
 * The erase tries once after its commit, with a short wait for the lock, and then reports success; nothing a caller
 * does with that success can drop an item. The worker drains the rest hourly.
 * An item that can never finish (a refused subject, a site that exists again) stays owed and fails the worker's marker.
 * A person who has checked why dismisses it by hand; done_at takes it off the marker:
 *   update erase_owed set done_at = now(), last_error = 'dismissed: <reason>' where id = '<item id>';
 */

/** 'events_cold' (CVL-582 S17c): a shopper's ids to erase from the site's dropped months (events-read.ts eraseColdSubject). */
export type OwedKind = 'replay_storage' | 'auth_user' | 'events_cold';
export interface OwedItem { id: string; kind: OwedKind; subject: Record<string, unknown>; audit_id: string }

/** An item owed longer than this fails the worker's marker, so the alerter pages (2 failed runs in a row). */
export const OWED_STALE_HOURS = 24;
/** Items one worker run takes, oldest first; the rest wait an hour. */
export const OWED_BATCH = 200;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Writes what an erase owes. Call it inside the erase's transaction, with the erase's admin_audit root. */
export async function queueOwed(tx: PgDriver, auditId: string, workspaceIds: readonly string[], userIds: readonly string[]): Promise<OwedItem[]> {
  const want: { kind: OwedKind; subject: Record<string, unknown> }[] = [
    ...workspaceIds.map((ws) => ({ kind: 'replay_storage' as const, subject: { workspace_id: ws, prefixes: REPLAY_PREFIXES(ws) } })),
    ...userIds.map((user) => ({ kind: 'auth_user' as const, subject: { user_id: user } })),
  ];
  const out: OwedItem[] = [];
  for (const w of want) {
    const [row] = await tx.query<{ id: string }>(
      'insert into erase_owed (kind, subject, audit_id) values ($1, $2::jsonb, $3::uuid) returning id::text as id',
      [w.kind, JSON.stringify(w.subject), auditId]);
    out.push({ id: row!.id, kind: w.kind, subject: w.subject, audit_id: auditId });
  }
  return out;
}

/** How one outside call is made: null when it finished, otherwise why not. The erase wraps each call in its
 *  intent/outcome audit rows (gdpr-run.ts); the worker calls straight (`directCall`). */
export type OwedCall = (system: 'gotrue' | 'storage.replays', target: string, items: number, call: (key: string) => Promise<CallOutcome[]>) => Promise<string | null>;

export const directCall: OwedCall = async (system, target, _items, call) => {
  let outcomes: CallOutcome[];
  try {
    outcomes = await call(`erase-owed:${system}:${target}`);
  } catch (err) {
    return `${system}: ${err instanceof Error ? err.message.slice(0, 200) : 'call failed'}`;
  }
  const bad = outcomes.filter((o) => !o.ok);
  return bad.length === 0 ? null : `${system}: ${bad.length} failed (${bad[0]!.detail ?? `status ${bad[0]!.status ?? 'none'}`})`;
};

export interface TryOwedOptions {
  systems: OutsideSystems;
  /** The rec1 packer lock the re-list runs under; null leaves every site owed. */
  packerLock: RecPackLock | null;
  wait: LockWait;
  call?: OwedCall;
  /** CVL-582 S17c: the store the cold archive is in; null leaves every events_cold item owed. */
  coldStore?: ReplayObjectStore | null;
}

/** One try at `items`. Answers which finished and which are still owed (each settled in erase_owed). */
export async function tryOwed(db: PgDriver, items: readonly OwedItem[], o: TryOwedOptions): Promise<{ done: string[]; left: string[] }> {
  const call = o.call ?? directCall;
  const done: string[] = [];
  const left: string[] = [];
  const settled = new Set<string>();
  const settle = async (id: string, error: string | null) => {
    settled.add(id);
    if (error === null) {
      await db.exec('update erase_owed set done_at = now(), attempts = attempts + 1, last_error = null where id = $1::uuid', [id]);
      done.push(id);
    } else {
      await db.exec('update erase_owed set attempts = attempts + 1, last_error = $2 where id = $1::uuid', [id, error.slice(0, 500)]);
      left.push(id);
    }
  };

  for (const item of items.filter((i) => i.kind === 'auth_user')) {
    const user = item.subject.user_id;
    const gotrue = o.systems.gotrue;
    if (typeof user !== 'string' || !UUID_RE.test(user)) await settle(item.id, 'its subject names no GoTrue user id (a uuid)');
    else if (!gotrue) await settle(item.id, 'gotrue is not configured (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)');
    else await settle(item.id, await call('gotrue', user, 1, async (key) => [await gotrue.deleteUser(user, key)]));
  }

  for (const item of items.filter((i) => i.kind === 'events_cold')) {
    const { workspace_id: ws, ids } = item.subject as { workspace_id?: unknown; ids?: unknown };
    if (typeof ws !== 'string' || !UUID_RE.test(ws)) await settle(item.id, 'its subject names no workspace id (a uuid)');
    else if (!Array.isArray(ids) || ids.length === 0 || ids.some((x) => typeof x !== 'string' || x === '')) await settle(item.id, 'its subject names no visitor or session ids');
    else if (!o.coldStore) await settle(item.id, 'storage is not configured (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)');
    else {
      const err = await eraseColdSubject(db, o.coldStore, ws, ids as string[]).then(() => null, (e: unknown) => `events_cold: ${e instanceof Error ? e.message.slice(0, 200) : 'failed'}`);
      await settle(item.id, err);
    }
  }

  const sites: { id: string; ws: string; prefixes: string[] }[] = [];
  for (const item of items.filter((i) => i.kind === 'replay_storage')) {
    const why = await siteRefusal(db, item.subject);
    if (why) await settle(item.id, why);
    else sites.push({ id: item.id, ws: item.subject.workspace_id as string, prefixes: item.subject.prefixes as string[] });
  }
  if (sites.length === 0) return { done, left };
  const storage = o.systems.storage;
  if (!storage || !o.packerLock) {
    const why = !storage ? 'storage is not configured (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)' : 'no rec1 packer lock connection';
    for (const s of sites) await settle(s.id, why);
    return { done, left };
  }
  const res = await underPackerLock(o.packerLock, async (signal) => {
    for (const s of sites) {
      // Asked again under the lock: the wait for it can be minutes, and a site re-created with this id meanwhile (a
      // restore, hand SQL) must keep its objects. It stays owed with why.
      const why = await siteRefusal(db, { workspace_id: s.ws, prefixes: s.prefixes });
      await settle(s.id, why ?? await relistPrefixes(storage, s.prefixes, signal, (paths) =>
        call('storage.replays', s.ws, paths.length, (key) => storage.deleteObjects(ERASE_BUCKETS.replays, paths, key))));
    }
  }, o.wait);
  if (!res.ran) for (const s of sites) if (!settled.has(s.id)) await settle(s.id, res.held);
  return { done, left };
}

/** Why a replay item must not be listed: anything but an erased site's own prefixes could reach other sites' objects
 *  ('' lists the whole bucket). Every prefix must be one of REPLAY_PREFIXES(ws), once; an item queued before CVL-582
 *  S17b added `events/<ws>/` (three prefixes) is still the site's own. null when it may. */
async function siteRefusal(db: PgDriver, subject: Record<string, unknown>): Promise<string | null> {
  const ws = subject.workspace_id;
  if (typeof ws !== 'string' || !UUID_RE.test(ws)) return 'its subject names no workspace id (a uuid)';
  const want = REPLAY_PREFIXES(ws);
  const got = subject.prefixes;
  if (!Array.isArray(got) || got.length === 0 || new Set(got).size !== got.length || got.some((p) => !want.includes(p))) {
    return `its prefixes are not the site's replay prefixes (${want.join(', ')})`;
  }
  const [row] = await db.query<{ n: number }>('select count(*)::int as n from workspaces where id = $1::uuid', [ws]);
  return (row?.n ?? 0) > 0 ? "the site still exists: only an erased site's replays are re-listed" : null;
}

/** What is still owed, oldest first; one erase's only, given its audit id. */
export async function owedItems(db: PgDriver, opts: { auditId?: string; limit?: number } = {}): Promise<OwedItem[]> {
  return db.query<OwedItem>(
    `select id::text, kind, subject, audit_id::text from erase_owed
      where done_at is null and ($1::uuid is null or audit_id = $1::uuid)
      order by created_at, id limit $2`,
    [opts.auditId ?? null, opts.limit ?? OWED_BATCH]);
}

/** One erase's items: how many it wrote and how many are still owed. */
export async function auditOwed(db: PgDriver, auditId: string): Promise<{ total: number; owed: number }> {
  const [row] = await db.query<{ total: number; owed: number }>(
    `select count(*)::int as total, count(*) filter (where done_at is null)::int as owed from erase_owed where audit_id = $1::uuid`, [auditId]);
  return row ?? { total: 0, owed: 0 };
}

export interface StaleOwed { id: string; kind: OwedKind; audit_id: string; attempts: number; last_error: string | null }

/** Items owed for more than OWED_STALE_HOURS, oldest first. */
export async function staleOwed(db: PgDriver): Promise<StaleOwed[]> {
  return db.query<StaleOwed>(
    `select id::text, kind, audit_id::text, attempts, last_error from erase_owed
      where done_at is null and created_at < now() - make_interval(hours => $1) order by created_at, id`,
    [OWED_STALE_HOURS]);
}
