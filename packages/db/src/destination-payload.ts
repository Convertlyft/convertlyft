/**
 * THE VERSIONED PAYLOAD CONTRACT — one document shape, four transports.
 *
 * `docs/DESIGN.md` §10b orders this FIRST of the five pieces of Destinations,
 * and gives the reason in one line: "One schema serves Slack, webhook, Zapier
 * and MCP." Four transports composing four payloads is four places for the
 * hard scope line to be broken and four things a receiver has to learn. There
 * is one builder, one validator, and every channel goes through both.
 *
 * A LEAF WITH NO IMPORTS, the same shape and the same reason as `plans.ts`,
 * `quota-ceilings.ts` and `replay-retention.ts`: the docs page is a `'use
 * client'` component, and a client component that imports a VALUE from the
 * `@convertlyft/db` barrel drags `pg` into the browser bundle and fails
 * `next build` while typecheck and the whole suite stay green (mistakes.md,
 * "`lib/api/**` shipped green and unbuildable"). Nothing here imports anything,
 * so both sides can reach it — and it is reachable on its own subpath,
 * `@convertlyft/db/destination-payload`, never through the barrel.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE HARD SCOPE LINE, AND WHY IT IS ENFORCED HERE RATHER THAN IN THE ROOM
 * ─────────────────────────────────────────────────────────────────────────────
 * §10b: "a destination delivers **a finding**, never **a proof of outcome**. A
 * Slack message may say 'Checkout step 2 is losing 41% of carts — here's the
 * fix' and link the PR. It may never say a change worked or emit a lift
 * number."
 *
 * AMENDED 2026-09-29 FOR THE ERRORS ROOM ONLY (decisions Q4; the docs/DESIGN.md
 * §3.2 D10 amendment). The lift covers Errors-room notifications
 * (apps/connect-server/lib/error-notify.ts), "stayed fixed" included: it is a
 * MEASURED lifecycle state — enough visits to the affected pages that the old
 * rate would have produced at least three events, and none seen — never a date
 * promise and never a lift number. Every other surface keeps the rule as
 * written, and nothing here widens the payload: an error finding carries none
 * of `FORBIDDEN_PAYLOAD_KEYS`, and the validator still refuses them.
 *
 * That is not a wording rule, it is a SHAPE rule, because the row a payload is
 * built from physically carries the removed loop. D10 took prediction and
 * verification off every surface; §3.2 deliberately KEPT the fields in the
 * payload — `insights.predicted_metric`, `predicted_direction`,
 * `predicted_delta_pct`, `verify_after`, `verdict`, `verified_at`, `baseline`
 * and `observed` are all real columns with real values in production. So the
 * source of a destination message is a row that holds exactly the thing a
 * destination may not say.
 *
 * `FORBIDDEN_PAYLOAD_KEYS` is therefore checked in TWO directions:
 *   - the builder never writes one (a walk over the built document proves it);
 *   - the VALIDATOR refuses a document that carries one, whoever built it.
 * The second matters because the validator is what a receiver runs, and
 * because MCP and Zapier will eventually compose documents that did not come
 * from `buildFindingPayload`.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHAT IS DELIBERATELY NOT IN THE PAYLOAD
 * ─────────────────────────────────────────────────────────────────────────────
 * `score` and `rank`. Both are real columns and both are OURS: the engine's
 * internal ordering, recomputed every run against a calibration that learns.
 * A receiver storing "rank 1" would be storing a number that means something
 * different next Tuesday, and nothing outside the engine can defend it. The
 * finding's own severity and impact are the two things a reader can act on.
 *
 * `run_id`, `history`, `refusal_guard`, `claim_class`, `lane`, `lane_state`.
 * Engine bookkeeping. `evidence_class` IS included, because §6.4 makes the
 * evidence class travel with the claim — a message that says "39 people" and
 * does not say how we know is the violation that room after room was fixed for.
 */

/* ------------------------------------------------------------------------- *
 * version
 * ------------------------------------------------------------------------- */

