/**
 * CVL-388 S20-3 — reports of the same problem are joined (errors-seer.md item 9; Sentry's rule: a new report is
 * merged into the old one, never the other way, and nothing is ever split silently).
 *
 * WHY THEY SPLIT. An exception is grouped by its type and the site's own frames (error-fingerprint.ts), and the
 * frames carry the function name. A minifier renames functions on every deploy, and some paths carry a build hash,
 * [removed when published: a note that named a real site or a private business detail]
 * (ir.produce, Eo.produce, Zo.produce, …), a web pixel's error as 10 (web-pixels@<hash>).
 *
 * THE RULE (deliberately narrow): same workspace, both exceptions, both open and not "not a problem", the SAME
 * words (title), the same owner, and the same file once the function name and any build hash are dropped
 * (`joinKey`). A report with no file is never joined on its words alone. A report the owner separated is never
 * joined again. The newer one joins the oldest; the activity row is the system's, `detail.auto`, and the page
 * says "We joined N reports of the same problem" with Separate beside each (the owner's unmerge).
 */
import type { PgDriver } from './driver';
import { mergeIssues, unmergeIssues } from './error-triage';
import { joinKey } from './error-name';

export { joinKey };

interface Candidate { fingerprint: string; title: string; owner: string; culprit: string | null; first_seen: string; separated: boolean }

const OPEN_EXCEPTIONS = `select g.fingerprint, g.title, g.owner, g.culprit, g.first_seen::text as first_seen,
    exists (select 1 from issue_activity a where a.workspace_id = g.workspace_id and a.fingerprint = g.fingerprint
      and a.kind = 'unmerge') as separated
  from issue_groups g
  where g.workspace_id = $1 and g.kind = 'exception' and g.merged_into is null
    and g.status not in ('resolved', 'ignored') and g.owner not in ('ours', 'browser', 'network')
    and ($2::text is null or g.title = $2)`;

const keyOf = (c: Candidate): string | null => {
  const k = joinKey(c.culprit);
  return k === null ? null : `${c.owner}\u0000${c.title}\u0000${k}`;
};
const older = (a: Pick<Candidate, 'first_seen' | 'fingerprint'>, b: Pick<Candidate, 'first_seen' | 'fingerprint'>): number =>
  (a.first_seen < b.first_seen ? -1 : a.first_seen > b.first_seen ? 1 : a.fingerprint < b.fingerprint ? -1 : 1);

async function joinWithin(driver: PgDriver, workspaceId: string, rows: Candidate[], at: string, only: string | null): Promise<Map<string, string>> {
  const sets = new Map<string, Candidate[]>();
  for (const r of rows) {
    const k = keyOf(r);
    if (k === null) continue;
    sets.set(k, [...(sets.get(k) ?? []), r]);
  }
  const joined = new Map<string, string>();
  for (const set of sets.values()) {
    if (set.length < 2) continue;
    const [target, ...rest] = set.sort(older);
    for (const source of rest) {
      if (source.separated || (only !== null && source.fingerprint !== only)) continue;
      const done = await mergeIssues(driver, workspaceId, source.fingerprint, target!.fingerprint, at, {
        actor: 'system', detail: { auto: true, why: 'same words, same file' },
      });
      if (done.ok) joined.set(source.fingerprint, target!.fingerprint);
    }
  }
  return joined;
}

/** Every open duplicate a workspace holds, joined into its oldest. Safe to run again. */
export async function joinDuplicates(driver: PgDriver, workspaceId: string, at: string): Promise<{ joined: number }> {
  const rows = await driver.query<Candidate>(OPEN_EXCEPTIONS, [workspaceId, null]);
  return { joined: (await joinWithin(driver, workspaceId, rows, at, null)).size };
}

/** A group ingest just created (`title` is its own): joined into the oldest open report of the same problem. Its target, or null. */
export async function joinNewGroup(driver: PgDriver, workspaceId: string, fingerprint: string, title: string, at: string): Promise<string | null> {
  const rows = await driver.query<Candidate>(OPEN_EXCEPTIONS, [workspaceId, title]);
  if (!rows.some((r) => r.fingerprint === fingerprint) || rows.length < 2) return null;
  return (await joinWithin(driver, workspaceId, rows, at, fingerprint)).get(fingerprint) ?? null;
}

/**
 * CVL-779 item 1 (owner decision 30 Oct, CVL-620 PR 2): a failed load the file check placed `network` (it loads on
 * re-fetch, owner_reason resource_loads) is one report per host and file type, with the count of them all, not one per
 * address. Measured 3 Nov: one site's 7,104 such rows were 10 host + file-type groups. A file that is really broken
 * (4xx/5xx on re-fetch) stays one per address: only resource_loads rows join. The same join as above: the newer joins the
 * oldest through mergeIssues (the room counts a joined report's events on its target), the activity row says the system
 * did it, and one the owner separated is never joined again. Behind JOIN_NETWORK_LOADS_FLAG (default off, the sweep).
 */
