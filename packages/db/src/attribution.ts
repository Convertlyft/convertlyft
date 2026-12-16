/**
 * MULTI-TOUCH ATTRIBUTION, COMPUTED AT REPORT TIME (docs/EPIC-attribution-module.md, CVL-340 Stories 7, 8).
 *
 * A journey is one conversion and the person's visits before it: `is_visit` sessions of the person
 * (`COALESCE(merged_into, id)`), from `conversion − lookback` up to and including the converting
 * session, each labelled by its REAL entry (`entry_channel_detail · entry_platform`, Q3).
 *
 * Conversions: every event of the goal (default the purchase stage), deduped by order_id, else
 * event_id. `firstPurchaseOnly` keeps a person's first conversion ever. Revenue is credited
 * fractionally per currency and never mixed. A converter with no tracked visit is counted as
 * "no tracked visit", never dropped; CVL-1016: those whose only visits were set aside as likely bots are said apart
 * (set_aside_likely_bot, a subset of it).
 *
 * Models (GA4 / Universal Analytics definitions, §10 of the epic): first, last, last non-direct,
 * linear, position-based (40/20/40), time decay (2^(−days/7)). Direct gets no credit from linear,
 * position, time decay or last non-direct unless every touch is direct; first and last are raw.
 *
 * Paths are a lower bound: no cross-device identity unless the site calls identify() (Q7).
 */
import type { PgDriver } from './driver';
import { fromOldChannel, toOldChannel, type Channel } from './channel-rules';
import { notACountedFormEventSql } from './page-types/form-store';
import { refuseArchived } from '../../../apps/web/kpi-sql.mjs';
import { ARCHIVE } from './owner-words';

export const MODELS = ['first', 'last', 'last_non_direct', 'linear', 'position', 'time_decay'] as const;
export type Model = (typeof MODELS)[number];
export const LOOKBACKS = [7, 14, 30, 60, 90] as const;
export type GroupBy = 'platform' | 'channel' | 'source';

/**
 * CVL-388 S15a: Traffic › Sources' sources (apps/web/channel-sql.mjs TRAFFIC_SOURCES, pinned equal by
 * apps/mcp-server/tests/sources-tools.test.ts). A label collapses to its tag-era code (toOldChannel: the paid splits
 * are paid), except a free shopping listing, its own source (owner 2026-10-19); both AI codes are ai_tools, and a
 * visit with no channel — or a code outside these — is unknown, "We couldn't tell", not direct.
 */
export const ATTRIBUTION_SOURCES = ['paid', 'direct', 'organic_search', 'organic_shopping', 'social', 'campaign', 'ai_tools', 'referral', 'email', 'unknown'] as const;
export function sourceOf(detail: string | null, channel: string | null): string {
  if (detail === 'organic_shopping') return 'organic_shopping';
  const old = detail ? toOldChannel(detail as Channel) : channel;
  if (old === 'llm_referral' || old === 'ai_referral') return 'ai_tools';
  return old && old !== 'ai_tools' && (ATTRIBUTION_SOURCES as readonly string[]).includes(old) ? old : 'unknown';
}
const DAY = 86_400_000;

export interface Touch {
  session_id: string;
  at: string;
  channel: string;
  platform: string | null;
}

interface Journey {
  key: string;
  at: string;
  session_id: string | null;
  /** CVL-1016: no touch, but the person had a visit in the journey's span that was set aside as a likely bot. */
  set_aside: boolean;
  revenue: number | null;
  currency: string | null;
  touches: Touch[];
}

export interface JourneyOpts {
  from: string | null;
  to: string | null;
  /** 'purchase' = the workspace's purchase stage (purchaseStageId), else any event key. */
  goal: string;
  purchaseStageId: string | null;
  lookbackDays: number;
  firstPurchaseOnly: boolean;
  groupBy: GroupBy;
}