/**
 * Bump when a receiver that parsed the old shape would break on the new one:
 * a field removed, a field renamed, a field's type changed, or an enum value
 * added that a receiver switches on exhaustively. ADDING an optional field is
 * not a bump — every receiver we can imagine reads by key.
 *
 * The URL carries the same number so a stored message says which contract it
 * was written under without anybody having to correlate it with a deploy.
 */
export const DESTINATION_PAYLOAD_VERSION = 1 as const;

export const DESTINATION_PAYLOAD_SCHEMA_URL =
  'https://convertlyft.example/schemas/destination-payload/v1.json';

/* ------------------------------------------------------------------------- *
 * the shape
 * ------------------------------------------------------------------------- */

/** The four this engine issues (`insight/types.ts` `Severity`). */
export const PAYLOAD_SEVERITIES = ['broken', 'warn', 'info', 'win'] as const;
export type PayloadSeverity = (typeof PAYLOAD_SEVERITIES)[number];

/** Why a message arrived. A test send is marked as one, always — a receiver
 *  must be able to tell a rehearsal from the real thing without reading the
 *  body, or the first test message becomes somebody's incident. */
export const PAYLOAD_REASONS = ['finding', 'test', 'sent_by_hand'] as const;
export type PayloadReason = (typeof PAYLOAD_REASONS)[number];

export interface PayloadEvidenceRow {
  readonly name: string;
  readonly value: string | number;
}

export interface PayloadMeasurement {
  readonly name: string;
  readonly value: number | null;
  /** What the value is a share OF. 39 dead clicks on a page with 251 views and
   *  39 on a page with 5,000 are not the same finding. */
  readonly denominator: number | null;
  readonly rate: number | null;
}

export interface PayloadImpact {
  /** Sessions this condition puts at risk in the window it was measured over. */
  readonly sessions: number | null;
  /** Money, ONLY when the owner has told us what a conversion is worth.
   *  `null` here is "nobody has said", never zero. */
  readonly value: number | null;
  readonly currency: string | null;
  readonly note: string | null;
}

export interface PayloadFinding {
  readonly id: string;
  /** Identity of the CONDITION, free of counts and wording — the join key a
   *  receiver should deduplicate on. */
  readonly key: string;
  readonly severity: PayloadSeverity;
  readonly title: string;
  readonly body: string;
  /** The prescription, when the rule has one. Never an empty string. */
  readonly fix: string | null;
  readonly surface: string;
  readonly subject: { readonly kind: string; readonly value: string };
  readonly measurement: PayloadMeasurement | null;
  readonly evidence: readonly PayloadEvidenceRow[];
  /** §6.4 — how the number was come by, in the same document as the number. */
  readonly evidence_class: string | null;
  readonly impact: PayloadImpact;
  /**
   * WHETHER THE RUN THAT PRODUCED THIS JUDGED ITS OWN SAMPLE TOO THIN.
   *
   * `insights.below_floor` (migration 0112). This is not a second opinion about
   * a floor — it is the engine's own, on the row, and it is the only thing that
   * lets a chat message agree with the dashboard. Without it a finding that
   * reads "we can't say yet · 4 of 10" in the app went to Slack as
   * "4 of 10 people, 40% — measured".
   *
   * THREE STATES, and 0112 names them itself: "The read side treats NULL as
   * 'written before the contract existed', never as a value."
   *   true  — the run looked and said the sample is under the bar.
   *   false — the run looked and said it clears the bar.
   *   null  — nobody looked; the row predates the check.
   */
  readonly below_floor: boolean | null;
  /** 0..1 lower bound, not a point estimate. */
  readonly confidence: number | null;
  readonly effort: string;
  readonly status: string;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
}

export interface DestinationPayload {
  readonly schema: string;
  readonly version: typeof DESTINATION_PAYLOAD_VERSION;
  readonly reason: PayloadReason;
  /** This attempt. Unique per attempt, so a receiver can deduplicate retries
   *  without deduplicating two genuine sends of the same finding. */
  readonly delivery_id: string;
  readonly sent_at: string;
  readonly workspace: { readonly id: string; readonly name: string | null };
  readonly finding: PayloadFinding;
  readonly links: { readonly room: string | null };
}

/* ------------------------------------------------------------------------- *
 * the source row
 * ------------------------------------------------------------------------- */