export const JOIN_NETWORK_LOADS_FLAG = 'errors_join_network_loads';
/** Joins per workspace per run: a site with thousands converges over sweeps, and a sweep stays inside its deadline. */
export const NETWORK_JOINS_PER_RUN = 200;
/** The marker on every join this makes (issue_activity merge, actor system): what undoNetworkJoins undoes, and only that. */
export const NETWORK_JOIN_WHY = 'same host and file type, loads on re-fetch';

/** `host|ext` of a failed load's address; null with no http(s) address or no file type (such a load is never joined). */
export function networkLoadKey(title: string): string | null {
  let u: URL;
  try {
    u = new URL(title);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const ext = /\.([A-Za-z0-9]{1,8})$/.exec(u.pathname)?.[1];
  return ext ? `${u.hostname}|${ext.toLowerCase()}` : null;
}

const NETWORK_LOADS = `select g.fingerprint, g.title, g.first_seen::text as first_seen,
    exists (select 1 from issue_activity a where a.workspace_id = g.workspace_id and a.fingerprint = g.fingerprint
      and a.kind = 'unmerge') as separated
  from issue_groups g
  where g.workspace_id = $1 and g.kind = 'resource' and g.owner = 'network' and g.owner_reason = 'resource_loads'
    and g.merged_into is null
    -- Review of #2192 (MEDIUM): only loads still in the file check's set-aside state. One the owner brought back, or
    -- resolved, is their decision: never joined, and never a target.
    and g.status = 'ignored' and g.substatus = 'forever'`;

/** Every network-placed load of a workspace joined into the oldest of its host and file type, at most `cap` this run;
 *  `left` is how many wait for the next. Safe to run again. */
export async function joinNetworkLoads(
  driver: PgDriver, workspaceId: string, at: string, opts: { cap?: number; signal?: AbortSignal } = {},
): Promise<{ joined: number; left: number }> {
  const cap = opts.cap ?? NETWORK_JOINS_PER_RUN;
  const rows = await driver.query<{ fingerprint: string; title: string; first_seen: string; separated: boolean }>(NETWORK_LOADS, [workspaceId]);
  const sets = new Map<string, typeof rows>();
  for (const r of rows) {
    // Review of #2192: a load the owner separated is out of the sets entirely, so it is never a source nor a target.
    const k = r.separated ? null : networkLoadKey(r.title);
    if (k !== null) sets.set(k, [...(sets.get(k) ?? []), r]);
  }
  let joined = 0;
  let left = 0;
  for (const set of sets.values()) {
    if (set.length < 2) continue;
    const [target, ...rest] = set.sort(older);
    for (const source of rest) {
      if (joined >= cap || opts.signal?.aborted) {
        left += 1;
        continue;
      }
      const done = await mergeIssues(driver, workspaceId, source.fingerprint, target!.fingerprint, at, {
        actor: 'system', detail: { auto: true, why: NETWORK_JOIN_WHY },
      });
      if (done.ok) joined += 1;
    }
  }
  return { joined, left };
}

/** The joins the sweep made that still stand: the row's latest merge or unmerge is the sweep's own merge, into the group it
 *  is still merged into. A join the owner made, or one they moved since, is not one of these. */
const SWEEP_JOINS = `select g.fingerprint from issue_groups g
  where g.workspace_id = $1 and g.merged_into is not null
    and exists (select 1 from issue_activity a
      where a.workspace_id = g.workspace_id and a.fingerprint = g.fingerprint and a.kind = 'merge' and a.actor = 'system'
        and a.detail->>'why' = $2 and a.to_value = g.merged_into
        and not exists (select 1 from issue_activity b
          where b.workspace_id = a.workspace_id and b.fingerprint = a.fingerprint and b.kind in ('merge', 'unmerge') and b.at > a.at))
  order by g.fingerprint`;

/**
 * Review of #2192 (Orch): the bulk undo of joinNetworkLoads (scripts/errors-unjoin-network.ts). Every join the sweep made
 * that still stands is unmerged, by the system, and its unmerge row keeps it from joining again; the owner's own joins
 * are left alone. A dry run (`apply` false) counts and writes nothing. Run with the switch off first, so the sweep does not
 * join anything new meanwhile.
 * ponytail: a row the OWNER had merged into a load before the sweep joined that load stays re-pointed to the group
 * (mergeIssues moves it); none existed on 3 Nov, and Separate restores one by hand.
 */
export async function undoNetworkJoins(driver: PgDriver, workspaceId: string, at: string, apply: boolean): Promise<{ sweep_joins: number; undone: number }> {
  const rows = await driver.query<{ fingerprint: string }>(SWEEP_JOINS, [workspaceId, NETWORK_JOIN_WHY]);
  let undone = 0;
  if (apply) {
    for (const r of rows) {
      if (await unmergeIssues(driver, workspaceId, r.fingerprint, at, { actor: 'system', detail: { auto: true, why: `undo: ${NETWORK_JOIN_WHY}` } })) undone += 1;
    }
  }
  return { sweep_joins: rows.length, undone };
}
