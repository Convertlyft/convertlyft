/**
 * THE EXPLORATORY LANE — coverage without a second way to be wrong.
 *
 * WHY IT EXISTS. The owner asked why the assistant could not simply query the
 * data ("why not C? sounds good if we have the correct orchestrator on top of
 * it"), and he was right that the coverage gap is what makes Ask feel dumb:
 * every question needs a hand-written reader, and the reader for the question
 * you are asking might not exist.
 *
 * WHY IT IS SECOND-CLASS. Three of the four objections to a general query tool
 * are closed by a sandbox — an unindexed scan across a partitioned events table
 * on a pooler capped at one connection is a production incident, and a missing
 * workspace predicate is cross-tenant leakage. The fourth is not: no validator
 * [removed when published: a note that named a real site or a private business detail]
 * full of traps that hand-written readers already navigate. `bot_filtered` is
 * 594 events from ONE visitor. `form_submit` shows 30 visitors against
 * `form_start`'s 13 — a completion rate of 230%, which a model will narrate
 * confidently because the number came from real rows.
 *
 * A missing reader says "I can't". A subtly wrong query says "230%".
 *
 * So results from here carry `exploratory`, a FOURTH evidence class beside
 * measured / indexed / modelled. An exploratory number may be shown, and may
 * never enter a digest, back a proposal, start or stop an experiment, or be
 * recorded as a finding. It may MOTIVATE a hypothesis; it may not start one.
 *
 * THE MODEL DOES NOT WRITE SQL, AND THAT IS THE WHOLE DESIGN. It supplies a
 * structured question — a relation from the allowlist, columns from that
 * relation, filters over those columns — and this file compiles it. There is no
 * string from the model in the statement, so there is no injection surface to
 * reason about, and the property that makes the rest of this product
 * defensible — the model names things from a fixed menu and never composes a
 * request — holds here too.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §5.3.
 */

export interface ExploreColumn {
  readonly name: string;
  readonly kind: 'dimension' | 'measure' | 'day';
  /** What an owner is told this column is. */
  readonly label: string;
}

export interface ExploreRelation {
  readonly name: string;
  readonly what: string;
  readonly columns: readonly ExploreColumn[];
}

/**
 * THE ALLOWLIST IS ROLLUPS, NEVER RAW TABLES, and that is a performance
 * decision before it is a security one. `events_v2` is partitioned and the
 * serverless functions run on a transaction pooler with one connection; a scan
 * across it takes the site down rather than answering slowly. These two
 * materialised views are pre-aggregated, indexed, and small.
 *
 * The cost of the choice, stated so nobody is surprised: daily grain only. A
 * question about one session, or about the order of events within a visit,
 * cannot be answered here and should not pretend to be.
 */
export const EXPLORE_RELATIONS: readonly ExploreRelation[] = [
  {
    name: 'rollup_daily_events',
    what: 'One row per day per event key: how many events, visitors and sessions.',
    columns: [
      { name: 'day', kind: 'day', label: 'Day' },
      { name: 'event_key', kind: 'dimension', label: 'Event' },
      { name: 'events', kind: 'measure', label: 'Events' },
      { name: 'visitors', kind: 'measure', label: 'People' },
      { name: 'sessions', kind: 'measure', label: 'Sessions' },
    ],
  },
  {
    name: 'rollup_daily_stage_visitors',
    what: 'One row per day per funnel stage: how many people reached it.',
    columns: [
      { name: 'day', kind: 'day', label: 'Day' },
      { name: 'funnel_id', kind: 'dimension', label: 'Funnel' },
      { name: 'stage_id', kind: 'dimension', label: 'Stage' },
      { name: 'visitors', kind: 'measure', label: 'People' },
    ],
  },
];

/** Rows one exploratory answer may carry. Past this it is a report, not an
 *  answer, and a report is something the product builds deliberately. */
export const EXPLORE_MAX_ROWS = 200;

export interface ExploreRequest {
  readonly relation: string;
  /** Dimensions to group by. Empty means one summary row. */
  readonly groupBy?: readonly string[];
  /** Measures to sum. At least one. */
  readonly measures: readonly string[];
  readonly since?: string | null;
  readonly until?: string | null;
  /** Equality filters on dimensions only. */
  readonly where?: Readonly<Record<string, string>>;
  readonly limit?: number;
}