/**
 * An `insights` row as this module reads it.
 *
 * THE REMOVED-LOOP COLUMNS ARE DECLARED HERE ON PURPOSE. It would be tidier to
 * omit them and let TypeScript make the leak impossible — and that is exactly
 * the wrong trade: the fixture that proves the builder drops them could then
 * not be constructed, so the gate could never fail, and mistakes.md has three
 * separate entries about gates that had never been seen to fail. They are
 * declared, a test builds a row with every one of them populated, and the walk
 * proves none reached the document.
 */
export interface FindingSource {
  readonly id: string;
  readonly workspace_id: string;
  readonly stable_key: string;
  readonly rule_id: string;
  readonly surface: string;
  readonly severity: string;
  readonly title: string;
  readonly body: string;
  readonly fix: string | null;
  readonly subject_kind: string;
  readonly subject: string;
  readonly evidence: readonly PayloadEvidenceRow[] | null;
  readonly evidence_class: string | null;
  readonly metric_name: string | null;
  /** ---- every one of these is a Postgres `numeric`, and BOTH drivers hand a
   *  `numeric` back as a STRING. The type says so rather than pretending, and
   *  `num()` reads both spellings. See its comment for what that cost. ---- */
  readonly metric_value: number | string | null;
  readonly denominator: number | string | null;
  readonly rate: number | string | null;
  readonly confidence: number | string | null;
  readonly impact_sessions: number | string | null;
  readonly impact_value: number | string | null;
  readonly impact_note: string | null;
  /** 0112, and nullable there on purpose — a row written before the operator
   *  contract existed does not know whether its sample cleared a floor, and a
   *  backfilled `false` would be indistinguishable from a measured one. */
  readonly below_floor?: boolean | null;
  readonly effort: string;
  readonly status: string;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
  /** ---- the removed loop. Declared, never read. ---- */
  readonly predicted_metric?: string | null;
  readonly predicted_direction?: string | null;
  readonly predicted_delta_pct?: number | null;
  readonly verify_after?: string | null;
  readonly verdict?: string | null;
  readonly verified_at?: string | null;
  readonly baseline?: unknown;
  readonly observed?: unknown;
  /** ---- ours, and not a receiver's. ---- */
  readonly score?: number | null;
  readonly rank?: number | null;
}

export interface PayloadContext {
  readonly workspaceName: string | null;
  /** Origin of the dashboard, no trailing slash. `null` when the caller has no
   *  honest base — the link is then omitted rather than guessed. */
  readonly appBaseUrl: string | null;
  readonly deliveryId: string;
  readonly sentAt: string;
  readonly reason?: PayloadReason;
  /** The owner's currency, when one is recorded. Never invented. */
  readonly currency?: string | null;
}

/**
 * EVERY KEY A DESTINATION PAYLOAD MAY NOT CONTAIN, at any depth.
 *
 * The first eight are the removed verify loop (D10). The last two are the
 * engine's private ordering — see the module header.
 */
export const FORBIDDEN_PAYLOAD_KEYS = [
  'predicted_metric',
  'predicted_direction',
  'predicted_delta_pct',
  'verify_after',
  'verdict',
  'verified_at',
  'baseline',
  'observed',
  'score',
  'rank',
] as const;

/* ------------------------------------------------------------------------- *
 * the builder
 * ------------------------------------------------------------------------- */

/** A string column that is present but blank is "nobody wrote one", which is
 *  the same fact as null and must read the same way downstream. */
