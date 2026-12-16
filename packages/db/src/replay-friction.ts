import type { PgDriver } from './driver';

/**
 * E8 (SPEED-SCALE-BUILD) — a friction score per recording, against the site's own normal.
 *
 * For each signal, the visit's count divided by the site's mean per recording over the last
 * 30 days (floored, so a site with almost no frustration does not turn one dead click into a
 * siren), then weighted and summed. 0 means none of these happened. The numbers are counts of
 * the visit's own events; nothing is estimated.
 *
 * Runs in the replay-friction Railway job (scripts/replay-friction.ts), never on ingest: one
 * statement per site, touching only recordings not scored since they last grew.
 *
 * CVL-632 (CVA-58): each recording keeps its counts (friction_counts, 0519), so a run reads the events of the
 * recordings it scores and nothing else, and the site's normal is the mean of the kept counts. It re-read every
 * [removed when published: a note that named a real site or a private business detail]
 */

/** The signals and their weights: rage and errors weigh most, a dead click least. */
export const FRICTION_SIGNALS = [
  { keys: ['rageclick'], weight: 3 },
  { keys: ['exception'], weight: 2 },
  { keys: ['form_abandon'], weight: 2 },
  { keys: ['dead_click', 'dead_swipe'], weight: 1.5 },
] as const;

/** A site mean below this counts as this (per recording), so rare signals do not explode. */
export const FRICTION_MEAN_FLOOR = 0.1;

/** How far back a site's normal is measured, and how far back recordings are scored. */
export const FRICTION_WINDOW_DAYS = 30;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * 2026-10-30); a run has a few hundred, and the backlog after 0519 (every recording, 184k there) drains over runs.
 */
export const FRICTION_BATCH = 5_000;
/** No statement of the job runs past this. */
const FRICTION_TIMEOUT = '60s';
/** A batch that outruns the timeout is tried again at half its size, down to this. */
export const FRICTION_MIN_BATCH = 250;
const timedOut = (error: unknown) => (error as { code?: string } | null)?.code === '57014';

const quotedKeys = (keys: readonly string[]) => keys.map((k) => `'${k}'`).join(', ');
const signalCase = (i: number) => `count(*) filter (where e.event_key in (${quotedKeys(FRICTION_SIGNALS[i]!.keys)}))`;

/** A recording due a score: never counted, never scored, or grown since it was scored. */
const DUE = 'friction_counts is null or friction_scored_at is null or last_at > friction_scored_at';

/**
 * One statement: count the due recordings (a batch), take the site's normal from every kept count with these in place
 * of their old ones, then write counts and scores back. The events read are the signals' keys over a CONSTANT 31 days
 * (the window and the day before a recording's start), so the planner skips every older month of events_v2.
 */
export const SCORE_SITE_SQL = `
with due as (
  select session_id, started_at
    from replay_recordings
   where workspace_id = $1 and started_at >= now() - interval '${FRICTION_WINDOW_DAYS} days' and (${DUE})
   order by started_at desc
   limit $2
),
counts as (
  select d.session_id, array[${FRICTION_SIGNALS.map((_, i) => `${signalCase(i)}::real`).join(', ')}]::real[] as c
    from due d
    left join events_v2 e on e.workspace_id = $1 and e.session_id = d.session_id and not e.is_internal
      and e.event_key in (${quotedKeys(FRICTION_SIGNALS.flatMap((s) => s.keys))})
      and e.received_at >= now() - interval '${FRICTION_WINDOW_DAYS + 1} days'
      and e.received_at >= d.started_at - interval '1 day'
   group by d.session_id
),
pool as (
  select c from counts
  union all
  select r.friction_counts from replay_recordings r
   where r.workspace_id = $1 and r.started_at >= now() - interval '${FRICTION_WINDOW_DAYS} days' and r.friction_counts is not null
     and not exists (select 1 from due d where d.session_id = r.session_id)
),
normal as (
  select ${FRICTION_SIGNALS.map((_, i) => `greatest(avg(c[${i + 1}]), ${FRICTION_MEAN_FLOOR}) as m${i}`).join(', ')} from pool
)
update replay_recordings rr set friction_counts = c.c,
  friction_score = round((${FRICTION_SIGNALS.map((s, i) => `${s.weight} * c.c[${i + 1}] / n.m${i}`).join(' + ')})::numeric, 2)::real,
  friction_scored_at = now()
  from counts c cross join normal n
 where rr.workspace_id = $1 and rr.session_id = c.session_id
returning rr.session_id`;

/** Sites with a recording due a score (idle sites are skipped). */
export const SITES_TO_SCORE_SQL = `
select distinct workspace_id from replay_recordings
 where started_at >= now() - interval '${FRICTION_WINDOW_DAYS} days' and (${DUE})`;

export async function sitesToScore(db: Pick<PgDriver, 'query'>): Promise<string[]> {
  const rows = await db.query<{ workspace_id: string }>(SITES_TO_SCORE_SQL);
  return rows.map((r) => r.workspace_id);
}

/**
 * Score one batch of a site's due recordings; answers how many were written. Its own transaction, so a batch is kept
 * when the next one fails, and SET LOCAL ends with it (a session SET would stick to a pooled backend, CVA-60).
 * A batch cancelled by the timeout rolls back whole, and the next run would pick the same one (newest first), so the
 * site never moves on: it is tried again now at half the size, down to FRICTION_MIN_BATCH (Orch review of #1816).
 * ponytail: the next run starts at FRICTION_BATCH again; remember a site's size if the halving repeats every run.
 */
export async function scoreSite(db: PgDriver, workspaceId: string, opts: { batch?: number } = {}): Promise<number> {
  const batch = opts.batch ?? FRICTION_BATCH;
  try {
    return await db.transaction(async (tx) => {
      await tx.exec(`set local statement_timeout = '${FRICTION_TIMEOUT}'`);
      const rows = await tx.query<{ session_id: string }>(SCORE_SITE_SQL, [workspaceId, batch]);
      return rows.length;
    });
  } catch (error) {
    if (!timedOut(error) || batch <= FRICTION_MIN_BATCH) throw error;
    return scoreSite(db, workspaceId, { batch: Math.max(FRICTION_MIN_BATCH, Math.floor(batch / 2)) });
  }
}