export interface ExplorePlan {
  readonly sql: string;
  readonly params: readonly unknown[];
}

export class ExploreRefusal extends Error {}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Compile a structured question into one statement.
 *
 * EVERY IDENTIFIER IS LOOKED UP, NEVER INTERPOLATED. A column name that is not
 * on its relation's own list refuses; a name that IS on the list is emitted
 * from our constant rather than from the request, so even a matching string
 * from the model never reaches the statement. Values ride as parameters.
 *
 * THE WORKSPACE PREDICATE IS OURS. It is `$1`, always, and it is not derived
 * from anything the model sent — this repository has already had one
 * cross-tenant leak through a missing predicate, and it is the single mistake
 * this lane is least able to survive.
 */
export function compileExplore(request: ExploreRequest, workspaceId: string): ExplorePlan {
  const relation = EXPLORE_RELATIONS.find((r) => r.name === request.relation);
  if (!relation) {
    throw new ExploreRefusal(
      `There is nothing called ${request.relation} to read. The readings that can be explored are: ` +
        `${EXPLORE_RELATIONS.map((r) => r.name).join(', ')}.`,
    );
  }

  const column = (name: string, kind?: ExploreColumn['kind']): ExploreColumn => {
    const found = relation.columns.find((c) => c.name === name);
    if (!found) {
      throw new ExploreRefusal(
        `${relation.name} has no column called ${name}. It has: ${relation.columns.map((c) => c.name).join(', ')}.`,
      );
    }
    if (kind && found.kind !== kind) {
      throw new ExploreRefusal(`${name} is a ${found.kind}, so it cannot be used as a ${kind}.`);
    }
    return found;
  };

  const measures = (request.measures ?? []).map((m) => column(m, 'measure'));
  if (measures.length === 0) {
    throw new ExploreRefusal('Ask for at least one thing to count — a query with no measure has no answer.');
  }
  const groupBy = (request.groupBy ?? []).map((g) => {
    const c = column(g);
    if (c.kind === 'measure') throw new ExploreRefusal(`${g} is a measure, so it cannot be grouped by.`);
    return c;
  });

  const params: unknown[] = [workspaceId];
  const wheres = ['workspace_id = $1'];

  for (const [key, value] of Object.entries(request.where ?? {})) {
    const c = column(key);
    if (c.kind === 'measure') throw new ExploreRefusal(`${key} is a measure, so it cannot be filtered by value.`);
    params.push(value);
    wheres.push(`${c.name} = $${params.length}`);
  }
  for (const [value, op] of [
    [request.since, '>='],
    [request.until, '<='],
  ] as const) {
    if (!value) continue;
    if (!ISO_DAY.test(value)) throw new ExploreRefusal(`${value} is not a day. Use YYYY-MM-DD.`);
    params.push(value);
    wheres.push(`day ${op} $${params.length}::date`);
  }

  const limit = Math.min(Math.max(1, Math.trunc(request.limit ?? 50)), EXPLORE_MAX_ROWS);
  const selected = [...groupBy.map((g) => g.name), ...measures.map((m) => `sum(${m.name})::bigint AS ${m.name}`)];
  const order = groupBy.length > 0 ? `ORDER BY ${measures[0]!.name} DESC` : '';

  const sql = [
    `SELECT ${selected.join(', ')}`,
    `FROM ${relation.name}`,
    `WHERE ${wheres.join(' AND ')}`,
    groupBy.length > 0 ? `GROUP BY ${groupBy.map((g) => g.name).join(', ')}` : '',
    order,
    `LIMIT ${limit}`,
  ]
    .filter((line) => line !== '')
    .join('\n');

  return { sql, params };
}

/** What the model is shown so it can ask for something that exists. */
export function exploreMenu(): string {
  return EXPLORE_RELATIONS.map(
    (r) => `${r.name} — ${r.what} Columns: ${r.columns.map((c) => `${c.name} (${c.kind})`).join(', ')}.`,
  ).join('\n');
}