function text(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * A stored number, from a driver that does not hand back numbers.
 *
 * MEASURED, 2026-08-27, AND IT IS THE REASON THIS FUNCTION IS NOT ONE LINE.
 * Every measurement on `insights` — `metric_value`, `denominator`, `rate`,
 * `confidence`, `impact_sessions`, `impact_value` — is a Postgres `numeric`,
 * and both drivers this repo uses return `numeric` as a STRING: node-postgres
 * leaves type 1700 unparsed because a `numeric` can exceed what a double can
 * hold, and pglite does the same. So a `typeof value === 'number'` test rejects
 * every real row.
 *
 * The first run of Gate 8b caught it: a finding measured at 410 of 1000, a rate
 * of 0.41 and 410 sessions of impact reached the receiver as
 * `"value": null, "denominator": null, "rate": null, "sessions": null`. Under
 * this contract `null` means NOBODY HAS SAID — so the payload was not merely
 * thin, it was asserting the absence of numbers the database was holding, in a
 * product whose first law is that a figure is real and traceable.
 *
 * A STRING THAT IS NOT A FINITE NUMBER IS STILL NULL. Widening the reader must
 * not widen the meaning: `''`, `'NaN'` and `'Infinity'` all stay "nobody has
 * said", which is what they are.
 */
function num(value: number | string | null | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function severityOf(raw: string): PayloadSeverity {
  return (PAYLOAD_SEVERITIES as readonly string[]).includes(raw)
    ? (raw as PayloadSeverity)
    : 'info';
}

/**
 * The dashboard room that can answer this finding, with the workspace on it.
 *
 * A link with no `ws` opens the room on whatever workspace the reader's cookie
 * last settled on, which for a person in several workspaces is a link to the
 * wrong site's numbers. `null` base gives no link at all rather than a relative
 * path a chat client would render as text.
 */
function roomLink(base: string | null, surface: string, workspaceId: string): string | null {
  if (base === null || base === '') return null;
  const origin = base.replace(/\/+$/, '');
  // The dashboard is hash-routed (`digest-action.ts` `actionHref`): `/app/<surface>` is a path the
  // SPA never reads, and landed every link on Home.
  return `${origin}/app#/${surface}?ws=${workspaceId}`;
}

/**
 * One finding, as every transport sends it.
 *
 * THE FIELDS ARE LISTED EXPLICITLY AND THE ROW IS NEVER SPREAD. `{...row}`
 * here would carry the removed loop into every Slack message on the day
 * somebody added a column, silently, and the test would only catch it if the
 * fixture had been updated too. Naming each field makes the leak a thing
 * somebody has to write.
 */
export function buildFindingPayload(
  row: FindingSource,
  ctx: PayloadContext,
): DestinationPayload {
  const metricName = text(row.metric_name);
  return {
    schema: DESTINATION_PAYLOAD_SCHEMA_URL,
    version: DESTINATION_PAYLOAD_VERSION,
    reason: ctx.reason ?? 'finding',
    delivery_id: ctx.deliveryId,
    sent_at: ctx.sentAt,
    workspace: { id: row.workspace_id, name: text(ctx.workspaceName) },
    finding: {
      id: row.id,
      key: row.stable_key,
      severity: severityOf(row.severity),
      title: row.title,
      body: row.body,
      fix: text(row.fix),
      surface: row.surface,
      subject: { kind: row.subject_kind, value: row.subject },
      measurement:
        metricName === null
          ? null
          : {
              name: metricName,
              value: num(row.metric_value),
              denominator: num(row.denominator),
              rate: num(row.rate),
            },
      evidence: row.evidence ?? [],
      evidence_class: text(row.evidence_class),
      impact: {
        sessions: num(row.impact_sessions),
        value: num(row.impact_value),
        // A currency with no value is meaningless and a value with no currency
        // is unreadable, so they travel together or not at all.
        currency: num(row.impact_value) === null ? null : text(ctx.currency ?? null),
        note: text(row.impact_note),
      },
      // `undefined` and `null` are the same fact here — the row does not say —
      // and the wire carries one spelling of it.
      below_floor: row.below_floor ?? null,
      confidence: num(row.confidence),
      effort: row.effort,
      status: row.status,
      first_seen_at: row.first_seen_at,
      last_seen_at: row.last_seen_at,
    },
    links: { room: roomLink(ctx.appBaseUrl, row.surface, row.workspace_id) },
  };
}

/* ------------------------------------------------------------------------- *
 * the validator
 * ------------------------------------------------------------------------- */

export type PayloadValidation = { ok: true } | { ok: false; problems: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every key anywhere in the document, to any depth, arrays included. */
function walkKeys(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) walkKeys(item, into);
    return;
  }
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value)) {
      into.add(key);
      walkKeys(child, into);
    }
  }
}

