/**
 * E9 (SPEED-SCALE-BUILD) — "What to watch": the day's three recordings most worth a person's
 * time, each with one line saying why, built from the visit's own counted events.
 *
 * Everything shown comes from `buildPayload`: counts of the visit's events, grouped by what was
 * clicked or which error or form it was. `reasonLine` turns the payload into one sentence by code.
 * A model may narrate the same payload (scripts/replay-picks.ts), and that narration is kept only
 * when every numeral in it appears in the payload (`unsourcedNumerals`); the voice rule.
 */
import { getReportTimezone } from './workspace-timezone';
import type { PgDriver } from './driver';

export interface PickEvent {
  /** event_key */
  k: string;
  path: string | null;
  /** occurred_at, ISO */
  at: string;
  pr: Record<string, unknown>;
}

export interface Counted {
  label: string;
  n: number;
}

export interface PickPayload {
  pages: number;
  minutes: number;
  converted: boolean;
  last_page: string | null;
  rage: Counted[];
  dead: Counted[];
  errors: Counted[];
  forms_abandoned: Counted[];
}

/** The day's recordings with the highest friction score (E8), at most three, above zero. $3: the site's report zone (K2). */
export const PICKS_SQL = `
select session_id, friction_score::float8 score from replay_recordings
 where workspace_id = $1 and friction_score > 0
   and started_at >= ($2::date)::timestamp at time zone $3::text
   and started_at < ($2::date + 1)::timestamp at time zone $3::text
 order by friction_score desc, session_id
 limit 3`;

/** One picked visit's events (capped: a visit is a few hundred events at most), and whether it converted. $4: the report zone. */
export const PICK_EVENTS_SQL = `
select e.event_key k, e.path, e.occurred_at at, e.properties pr from events_v2 e
 where e.workspace_id = $1 and e.session_id = $2 and not e.is_internal
   and e.received_at >= ($3::date - 1)::timestamp at time zone $4::text
   and e.received_at < ($3::date + 2)::timestamp at time zone $4::text
 order by e.occurred_at, e.event_id
 limit 3000`;

export const PICK_CONVERTED_SQL = `select coalesce(bool_or(converted), false) converted from sessions where workspace_id = $1 and session_id = $2`;

const label = (s: unknown, fallback: string): string => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
  return t || fallback;
};

const firstEl = (pr: Record<string, unknown>): Record<string, unknown> =>
  (Array.isArray(pr.elements) && (pr.elements[0] as Record<string, unknown>)) || {};

function tally(labels: string[]): Counted[] {
  const m = new Map<string, number>();
  for (const l of labels) m.set(l, (m.get(l) ?? 0) + 1);
  return [...m].map(([l, n]) => ({ label: l, n })).sort((a, b) => b.n - a.n || a.label.localeCompare(b.label)).slice(0, 3);
}

/** The counted events of one visit, grouped by what they were about. */
export function buildPayload(events: PickEvent[], converted: boolean): PickPayload {
  const t = (e: PickEvent) => Date.parse(e.at);
  const clicks = events.filter((e) => e.k === 'autocapture' && e.pr.type === 'click');
  // A rage click carries no element; the burst's first clicks were autocaptured just before it.
  const rage = events.filter((e) => e.k === 'rageclick').map((r) => {
    const before = clicks.filter((c) => c.path === r.path && t(c) <= t(r) && t(r) - t(c) <= 3000).at(-1);
    return label(before && (firstEl(before.pr).text ?? firstEl(before.pr).tag), 'the same spot');
  });
  const dead = events.filter((e) => e.k === 'dead_click').map((e) => label(firstEl(e.pr).text ?? firstEl(e.pr).tag, 'something'));
  const errors = events.filter((e) => e.k === 'exception').map((e) => label(e.pr.message, 'an error'));
  const forms = events.filter((e) => e.k === 'form_abandon').map((e) => label(e.pr.form_name ?? e.pr.form_id, 'a form'));
  const views = events.filter((e) => e.k === 'pageview');
  const span = events.length > 1 ? t(events[events.length - 1]!) - t(events[0]!) : 0;
  return {
    pages: new Set(views.map((e) => e.path)).size,
    minutes: Math.round(span / 60_000),
    converted,
    last_page: events.at(-1)?.path ?? null,
    rage: tally(rage),
    dead: tally(dead),
    errors: tally(errors),
    forms_abandoned: tally(forms),
  };
}

const q = (l: string, generic: string[]): string => (generic.includes(l) ? l : `"${l}"`);

/**
 * One sentence, by code, from the payload's weightiest signal (E8's weights: rage 3, an error 2,
 * a form given up 2, a dead click 1.5). Every number in it is a payload count.
 */
export function reasonLine(p: PickPayload): string {
  const options = [
    ...p.rage.map((c) => ({ w: 3 * c.n, s: c.n === 1 ? `Kept clicking ${q(c.label, ['the same spot'])} over and over` : `Kept clicking ${q(c.label, ['the same spot'])} over and over, in ${c.n} separate bursts` })),
    ...p.errors.map((c) => ({ w: 2 * c.n, s: c.n === 1 ? `Hit an error: ${q(c.label, ['an error'])}` : `Hit the same error ${c.n} times: ${q(c.label, ['an error'])}` })),
    ...p.forms_abandoned.map((c) => ({ w: 2 * c.n, s: `Started ${c.label === 'a form' ? 'a form' : `the ${q(c.label, [])} form`} and gave up${c.n === 1 ? '' : `, ${c.n} times`}` })),
    ...p.dead.map((c) => ({ w: 1.5 * c.n, s: `Clicked ${q(c.label, ['something'])} ${c.n === 1 ? 'once' : `${c.n} times`} and nothing happened` })),
  ].sort((a, b) => b.w - a.w);
  const head = options[0]?.s ?? 'Ran into trouble on this visit';
  return p.converted ? `${head}, and still converted` : `${head}, then left`;
}

