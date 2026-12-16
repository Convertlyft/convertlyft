/**
 * THE METRIC REGISTRY — one declaration per citable figure.
 *
 * This table used to be a `switch (name)` inside `ask-citations.ts`: one arm
 * per tool, ~75 hand-written calls, and `default: break` for anything it had
 * not heard of. That shape had two costs. A metric could only exist by being
 * hand-coded, so the four facts that make a figure citable — its stable ID,
 * its UNIT, its owner-facing LABEL and its EVIDENCE class — were trapped in
 * control flow where nothing else could read them. And a tool the switch did
 * not know produced zero citations, which gate rule (a) turns into a refusal
 * of every numeral in the answer.
 *
 * So the registry is not new machinery. It is the same facts, declared instead
 * of executed, in the one place a new data source can be added by adding rows.
 *
 * WHAT THIS FILE MAY NOT DO: compute. A transform here changes SCALE or SHAPE
 * of a value the tool already returned (a fraction to a percent, an array to
 * its length) and nothing more. There is no arithmetic between two payload
 * fields, no comparison, no derived rate. A figure the tool did not return
 * cannot be produced here — which is what makes the citation gate's promise
 * mean something.
 */
import type { CitationUnit } from './ask-gate.ts';
import { FRICTION_METRICS } from './ask-metrics-friction.ts';
import { SEO_METRICS } from './ask-metrics-seo.ts';
import { TAG_WORDS } from '../../mcp-server/lib/tools/core.ts';
import { FUNNEL_KIND_WORDS } from '../../mcp-server/lib/tools/data.ts';
import { MEMORY_WORDS, PROPOSAL_WORDS, RECALL_EVIDENCE_WORDS } from '../../mcp-server/lib/tools/work.ts';
import { TODO_STATE_WORDS } from '../../mcp-server/lib/tools/todos.ts';

/** CVL-649 S5.3: production's install state (TagState) in the words the catalogue twin wrote for it. */
export const TAG_STATE_WORDS = { sending: TAG_WORDS.sending, silent: TAG_WORDS.quiet, never: TAG_WORDS.quiet, own_visits_only: TAG_WORDS.own_visits } as const;

/**
 * The closed set of value transforms. Closed on purpose: every addition is a
 * chance to smuggle computation into the rendering, so a new entry needs the
 * same scrutiny as a new gate rule.
 *
 *   `pct` — a FRACTION to the 0-100 scale every other percent citation is on.
 *   `len` — an array to how many rows it has.
 *
 * THERE WAS A THIRD, `yes_no`, AND IT IS GONE (2026-08-30). It turned a boolean
 * into the word "yes" or "no" so that gate rule (b) would not see a bare 1 —
 * which it did, and in doing so handed the narration a token to quote as a
 * noun. MEASURED on staging: "The tracking tag is **no**, so nothing has
 * arrived…". The narration was obeying the citation contract exactly; the
 * contract was giving it the wrong word.
 *
 * THE REPLACEMENT IS NOT ANOTHER TRANSFORM. A reader that measured a state
 * publishes the PHRASE for it beside the boolean — `cvl_install_verify.tag`,
 * `cvl_github_access.app` and `.push` — and the row cites that field. A
 * transform inventing a phrase would be this file composing owner-facing copy,
 * which is precisely what its header forbids. With the transform removed a
 * boolean landing in a `text` field renders to null and is DROPPED, which is
 * the safe failure: an absent figure beats a wrong noun.
 *
 * THE SAME RULE NOW COVERS EVERY STORED ENUM (2026-08-30, second pass). A
 * boolean was only the loudest source of a machine token; the status columns
 * were the quiet one. `needs_reauth`, `queued_for_approval`, `fix_in_review`,
 * `not_seen`, `organic_search`, `stage_model`, `google_search_console` — each
 * was cited raw and each reads as a noun in the middle of an owner's sentence.
 * Every one of those rows now reads a PHRASE FIELD the reader publishes beside
 * the column (`state`, `service`, `source`, `what_kind`, `noted`, `standing`,
 * `how_tiered`), and the enum stays in the payload for the machine.
 *
 * THE IDS DID NOT MOVE, and could not: `ask-coverage.ts` blocks by the exact
 * string, so a renamed id makes a block a silent no-op. `board.0_status` still
 * reads `_status` and now points at `state`, exactly as `install.installed`
 * points at `tag`. A row whose reader has no phrase for a stored value cites
 * NOTHING rather than the token — absent beats wrong, unchanged.
 */