/**
 * What a receiver runs before it believes a message.
 *
 * HAND-ROLLED RATHER THAN ZOD, deliberately: `packages/db` declares two runtime
 * dependencies (`pg` and pglite) and this module is a leaf that the browser
 * bundle imports. Adding a schema library to reach the client for a
 * twelve-field document would be the wrong trade, and the app's own `lib/api`
 * layer keeps its zod schemas on its own side of the boundary where they
 * belong.
 *
 * It reports EVERY problem, not the first. A receiver debugging a rejected
 * message wants the list.
 */
export function validateDestinationPayload(value: unknown): PayloadValidation {
  const problems: string[] = [];
  if (!isRecord(value)) {
    return { ok: false, problems: ['the payload is not a JSON object'] };
  }

  if (value.version !== DESTINATION_PAYLOAD_VERSION) {
    problems.push(
      `version is ${JSON.stringify(value.version)}; this validator reads version ${DESTINATION_PAYLOAD_VERSION}`,
    );
  }
  if (value.schema !== DESTINATION_PAYLOAD_SCHEMA_URL) {
    problems.push(`schema is not ${DESTINATION_PAYLOAD_SCHEMA_URL}`);
  }
  if (typeof value.reason !== 'string' || !(PAYLOAD_REASONS as readonly string[]).includes(value.reason)) {
    problems.push(`reason must be one of ${PAYLOAD_REASONS.join(', ')}`);
  }
  for (const key of ['delivery_id', 'sent_at'] as const) {
    if (typeof value[key] !== 'string' || value[key] === '') problems.push(`${key} must be a non-empty string`);
  }

  const workspace = value.workspace;
  if (!isRecord(workspace) || typeof workspace.id !== 'string' || workspace.id === '') {
    problems.push('workspace.id must be a non-empty string');
  }

  const finding = value.finding;
  if (!isRecord(finding)) {
    problems.push('finding must be an object');
  } else {
    for (const key of ['id', 'key', 'title', 'body', 'surface', 'effort', 'status'] as const) {
      if (typeof finding[key] !== 'string' || finding[key] === '') {
        problems.push(`finding.${key} must be a non-empty string`);
      }
    }
    if (
      typeof finding.severity !== 'string' ||
      !(PAYLOAD_SEVERITIES as readonly string[]).includes(finding.severity)
    ) {
      problems.push(`finding.severity must be one of ${PAYLOAD_SEVERITIES.join(', ')}`);
    }
    if (!isRecord(finding.subject)) problems.push('finding.subject must be an object');
    if (!Array.isArray(finding.evidence)) problems.push('finding.evidence must be an array');
    if (!isRecord(finding.impact)) problems.push('finding.impact must be an object');
    if (finding.measurement !== null && !isRecord(finding.measurement)) {
      problems.push('finding.measurement must be an object or null');
    }
  }

  if (!isRecord(value.links)) problems.push('links must be an object');

  // THE HARD SCOPE LINE, checked on the document rather than on its author.
  const keys = new Set<string>();
  walkKeys(value, keys);
  for (const banned of FORBIDDEN_PAYLOAD_KEYS) {
    if (keys.has(banned)) {
      problems.push(
        `"${banned}" is not part of this contract — a destination delivers a finding, never a proof of outcome`,
      );
    }
  }

  return problems.length === 0 ? { ok: true } : { ok: false, problems };
}

/* ------------------------------------------------------------------------- *
 * the published sample, and the contract document
 * ------------------------------------------------------------------------- */

/**
 * The message "Send test" delivers, and the example the docs page prints.
 *
 * ONE CONSTANT SERVES BOTH, so the documented example cannot drift from the
 * message a person actually receives when they press the button — the drift
 * that makes an integration guide worthless. The figures are a stated,
 * obviously fictional example on a workspace called "Example site"; nothing
 * here is presented as a reading of anybody's data, and `reason: 'test'` says
 * so in the document itself.
 */