const NUMERAL = /\d+(?:[.,]\d+)*/g;

/**
 * The numerals in `text` that the payload does not contain (as a value or inside a label).
 * Empty = the narration may be published. Digits only: the prompt asks for digits, and a number
 * written as a word is a ceiling this check does not reach.
 */
export function unsourcedNumerals(text: string, payload: PickPayload): string[] {
  const have = new Set(JSON.stringify(payload).match(NUMERAL) ?? []);
  return [...new Set(text.match(NUMERAL) ?? [])].filter((n) => !have.has(n));
}

/**
 * Each site whose yesterday — the day before the instant $1, in the site's report zone (K2) — has a scored
 * recording and no picks yet, with that day. One index probe per site (idx_replay_recordings_ws_started).
 */
export const SITES_TO_PICK_SQL = `
select w.id workspace_id, w.d::text as day
  from (select id, report_timezone tz, ($1::timestamptz at time zone report_timezone)::date - 1 as d from workspaces) w
 where exists (select 1 from replay_recordings r
                where r.workspace_id = w.id and r.friction_score > 0
                  and r.started_at >= (w.d)::timestamp at time zone w.tz
                  and r.started_at < (w.d + 1)::timestamp at time zone w.tz)
   and not exists (select 1 from replay_picks p where p.workspace_id = w.id and p.day = w.d)`;

const INSERT_PICK_SQL = `
insert into replay_picks (workspace_id, day, rank, session_id, score, payload, reason, summary, summary_model, summary_held)
values ($1, $2::date, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)
on conflict (workspace_id, day, rank) do nothing`;

/** The system message for the narration: the voice rule, and the one thing it may use. */
export const SUMMARY_SPINE = [
  'You write two short sentences for the owner of a website about one recorded visit to their site.',
  'The visit is described ONLY by the JSON data you are given: counts of what the person did.',
  'Say what the person tried to do and where it went wrong, in plain English. Say "people", never "users".',
  'Use only numbers that appear in the data, written as digits. Never estimate, never give a percentage,',
  'never guess why it happened or what it cost. No headings, no lists, no markdown. At most 60 words.',
].join(' ');

const SUMMARY_MAX_CHARS = 600;

export interface PickDeps {
  /**
   * The routed model call (narrateRun), or null when this site gets no narration. It answers
   * `{ refused }` when the spend checks say no (suspended, platform or the site's
   * daily ceiling): normal, recorded, never a failure.
   */
  narrate: ((payload: PickPayload) => Promise<{ text: string; model: string } | { refused: string }>) | null;
}

export interface PickTally {
  picks: number;
  summaries: number;
  held: number;
  refused: number;
  failed: number;
}

/** Pick, explain and (where allowed) narrate one site's day. Writes nothing when it has no picks. */
export async function pickSite(db: Pick<PgDriver, 'query'>, ws: string, day: string, deps: PickDeps): Promise<PickTally> {
  const tally: PickTally = { picks: 0, summaries: 0, held: 0, refused: 0, failed: 0 };
  const zone = await getReportTimezone(db, ws);
  const picks = await db.query<{ session_id: string; score: number }>(PICKS_SQL, [ws, day, zone]);
  let rank = 0;
  for (const pick of picks) {
    rank += 1;
    const events = await db.query<PickEvent>(PICK_EVENTS_SQL, [ws, pick.session_id, day, zone]);
    const [conv] = await db.query<{ converted: boolean }>(PICK_CONVERTED_SQL, [ws, pick.session_id]);
    const payload = buildPayload(events.map((e) => ({ ...e, at: new Date(e.at).toISOString() })), conv?.converted === true);
    let summary: string | null = null;
    let model: string | null = null;
    let held: string | null = null;
    if (deps.narrate) {
      try {
        const out = await deps.narrate(payload);
        if ('refused' in out) {
          held = `refused: ${out.refused}`;
          tally.refused += 1;
        } else {
          const text = out.text.replace(/\s+/g, ' ').trim();
          const bad = unsourcedNumerals(text, payload);
          if (bad.length > 0) held = `numerals not in the payload: ${bad.join(', ')}`;
          else if (!text || text.length > SUMMARY_MAX_CHARS) held = `length ${text.length}`;
          else summary = text;
          model = out.model;
        }
      } catch (error) {
        held = `narration failed: ${String((error as Error)?.message ?? error).slice(0, 200)}`;
        tally.failed += 1;
      }
      if (summary) tally.summaries += 1;
      else if (held && !held.startsWith('narration failed') && !held.startsWith('refused')) tally.held += 1;
    }
    await db.query(INSERT_PICK_SQL, [ws, day, rank, pick.session_id, pick.score, JSON.stringify(payload), reasonLine(payload), summary, model, held]);
    tally.picks += 1;
  }
  return tally;
}