/** The share of one conversion each touch earns under `model`. Sums to 1 when there is any touch. */
export function credit(touches: readonly Touch[], model: Model, conversionAt: number): number[] {
  if (!MODELS.includes(model)) throw new Error(`unknown attribution model: ${String(model)}`);
  const n = touches.length;
  const w = new Array<number>(n).fill(0);
  if (n === 0) return w;
  if (model === 'first') { w[0] = 1; return w; }
  if (model === 'last') { w[n - 1] = 1; return w; }
  // GA4: direct earns nothing unless every touch is direct.
  const idx = touches.map((_, i) => i).filter((i) => touches[i]!.channel !== 'direct');
  const pool = idx.length ? idx : touches.map((_, i) => i);
  const k = pool.length;
  if (model === 'last_non_direct') {
    w[pool[k - 1]!] = 1;
  } else if (model === 'linear') {
    for (const i of pool) w[i] = 1 / k;
  } else if (model === 'position') {
    if (k === 1) w[pool[0]!] = 1;
    else if (k === 2) { w[pool[0]!] = 0.5; w[pool[1]!] = 0.5; }
    else {
      w[pool[0]!] = 0.4;
      w[pool[k - 1]!] = 0.4;
      for (const i of pool.slice(1, -1)) w[i] = 0.2 / (k - 2);
    }
  } else {
    const raw = pool.map((i) => Math.pow(2, -Math.max(0, conversionAt - Date.parse(touches[i]!.at)) / DAY / 7));
    const sum = raw.reduce((a, b) => a + b, 0);
    pool.forEach((i, j) => { w[i] = raw[j]! / sum; });
  }
  return w;
}

/**
 * CVL-582 S17c (review of #2031 r2): the sentence when "First purchase only" (ATTRIBUTION.firstOnly) reaches an archived
 * month. It reads every purchase each person ever made, so any range refuses, and the switch is the way out.
 */