export type Transform = 'pct';

export interface MetricSpec {
  /** The stable citation id the model writes as `{{id}}`. NEVER rename one:
   *  `ask-coverage.ts` blocks by this exact string, and a rename makes the
   *  block silently no-op rather than fail. */
  id: string;
  /** Dotted path into the tool payload. Numeric segments index arrays. */
  field: string;
  unit: CitationUnit;
  /** What an owner is told this figure is. Read aloud in the answer. */
  label: string;
  transform?: Transform;
  /** CVL-649 S5.3: the tool returns an ENUM here (or a boolean, keyed `true`/`false`); cite it in these words. A value
   *  the map does not hold (one the tool adds later included) is never cited: a raw enum read to an owner is the defect
   *  the citation tests pin. */
  words?: Readonly<Record<string, string>>;
  /** CVL-863 C3: dotted path to the tool's own flag that `field` stopped at its cap; true cites the figure as a floor
   * [removed when published: a note that named a real site or a private business detail] */
  capped?: string;
}

/** One column of a list reader, cited once per row up to `LIST_ROWS`. */
export interface ColumnSpec extends Omit<MetricSpec, 'id'> {
  /** Appended after the row index: `${prefix}${i}${suffix}`. */
  suffix: string;
  /** Cite this column only when the row says so. The one escape hatch, and it
   *  exists for exactly one case — see `cvl_seo_rank` below. */
  when?: (row: Record<string, unknown>) => boolean;
}

/**
 * HOW MANY LEDGER ROWS A RECALL CARRIES, for the fetch AND the projection.
 *
 * `ask-prefetch.ts` reads it for `MIND`'s `limit`; `cvl_recall`'s list spec
 * reads it for its `rows` override. One number, two readers, no drift.
 */
export const RECALL_ROWS = 8;

export interface ListSpec {
  /** Dotted path to the array. */
  source: string;
  /** Prepended before the row index. */
  prefix: string;
  columns: readonly ColumnSpec[];
  /** How many rows become citations. Unset means the sheet's default of
   *  five — a top-N. Set it only for a list that IS the answer whole: a site's
   *  pages, where the sixth row being invisible made the model say a page the
   *  crawl held did not exist (2026-09-02). */
  rows?: number;
  most?: string; // CVL-774: rows ordered by this numeric field, most first, before they are cut (the tool's order otherwise)
  /** CVL-901: cite only the rows this says, judged against the whole answer: for a list that also holds rows the
   *  answer is not about. The cut and its "rows shown of total" count what is left. */
  where?: (row: Record<string, unknown>, payload: unknown) => boolean;
}

export interface ToolProjection {
  scalars?: readonly MetricSpec[];
  lists?: readonly ListSpec[];
}