export const SAMPLE_FINDING_PAYLOAD: DestinationPayload = buildFindingPayload(
  {
    id: '00000000-0000-4000-8000-000000000001',
    workspace_id: '00000000-0000-4000-8000-000000000002',
    stable_key: 'funnel:leak:checkout-step-2',
    rule_id: 'funnel.step_leak',
    surface: 'funnels',
    severity: 'broken',
    title: 'Checkout step 2 is losing more people than it was',
    body: 'This is an example to-do, sent so you can see what arrives here. It is not a reading of your site.',
    fix: 'Open the step and see what people are being asked for before they leave.',
    subject_kind: 'funnel',
    subject: 'checkout-step-2',
    evidence: [
      { name: 'People who reached the step', value: 1000 },
      { name: 'People who left it', value: 410 },
    ],
    evidence_class: 'measured',
    metric_name: 'funnel.step_dropout',
    metric_value: 410,
    denominator: 1000,
    rate: 0.41,
    confidence: 0.9,
    impact_sessions: 410,
    impact_value: null,
    impact_note: null,
    // A thousand people reached the step, so the example's own sample clears
    // any floor — which is what lets the example print a share at all.
    below_floor: false,
    effort: 'medium',
    status: 'open',
    first_seen_at: '2026-01-01T00:00:00.000Z',
    last_seen_at: '2026-01-01T00:00:00.000Z',
  },
  {
    workspaceName: 'Example site',
    appBaseUrl: 'https://convertlyft.example',
    deliveryId: '00000000-0000-4000-8000-000000000003',
    sentAt: '2026-01-01T00:00:00.000Z',
    reason: 'test',
  },
);

export interface ContractField {
  readonly name: string;
  readonly type: string;
  readonly what: string;
}

export interface ContractDocument {
  readonly version: number;
  readonly schemaUrl: string;
  readonly fields: readonly ContractField[];
  /** Named so the docs page can print WHY they are absent rather than leaving
   *  a reader to notice. */
  readonly neverSent: readonly { readonly name: string; readonly why: string }[];
  readonly sample: DestinationPayload;
}

/**
 * The docs page's content, from the same module as the builder.
 *
 * `tests/destination-payload.test.ts` asserts the described field list EQUALS
 * the built document's keys, so a field added to the payload and not to the
 * document turns a test red. A hand-maintained integration doc rots; one that
 * a test ties to the code cannot.
 */
export function describeContract(): ContractDocument {
  return {
    version: DESTINATION_PAYLOAD_VERSION,
    schemaUrl: DESTINATION_PAYLOAD_SCHEMA_URL,
    fields: [
      { name: 'schema', type: 'string', what: 'The URL of the contract this message was written under.' },
      { name: 'version', type: 'number', what: 'The contract version. It only changes when a receiver reading the old shape would break.' },
      { name: 'reason', type: '"finding" | "test" | "sent_by_hand"', what: 'Why this arrived. A test send always says so, so a rehearsal is never mistaken for the real thing.' },
      { name: 'delivery_id', type: 'string', what: 'This attempt. Unique per attempt — use it to ignore a retry.' },
      { name: 'sent_at', type: 'string', what: 'When we sent it, ISO 8601 in UTC.' },
      { name: 'workspace', type: '{ id, name }', what: 'Which site this is about, so one channel can carry several.' },
      { name: 'finding', type: 'object', what: 'The to-do itself: what it is about, what it claims, how we know, and what to do.' },
      { name: 'links', type: '{ room }', what: 'The page in Convertlyft that can answer it, with the site already selected.' },
    ],
    // Said in an owner's words (Destinations redesign, app audit 2026-09-30): the page
    // shows these under its example message, so no "proof of outcome", "lift figure"
    // or "our engine".
    neverSent: [
      {
        name: 'Whether a change worked',
        why: 'We send what we see happening now. We never tell you a change worked, because a message cannot prove that.',
      },
      {
        name: 'A figure for how much a change helped',
        why: 'Any number in a message counts what is happening on your site now. It never says how much a change moved things.',
      },
      {
        name: 'Our internal ranking',
        why: 'The order we list to-dos in is worked out again every time we look, so it would mean something different next week. A message carries only what stays true: how bad it is and how many visits ran into it.',
      },
    ],
    sample: SAMPLE_FINDING_PAYLOAD,
  };
}