export function firstPurchaseArchivedLine(months: string[]): string {
  const named = months.map((m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
  return ARCHIVE.firstPurchase.replace('{months}', named.join(', '));
}

export async function loadJourneys(driver: PgDriver, ws: string, o: JourneyOpts): Promise<Journey[]> {
  if (!(LOOKBACKS as readonly number[]).includes(o.lookbackDays)) {
    throw new Error(`lookback must be one of ${LOOKBACKS.join(', ')} days`);
  }
  const byStage = o.goal === 'purchase' && o.purchaseStageId !== null;
  // CVL-582 S17c GATE 7 (review #1836 r3): conversions come from events_v2, over [from, to], or over a person's whole
  // history in first-purchase mode. Reaching a dropped (archived) month there would miss a conversion (a first purchase)
  // and say nothing, so it refuses, naming the months (ArchivedWindow, code 'archived'). Touches come from `sessions`,
  // which a drop leaves, so the lookback before `from` reads them whole and needs no check (review of #2031).
  const reach = o.firstPurchaseOnly || o.from === null ? null : o.from;
  await refuseArchived((sql: string, p: unknown[]) => driver.query<Record<string, unknown>>(sql, p), ws, reach, o.to)
    .catch((error: { code?: string; message?: string; months?: string[] }) => {
      // Review of #2031 r2: "This range reaches March 2025" is false for a last-30-days range; it is the switch that
      // reaches back. Same refusal (code, months), its own sentence, and the way out it names.
      if (o.firstPurchaseOnly && error?.code === 'archived') error.message = firstPurchaseArchivedLine(error.months ?? []);
      throw error;
    });
  // One row per deduped conversion: the earliest event of each order (else each event).
  const conversions = await driver.query<{
    key: string; person: string; at: string; session_id: string | null; revenue: number | null; currency: string | null; rank: number;
  }>(
    `WITH conv AS (
       SELECT DISTINCT ON (COALESCE(e.properties->>'order_id', e.event_id::text))
              COALESCE(e.properties->>'order_id', e.event_id::text) AS key,
              COALESCE(v.merged_into, v.id) AS person, e.occurred_at, e.session_id,
              CASE WHEN jsonb_typeof(e.properties->'revenue') = 'number' THEN (e.properties->>'revenue')::float8 END AS revenue,
              e.properties->>'currency' AS currency
         FROM events_v2 e JOIN visitors v ON v.id = e.visitor_id
        WHERE e.workspace_id = $1 AND NOT e.is_internal
          AND ${byStage ? 'e.stage_id = $2::uuid' : 'e.event_key = $2'}
          -- CVL-619: a form goal counts only the forms CVL-403 counts (a log-in or an unnamed form is not a conversion).
          AND NOT ${notACountedFormEventSql('e', '$1')}
          -- First-purchase-only needs the person's whole history; otherwise read the window only.
          AND ($5::boolean OR $3::timestamptz IS NULL OR e.occurred_at >= $3::timestamptz)
          AND ($5::boolean OR $4::timestamptz IS NULL OR e.occurred_at <= $4::timestamptz)
        ORDER BY COALESCE(e.properties->>'order_id', e.event_id::text), e.occurred_at, e.event_id
     ), ranked AS (
       SELECT conv.*, row_number() OVER (PARTITION BY person ORDER BY occurred_at, key) AS rank FROM conv
     )
     SELECT key, person::text, to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
            session_id, revenue, currency, rank::int
       FROM ranked
      WHERE ($3::timestamptz IS NULL OR occurred_at >= $3::timestamptz)
        AND ($4::timestamptz IS NULL OR occurred_at <= $4::timestamptz)
        AND ($5::boolean IS FALSE OR rank = 1)
      ORDER BY occurred_at`,
    [ws, byStage ? o.purchaseStageId : o.goal === 'purchase' ? 'purchase' : o.goal, o.from, o.to, o.firstPurchaseOnly],
  );
  if (!conversions.length) return [];
  const persons = [...new Set(conversions.map((c) => c.person))];
  const minAt = new Date(Math.min(...conversions.map((c) => Date.parse(c.at))) - o.lookbackDays * DAY).toISOString();
  const sessions = await driver.query<{
    person: string; session_id: string; at: string; detail: string | null; channel: string | null; platform: string | null; bot: boolean;
  }>(
    `SELECT COALESCE(v.merged_into, v.id)::text AS person, s.session_id,
            to_char(s.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
            s.entry_channel_detail AS detail, s.entry_channel AS channel, s.entry_platform AS platform, s.likely_bot AS bot
       FROM sessions s JOIN visitors v ON v.id = s.visitor_id
      -- CVL-498: only Home's visits are touches, so a likely bot is none (filtered below). CVL-1016: it is read, so a
      -- conversion whose only visits were set aside as likely bots is said apart from one with no visit at all.
      WHERE s.workspace_id = $1 AND s.is_visit AND NOT s.is_internal
        AND COALESCE(v.merged_into, v.id) = ANY($2::uuid[])
        AND s.started_at >= $3::timestamptz
      ORDER BY s.started_at, s.session_id`,
    [ws, persons, minAt],
  );
  const byPerson = new Map<string, typeof sessions>();
  for (const s of sessions) {
    const list = byPerson.get(s.person) ?? [];
    list.push(s);
    byPerson.set(s.person, list);
  }
  return conversions.map((c) => {
    const convAt = Date.parse(c.at);
    const all = byPerson.get(c.person) ?? [];
    const own = all.filter((s) => !s.bot);
    const converting = c.session_id ? own.find((s) => s.session_id === c.session_id) : undefined;
    const until = converting ? Date.parse(converting.at) : convAt;
    const inSpan = (s: { at: string }) => Date.parse(s.at) >= convAt - o.lookbackDays * DAY && Date.parse(s.at) <= until;
    const touches = own
      .filter(inSpan)
      .map((s) => ({
        session_id: s.session_id,
        at: s.at,
        channel: o.groupBy === 'source' ? sourceOf(s.detail, s.channel) : s.detail ?? (s.channel ? fromOldChannel(s.channel) : 'direct'),
        platform: o.groupBy === 'platform' ? s.platform : null,
      }));
    const set_aside = touches.length === 0 && all.some((s) => s.bot && inSpan(s));
    return { key: c.key, at: c.at, session_id: c.session_id, revenue: c.revenue, currency: c.currency, touches, set_aside };
  });
}

export interface AttributionRow {
  channel: string;
  platform: string | null;
  conversions: number;
  revenue: Record<string, number>;
  first_touch: number;
  last_touch: number;
  assisted: number;
}

export interface AttributionResult {
  model: Model;
  lookback_days: number;
  goal: string;
  first_purchase_only: boolean;
  group_by: GroupBy;
  /** Deduped conversions in the window — the denominator every row's credit sums to. */
  conversions: number;
  /** Converters with no tracked visit in the lookback. Their credit is not given to any channel. */
  no_tracked_visit: number;
  /** CVL-1016: of no_tracked_visit, those whose visits in the lookback were all set aside as likely bots. */
  set_aside_likely_bot: number;
  /** Converters with 2+ visits in the lookback, and the averages the tab's tiles show. */
  multi_visit_buyers: number;
  avg_visits_to_convert: number | null;
  avg_days_to_convert: number | null;
  rows: AttributionRow[];
}

const round = (x: number, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

export async function attributeConversions(
  driver: PgDriver,
  ws: string,
  opts: JourneyOpts & { model: Model },
  /** QA-012: journeys already read for these opts, so several models share one read. */
  loaded?: Journey[],
): Promise<AttributionResult> {
  if (!MODELS.includes(opts.model)) throw new Error(`unknown attribution model: ${String(opts.model)}`);
  const journeys = loaded ?? (await loadJourneys(driver, ws, opts));
  const rows = new Map<string, AttributionRow>();
  const row = (t: Touch): AttributionRow => {
    const k = `${t.channel}\u0000${t.platform ?? ''}`;
    let r = rows.get(k);
    if (!r) {
      r = { channel: t.channel, platform: t.platform, conversions: 0, revenue: {}, first_touch: 0, last_touch: 0, assisted: 0 };
      rows.set(k, r);
    }
    return r;
  };
  let none = 0;
  for (const j of journeys) {
    if (!j.touches.length) { none++; continue; }
    const w = credit(j.touches, opts.model, Date.parse(j.at));
    j.touches.forEach((t, i) => {
      const r = row(t);
      r.conversions += w[i]!;
      if (j.revenue !== null && j.currency) r.revenue[j.currency] = (r.revenue[j.currency] ?? 0) + j.revenue * w[i]!;
    });
    row(j.touches[0]!).first_touch += 1;
    row(j.touches.at(-1)!).last_touch += 1;
    const last = j.touches.at(-1)!;
    const assistedLabels = new Set(j.touches.slice(0, -1).map((t) => row(t)).filter((r) => r !== row(last)));
    for (const r of assistedLabels) r.assisted += 1;
  }
  const tracked = journeys.filter((j) => j.touches.length);
  return {
    model: opts.model,
    lookback_days: opts.lookbackDays,
    goal: opts.goal,
    first_purchase_only: opts.firstPurchaseOnly,
    group_by: opts.groupBy,
    conversions: journeys.length,
    no_tracked_visit: none,
    set_aside_likely_bot: journeys.filter((j) => j.set_aside).length,
    multi_visit_buyers: tracked.filter((j) => j.touches.length >= 2).length,
    avg_visits_to_convert: tracked.length ? round(tracked.reduce((a, j) => a + j.touches.length, 0) / tracked.length, 2) : null,
    avg_days_to_convert: tracked.length
      ? round(tracked.reduce((a, j) => a + (Date.parse(j.at) - Date.parse(j.touches[0]!.at)) / DAY, 0) / tracked.length, 2)
      : null,
    rows: [...rows.values()]
      .map((r) => ({
        ...r,
        conversions: round(r.conversions),
        revenue: Object.fromEntries(Object.entries(r.revenue).map(([c, v]) => [c, round(v, 2)])),
      }))
      .sort((a, b) => b.conversions - a.conversions || b.assisted - a.assisted || a.channel.localeCompare(b.channel)),
  };
}

export interface PathStep { channel: string; platform: string | null; count: number }
export interface ConversionPath {
  steps: PathStep[];
  buyers: number;
  revenue: Record<string, number>;
  /** buyers ÷ conversions (the result's denominator). */
  share: number;
  /** True when a buyer's path had more than 20 touches and only the last 20 are shown. */
  cut: boolean;
  /** The converting session of each buyer, for replay click-through. */
  session_ids: string[];
}

export interface PathsResult {
  lookback_days: number;
  goal: string;
  first_purchase_only: boolean;
  group_by: GroupBy;
  conversions: number;
  no_tracked_visit: number;
  /** CVL-1016: of no_tracked_visit, those whose visits in the lookback were all set aside as likely bots. */
  set_aside_likely_bot: number;
  paths: ConversionPath[];
  length_histogram: Record<'1' | '2' | '3-4' | '5+', number>;
  time_histogram: Record<'same_day' | '1' | '2-7' | '8-30' | '31+', number>;
}

const MAX_STEPS = 20;
const TOP = 20;

export async function conversionPaths(
  driver: PgDriver,
  ws: string,
  opts: JourneyOpts & { collapseRepeats: boolean },
): Promise<PathsResult> {
  const journeys = await loadJourneys(driver, ws, opts);
  const groups = new Map<string, ConversionPath>();
  const length_histogram = { '1': 0, '2': 0, '3-4': 0, '5+': 0 };
  const time_histogram = { same_day: 0, '1': 0, '2-7': 0, '8-30': 0, '31+': 0 };
  let none = 0;
  for (const j of journeys) {
    const n = j.touches.length;
    if (!n) { none++; continue; }
    length_histogram[n === 1 ? '1' : n === 2 ? '2' : n <= 4 ? '3-4' : '5+'] += 1;
    const days = Math.floor((Date.parse(j.at) - Date.parse(j.touches[0]!.at)) / DAY);
    time_histogram[days <= 0 ? 'same_day' : days === 1 ? '1' : days <= 7 ? '2-7' : days <= 30 ? '8-30' : '31+'] += 1;
    const kept = j.touches.slice(-MAX_STEPS);
    const steps: PathStep[] = [];
    for (const t of kept) {
      const prev = steps.at(-1);
      if (opts.collapseRepeats && prev && prev.channel === t.channel && prev.platform === t.platform) prev.count += 1;
      else steps.push({ channel: t.channel, platform: t.platform, count: 1 });
    }
    const key = steps.map((s) => `${s.channel}|${s.platform ?? ''}|${s.count}`).join('>');
    let g = groups.get(key);
    if (!g) {
      g = { steps, buyers: 0, revenue: {}, share: 0, cut: false, session_ids: [] };
      groups.set(key, g);
    }
    g.buyers += 1;
    g.cut ||= n > MAX_STEPS;
    if (j.revenue !== null && j.currency) g.revenue[j.currency] = round((g.revenue[j.currency] ?? 0) + j.revenue, 2);
    g.session_ids.push(j.session_id ?? kept.at(-1)!.session_id);
  }
  const total = journeys.length;
  return {
    lookback_days: opts.lookbackDays,
    goal: opts.goal,
    first_purchase_only: opts.firstPurchaseOnly,
    group_by: opts.groupBy,
    conversions: total,
    no_tracked_visit: none,
    set_aside_likely_bot: journeys.filter((j) => j.set_aside).length,
    paths: [...groups.values()]
      .map((g) => ({ ...g, share: total ? g.buyers / total : 0 }))
      .sort((a, b) => b.buyers - a.buyers || a.steps.length - b.steps.length)
      .slice(0, TOP),
    length_histogram,
    time_histogram,
  };
}

export interface AttributionParams {
  model: Model;
  lookbackDays: number;
  goal: string;
  firstPurchaseOnly: boolean;
  groupBy: GroupBy;
  collapseRepeats: boolean;
}

/**
 * The query/argument contract shared by the API routes and the MCP tools. Defaults: last non-direct,
 * 30 days, the purchase stage, every purchase, platform grouping, repeats collapsed. Refuses, never
 * guesses: a lookback off the list or an unknown model is an error the caller shows.
 */
export function parseAttributionParams(get: (key: string) => string | null | undefined): { ok: true; value: AttributionParams } | { ok: false; error: string } {
  const model = (get('model') || 'last_non_direct') as Model;
  if (!MODELS.includes(model)) return { ok: false, error: `model must be one of ${MODELS.join(', ')}` };
  const lookbackDays = Number(get('lookback') || 30);
  if (!(LOOKBACKS as readonly number[]).includes(lookbackDays)) return { ok: false, error: `lookback must be one of ${LOOKBACKS.join(', ')} days` };
  const goal = get('goal') || 'purchase';
  if (!/^[a-z0-9_]{1,64}$/.test(goal)) return { ok: false, error: 'goal must be an event key like purchase or form_submit' };
  const group = get('group') || 'platform';
  if (group !== 'platform' && group !== 'channel' && group !== 'source') return { ok: false, error: 'group must be platform, channel or source' };
  const flag = (k: string, d: boolean) => {
    const v = get(k);
    return v === null || v === undefined || v === '' ? d : v === '1' || v === 'true';
  };
  return {
    ok: true,
    value: { model, lookbackDays, goal, firstPurchaseOnly: flag('first_purchase', false), groupBy: group, collapseRepeats: flag('collapse', true) },
  };
}