export const METRICS: Readonly<Record<string, ToolProjection>> = {
  ...FRICTION_METRICS,
  ...SEO_METRICS,
  // CVL-649 S5.2: the public cvl_kpi, as Ask's door reads it (production's archived tool). Each figure is an object
  // whose number is `value` only when its state is ok, so an absent figure is never cited; the two rates are fractions,
  // cited on 0-100. The catalogue twin's flat payload (the in-process Chat) cites only its window until CVL-737.
  cvl_kpi: {
    scalars: [
      { id: 'kpi.visitors', field: 'kpis.visitors.value', unit: 'count', label: 'Visitors in the window' },
      { id: 'kpi.sessions', field: 'kpis.sessions.value', unit: 'count', label: 'Visits in the window' },
      { id: 'kpi.converted_sessions', field: 'kpis.converted_sessions.value', unit: 'count', label: 'Visits that bought or got in touch' },
      { id: 'kpi.conversion_rate', field: 'kpis.conversion.value', unit: 'percent', label: 'Share of visits that bought or got in touch', transform: 'pct' },
      { id: 'kpi.crash_free_rate', field: 'kpis.health.crash_free_rate.value', unit: 'percent', label: 'Crash-free rate', transform: 'pct' },
      { id: 'kpi.engaged_ms_median', field: 'kpis.engaged_time.value', unit: 'ms', label: 'Median engaged time' },
      { id: 'kpi.lcp_p75', field: 'kpis.health.lcp_p75_ms.value', unit: 'ms', label: 'Largest contentful paint, 75th percentile' },
      // CVL-770 (owner, 3 Nov): Home's visits by device (home is null on a source or campaign filter: nothing cited then).
      { id: 'kpi.visits_phones', field: 'home.devices.phones', unit: 'count', label: 'Visits on phones (and tablets)' },
      { id: 'kpi.visits_computers', field: 'home.devices.computers', unit: 'count', label: 'Visits on computers' },
      { id: 'kpi.visits_unknown_device', field: 'home.devices.unknown', unit: 'count', label: 'Visits with the device not known' },
      { id: 'kpi.window_from', field: 'window.from', unit: 'date', label: 'First day counted' },
      { id: 'kpi.window_to', field: 'window.to', unit: 'date', label: 'Last day counted' },
    ],
  },

  cvl_sessions_summary: {
    scalars: [
      { id: 'sessions.total', field: 'sessions', unit: 'count', label: 'Visits, all time' },
      { id: 'sessions.converted', field: 'converted', unit: 'count', label: 'Visits that bought or got in touch, all time' },
      { id: 'sessions.crashed', field: 'crashed', unit: 'count', label: 'Visits that hit an error' },
      {
        id: 'sessions.crash_free_rate',
        field: 'crash_free_rate',
        unit: 'percent',
        label: 'Crash-free rate',
        // This reader publishes a FRACTION (so does cvl_kpi's public figure).
        // Projected raw, a 98%-crash-free site was cited as "0.98%".
        transform: 'pct',
      },
      { id: 'sessions.engaged_ms_median', field: 'engaged_ms_median', unit: 'ms', label: 'Median engaged time' },
    ],
    lists: [
      {
        source: 'by_channel',
        prefix: 'sessions.channel_',
        columns: [
          // `source`, not `channel`: the column is `organic_search` and this is
          // read aloud. See CHANNEL_WORDS beside the reader.
          { suffix: '_name', field: 'source', unit: 'text', label: 'Traffic source' },
          { suffix: '_sessions', field: 'sessions', unit: 'count', label: 'Visits from that source' },
        ],
      },
    ],
  },

  cvl_issues_list: {
    scalars: [{ id: 'issues.count', field: 'count', unit: 'count', label: 'Error groups listed' }],
    lists: [
      {
        source: 'issues',
        prefix: 'issues.',
        columns: [
          { suffix: '_title', field: 'title', unit: 'text', label: 'Error' },
          { suffix: '_culprit', field: 'culprit', unit: 'text', label: 'Where it fires' },
          { suffix: '_events', field: 'event_count', unit: 'count', label: 'Times it fired' },
          { suffix: '_last_seen', field: 'last_seen', unit: 'date', label: 'Last seen' },
        ],
      },
    ],
  },

  // CVL-649 S5.3: production's answer, the issue under `issue`, its events counted in the answer's window.
  cvl_issue_detail: {
    scalars: [
      { id: 'issue.title', field: 'issue.title', unit: 'text', label: 'Error' },
      { id: 'issue.culprit', field: 'issue.culprit', unit: 'text', label: 'Where it fires' },
      { id: 'issue.events', field: 'issue.events', unit: 'count', label: 'Times it fired' },
      { id: 'issue.first_seen', field: 'issue.first_seen', unit: 'date', label: 'First seen' },
      { id: 'issue.last_seen', field: 'issue.last_seen', unit: 'date', label: 'Last seen' },
    ],
  },

  // CVL-649 S5.3: production's answer (total, each funnel's kind as an enum and its stage_count).
  cvl_funnels_list: {
    scalars: [{ id: 'funnels.count', field: 'total', unit: 'count', label: 'Funnels configured' }],
    lists: [
      {
        source: 'funnels',
        prefix: 'funnels.',
        columns: [
          { suffix: '_name', field: 'name', unit: 'text', label: 'Funnel' },
          { suffix: '_kind', field: 'kind', unit: 'text', label: 'What kind of funnel it is', words: FUNNEL_KIND_WORDS },
          { suffix: '_steps', field: 'stage_count', unit: 'count', label: 'Steps in it' },
        ],
      },
    ],
  },

  // CVL-649 S5.3: Ask reads the To do tab, the board's successor (cvl_board_list was removed 16 Dec, CVL-1062).
  // One code path on both doors already: a catalogue tool. `state` is production's own words ("To do").
  cvl_todos_list: {
    scalars: [{ id: 'todos.count', field: 'shown', unit: 'count', label: 'To-dos shown' }],
    lists: [
      {
        source: 'todos',
        prefix: 'todos.',
        columns: [
          { suffix: '_title', field: 'title', unit: 'text', label: 'To-do' },
          // Its status in TODO_STATE_WORDS, never production's `state` (which falls back to the raw status).
          { suffix: '_state', field: 'status', unit: 'text', label: 'Its state', words: TODO_STATE_WORDS },
        ],
      },
    ],
  },

  // CVL-649 S5.3: production's answer (total; each status an enum, said in PROPOSAL_WORDS).
  cvl_proposals_list: {
    scalars: [{ id: 'proposals.count', field: 'total', unit: 'count', label: 'Changes waiting' }],
    lists: [
      {
        source: 'proposals',
        prefix: 'proposals.',
        columns: [
          { suffix: '_title', field: 'title', unit: 'text', label: 'Proposed change' },
          // The state in words (PROPOSAL_WORDS), never `queued_for_approval`.
          { suffix: '_status', field: 'status', unit: 'text', label: 'Its state', words: PROPOSAL_WORDS },
        ],
      },
    ],
  },

  /*
   * THE RECORDINGS THEMSELVES, not only how many (2026-08-31).
   *
   * This projected `count` alone, and the brief is built from projections — so
   * the rows sat in the payload where the model could never reach them. Asked
   * four times to list replays it could only ever answer "25", and finally said
   * so: "these readings tell me the count, not the entries". The entries are
   * here now, and `ask-links.ts` gives each one somewhere to be opened.
   *
   * The session id is `text` because it IS the record's name — and it is the
   * one value in this sheet whose whole purpose is to be clicked rather than
   * read. Length rides beside it so a list of recordings can be scanned for the
   * long ones without opening any.
   */
  cvl_replays_list: {
    scalars: [{ id: 'replays.count', field: 'count', unit: 'count', label: 'Recordings held' }],
    lists: [
      {
        source: 'replays',
        prefix: 'replays.',
        columns: [
          { suffix: '_session', field: 'session_id', unit: 'text', label: 'Recording' },
          { suffix: '_length', field: 'duration_ms', unit: 'ms', label: 'How long it runs' },
        ],
      },
    ],
  },

  /** Provider and status only. The account ref is deliberately NOT declared —
   *  the reader carries it and an owner-facing citation must not. */
  cvl_connections_list: {
    lists: [
      {
        source: 'connections',
        prefix: 'connections.',
        columns: [
          // The account's own name (PROVIDER_WORDS) and the state in words
          // (CONNECTION_WORDS) — never `google_search_console needs_reauth`.
          { suffix: '_provider', field: 'service', unit: 'text', label: 'Connected account' },
          { suffix: '_status', field: 'state', unit: 'text', label: 'Its state' },
        ],
      },
    ],
  },

  /** THE ID IS `install.installed` AND THE FIELD IS `tag`, and that mismatch is
   *  deliberate. A citation id may never be renamed — `ask-coverage.ts` blocks
   *  by the exact string and a rename makes the block a silent no-op — so the
   *  id outlives the field it used to read. `tag` carries the reader's own
   *  words ("sending" / "not sending yet"); `installed` is still in the payload
   *  for callers that branch on a boolean, it is simply not what gets quoted. */
  // CVL-649 S5.3: production's answer. Its `state` (TagState) in the twin's TAG_WORDS; all-time events are
  // counts.events_total. Production has no last-day count, so install.events_last_24h is gone.
  cvl_install_verify: {
    scalars: [
      {
        id: 'install.installed',
        field: 'state',
        unit: 'text',
        label: 'Is the tag sending',
        words: TAG_STATE_WORDS,
      },
      { id: 'install.last_event_at', field: 'last_event_at', unit: 'date', label: 'Last event we received' },
      { id: 'install.events_all_time', field: 'counts.events_total', unit: 'count', label: 'Events all time', capped: 'counts.events_capped' },
    ],
  },

  /** What KIND of note was kept. The row id is a uuid and is not declared: the
   *  gate would refuse its digits, and an owner cannot act on one anyway. */
  // CVL-649 S5.3: production's answer says the kind as an enum, said in MEMORY_WORDS.
  cvl_remember: {
    scalars: [{ id: 'memory.saved', field: 'kind', unit: 'text', label: 'Noted for this site', words: MEMORY_WORDS }],
  },

  /** Four words and no identifiers (D6): the tool itself never returns the
   *  repository's name, the installation id or the token, so there is
   *  nothing here to leave undeclared. */
  /** Human phrases since 2026-08-30: the citations used to hand the model
   *  bare tokens ("no", "disconnected") and the narration dropped them into
   *  sentences as nouns. `github.can_push` reads the payload's `push` phrase,
   *  `github.installed` reads its `app` phrase, and the one-line `note` is
   *  projected so the narration can quote it whole. */
  cvl_github_access: {
    scalars: [
      { id: 'github.installed', field: 'app', unit: 'text', label: 'GitHub App installed' },
      { id: 'github.status', field: 'status', unit: 'text', label: 'GitHub status' },
      { id: 'github.repository', field: 'repository', unit: 'text', label: 'Repository chosen' },
      { id: 'github.can_push', field: 'push', unit: 'text', label: 'Push possible' },
      { id: 'github.note', field: 'note', unit: 'text', label: 'What this means for a push' },
    ],
  },

  cvl_recall: {
    scalars: [{ id: 'recall.total', field: 'total', unit: 'count', label: 'Notes this site keeps' }],
    lists: [
      {
        source: 'rows',
        prefix: 'recall.',
        // T2.1. The fetch asks for RECALL_ROWS and the projection shows
        // RECALL_ROWS, from the same constant, so the two cannot drift apart
        // again. They had: the ledger was asked for eight rows and the sheet
        // sliced to its default five, so three rows were fetched, paid for,
        // carried across the wire and dropped before the model saw them —
        // with nothing anywhere saying a row had been dropped.
        rows: RECALL_ROWS,
        columns: [
          { suffix: '_statement', field: 'statement', unit: 'text', label: 'Recorded conclusion' },
          // CVL-649 S5.3: production's rows say the kind as an enum, said in MEMORY_WORDS.
          { suffix: '_kind', field: 'kind', unit: 'text', label: 'What kind of note it is', words: MEMORY_WORDS },
          // T3.4, on production's raw fields (review #2049 MED-1): when it was kept, and whether its evidence was swept
          // (receipt_stale or turn_stale), so a historical finding is quoted as one.
          { suffix: '_age', field: 'created_at', unit: 'date', label: 'When it was kept' },
          { suffix: '_evidence', field: 'receipt_stale', unit: 'text', label: 'Whether its evidence still exists',
            words: { true: RECALL_EVIDENCE_WORDS.swept }, when: (r) => r.receipt_stale === true },
          { suffix: '_evidence', field: 'turn_stale', unit: 'text', label: 'Whether its evidence still exists',
            words: { true: RECALL_EVIDENCE_WORDS.swept }, when: (r) => r.receipt_stale !== true && r.turn_stale === true },
        ],
      },
    ],
  },
};
