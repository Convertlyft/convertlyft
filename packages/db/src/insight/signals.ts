/**
 * Stage 1 — OBSERVE.
 *
 * The raw payloads the dashboard already fetches, turned into one flat list of
 * measured things that each know WHAT THEY ARE A SHARE OF. Nothing here
 * decides, filters or words anything: a Signal is produced whenever the
 * underlying number exists, including when it is zero, because "zero and we
 * looked" is a different fact from "we have no data" and only stage 2 is
 * allowed to tell them apart.
 *
 * Inputs are the blobs from `apps/web/live-sql.mjs` (ANALYTICS_SQL,
 * SUMMARY_SQL) and `apps/web/explore-sql.mjs` (PATHS_SQL). They are read
 * defensively — every one of them is optional, and a missing blob costs the
 * signals it would have produced and nothing else. That is deliberate: the
 * weekly cron has all three, and a caller with only /analytics still gets a
 * usable set rather than a crash.
 */

import type { Signal, SignalSet, SubjectKind } from './types';
import type { ResultTrail } from './result-trail';
import { seoSignals, type SeoWindow } from './signals-seo';
import { heatmapSignals, type HeatmapWindow } from './signals-heatmap';
import { LABEL_MAX } from '../element-label';

/** Re-exported so a caller keeps one import path for the whole of stage 1. */
export type { SeoWindow, HeatmapWindow };

/** The blobs, loosely typed on purpose — they are SQL output, not a contract
 *  this package owns, and pinning them here would break on the next column. */
export interface RawWindow {
  from: string;
  to: string;
  analytics?: Record<string, any> | null;
  summary?: Record<string, any> | null;
  paths?: Record<string, any> | null;
  /** `event_mappings.event_key` for this workspace — what CAN count as a
   *  conversion here. Absent means unknown, not empty. */
  mappedEventKeys?: string[] | null;
  /** The event keys mapped to the stage model's `purchase` stage — the ones
   *  that set `sessions.converted`, which every conversion count here reads.
   *  Absent means unknown, not empty: a caller that did not read it gets no
   *  claim about whether conversions are counted. */
  conversionEventKeys?: string[] | null;
  valuePerConversion?: number | null;
  currency?: string | null;
  /** The owner's own funnels, already measured. Absent means the caller did
   *  not fetch them, which is not the same as the workspace having none. */
  funnels?: FunnelWindow[] | null;
  /** The heatmap aggregate. Read ONCE per workspace, not per window — it is
   *  a `since` query, and the rules that read it do not compare windows. */
  heatmap?: HeatmapWindow | null;
  /** The SEO digest, built by the caller from SEO_INSIGHT_SQL. Absent means
   *  "this workspace has no SEO data", which is a real state and produces no
   *  signals — never a set of zeroes that read as findings. */
  seo?: SeoWindow | null;
  /** #4: DISTINCT SESSIONS per friction row (kind + path) and per error
   *  message, read by the weekly job. Absent means not read, never zero. */
  sessionCounts?: {
    friction?: Array<{ kind: string; path: string | null; sessions: number }>;
    exceptions?: Array<{ message: string | null; sessions: number }>;
  } | null;
  /** PT26: what the site's own events mean, settled ones only (Confirmed or Estimated), by key
   *  (packages/db/src/event-meaning-store.ts settledMeanings). A key read as a conversion that fires and is
   *  mapped nowhere joins the unmapped-conversion warning; a key read as engagement or noise is never in
   *  it. Absent means not read: the warning reads the tag's own intent events only, as before. */
  eventMeanings?: Record<string, 'conversion' | 'intent_step' | 'engagement' | 'noise'> | null;
  /** S14: the site's own trail of results and the step before them (result-trail.ts). Absent means not read. */
  resultTrail?: ResultTrail | null;
  /** CVL-388 S14: Traffic › Sources for the window (apps/web/sources-sql.mjs SOURCES_SQL): visits and results per source,
   *  and per (source, landing page) the top 50 pages of each. Absent when the run did not read it. */
  /** CVL-388 S14: the product pages for the window (apps/web/page-types-sql.mjs TOP_PRODUCTS_SQL): per product its page
   *  views and the visits that added it to the cart (null when the site sends no add_to_cart). */
  products?: { groups?: Array<{ key: string; identity?: { name?: string } | null; pageviews: number; addToCarts: number | null }> } | null;
  sources?: {
    sources?: Array<{ source: string; visits: number; conversions: number }>;
    pages?: Array<{ source: string; path: string; visits: number; conversions: number }>;
  } | null;
}


/**
 * ONE OWNER-AUTHORED FUNNEL, measured over this window.
 *
 * Assembled by the caller, not here: the counts come from `buildFunnelSql`,
 * which is one query per funnel, and a rule is a pure function of one
 * `SignalSet`. `listFunnels` is async and needs a database driver, so the seam
 * between "which funnels exist" and "what a rule may say about them" is this
 * payload and nothing else.
 *
 * THE IDENTITY CONTRACT (`packages/db/src/funnels.ts`): `id` here is
 * `funnels.id` and each step's `id` is `funnel_steps.id`; both survive a
 * rename, a reorder, and an in-place edit of the step. `name` and `label` are
 * DISPLAY ONLY — a rule may print them and must never key on them, because
 * `funnels.name` is free text and `funnel_steps.position` is rewritten on
 * every save.
 */
export interface FunnelWindow {
  id: string;
  /** Display only. Never a key. */
  name: string;
  steps: Array<{
    /** `funnel_steps.id`. */
    id: string;
    /** Display only — what to call this step in a sentence. */
    label: string;
    /** DISTINCT VISITORS who reached this step in order, from
     *  `buildFunnelSql`, which groups by `visitor_id`. NOT an event count:
     *  the built-in ladders below sum event occurrences and are a different
     *  unit, which is why the rule words them differently. */
    visitors: number;
    /** `funnel_steps.definition_updated_at` — when this step last changed what
     *  it MATCHES. A reorder does not move it. A rule comparing two windows
     *  refuses a rung edited inside the span it is comparing, because a step
     *  that now matches something else moves its own counts. */
    definitionUpdatedAt?: string | null;
    /** The page filter the step matches (`funnel_steps.path_contains`), or
     *  null for an event-only step. #6 reads the LAST step's: leaving the page
     *  a funnel ends on is the visit finishing, not leaking. */
    pathContains?: string | null;
  }>;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const rateOf = (n: number, d: number | null): number | null =>
  d != null && d > 0 ? n / d : null;

/** The days from..to, both counted (at least 1). */
export const daysBetween = (from: string, to: string): number => {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  return Math.max(1, Math.round((b - a) / 86_400_000) + 1);
};

/** Total of one key's daily array in the /analytics eventDaily blob. The blob
 *  is the only place several tracked events surface at all, so this is how the
 *  form and ecommerce ladders get counted without another query. */
/** A form event's total (CVL-403: ANALYTICS_SQL already counts only Contact, Lead and Sign-up forms). */
function intentFormTotal(raw: RawWindow, key: 'form_start' | 'form_submit' | 'form_abandon'): number {
  return eventTotal(raw.analytics, key);
}

export function eventTotal(analytics: Record<string, any> | null | undefined, key: string): number {
  const row = (analytics?.eventDaily ?? []).find((e: any) => e?.key === key);
  if (!row) return 0;
  return (row.daily ?? []).reduce((a: number, b: any) => a + num(b), 0);
}

/** Pageviews per path, from whichever blob carries them. PATHS_SQL's pageStats
 *  is the real count; SUMMARY_SQL's `pages` is a fallback whose `events` is
 *  every event on the page, not just views — so it is used only to keep a
 *  denominator from being null, never presented as a pageview count. */
function pageviewsByPath(raw: RawWindow): Map<string, number> {
  const m = new Map<string, number>();
  for (const p of raw.paths?.pageStats ?? []) {
    if (p?.path) m.set(p.path, num(p.pageviews));
  }
  if (m.size > 0) return m;
  for (const p of raw.summary?.pages ?? []) {
    if (p?.path) m.set(p.path, num(p.sessions) || num(p.visitors));
  }
  return m;
}

const push = (
  out: Signal[],
  key: string,
  subjectKind: SubjectKind,
  subject: string,
  n: number,
  denominator: number | null,
  meta?: Record<string, unknown>,
): void => {
  out.push({ key, subjectKind, subject, n, denominator, rate: rateOf(n, denominator), meta });
};

// --------------------------------------------------------------- builders ---

function acquisitionSignals(raw: RawWindow, out: Signal[], totalSessions: number): void {
  const a = raw.analytics;
  if (!a) return;
  for (const c of a.channels ?? []) {
    const sessions = num(c.sessions);
    if (c.channel === 'unknown') {
      push(out, 'attribution.unknown', 'site', '', sessions, totalSessions);
      continue;
    }
    push(out, 'channel.sessions', 'channel', String(c.channel), sessions, totalSessions, {
      conversions: num(c.conversions),
      withClickId: num(c.withClickId),
    });
    // A channel's conversion rate is only ever compared with ITSELF over time.
    // Cross-channel rate comparisons are not a finding: an ad clicker and a
    // direct visitor arrive with different intent.
    push(out, 'channel.conversion', 'channel', String(c.channel), num(c.conversions), sessions, {
      // Paid is the only channel where "produced nothing" also means "cost
      // money", and the old engine said it about direct and organic too.
      paid: c.channel === 'paid' || num(c.withClickId) > 0,
      withClickId: num(c.withClickId),
    });
  }
  for (const u of a.utm ?? []) {
    push(out, 'utm.conversion', 'channel', String(u.source ?? ''), num(u.conversions), num(u.sessions), {
      campaign: u.campaign ?? null,
    });
    // CVL-388 S14: one per campaign of a source (acq.campaign-nothing), so two campaigns never share a key.
    if (u.campaign) push(out, 'utm.campaign', 'channel', `${u.source ?? ''}|${u.campaign}`, num(u.conversions), num(u.sessions), { source: u.source ?? null, campaign: u.campaign });
  }
  // What this workspace is even able to count as a conversion. Without this
  // the engine reports "nothing converted" once per channel and never names
  // the single row of configuration that makes conversion impossible.
  if (raw.mappedEventKeys) {
    const keys = new Set(raw.mappedEventKeys);
    const intentKeys = ['contact_click', 'form_submit', 'purchase', 'checkout_start'];
    const covered = intentKeys.filter((k) => keys.has(k));
    // PT26: the site's own events read as a conversion are watched too; a key read as engagement or
    // noise never is, whatever it is called.
    const meanings = raw.eventMeanings ?? {};
    const quiet = (k: string) => meanings[k] === 'engagement' || meanings[k] === 'noise';
    const ownConversions = Object.keys(meanings).filter((k) => meanings[k] === 'conversion' && !intentKeys.includes(k)).sort();
    const counts = Object.fromEntries([...intentKeys, ...ownConversions].map((k) => [k, k === 'form_submit' ? intentFormTotal(raw, k) : eventTotal(a, k)]));
    push(out, 'install.conversion_mapping', 'install', '', covered.length, intentKeys.length, {
      covered,
      missing: intentKeys.filter((k) => !keys.has(k)),
      // Only counts as a real gap when the site actually fires the event it
      // is not mapping — otherwise it is a site without that feature.
      firedButUnmapped: [...intentKeys, ...ownConversions].filter((k) => !keys.has(k) && !quiet(k) && (counts[k] ?? 0) > 0),
      counts,
      // Whether anything can set `sessions.converted` at all. `covered` is
      // "mapped to SOME stage", and a key mapped to intent counts no sale.
      purchaseMapped: raw.conversionEventKeys ? raw.conversionEventKeys.length > 0 : null,
    });
  }
  // S14: results and the step before them, day by day (result-trail.ts). n is the steps since the last result.
  if (raw.resultTrail) push(out, 'result.trail', 'install', '', raw.resultTrail.stepsSince, null, { ...raw.resultTrail });
}

/**
 * CVL-388 owner ask (2026-10-20): the element a dead click, dead swipe or rage burst names, as rage does since #1135.
 * The newest text is often a whole carousel slide no title can quote (element-label.ts), so this is the first of the
 * row's sampleText and its newest samples' texts that reads whole (whitespace folded, ≤ LABEL_MAX), else the newest
 * text as it was. Both doors carry the same sampleText and samples (rollup parity), so no SQL or rollup rule changes.
 */
// CVL-562: a sample's element can be a name built from its markup ("the url box", quote false); the bodies quote this
// as the clicked text, so only the element's own words are taken from the samples.
function elementText(sampleText: unknown, samples: unknown): string | null {
  const own = Array.isArray(samples) ? samples.filter((x) => (x as { quote?: unknown })?.quote !== false) : [];
  const texts = [sampleText, ...own.map((x) => (x as { element?: unknown })?.element)];
  for (const t of texts) {
    const s = typeof t === 'string' ? t.trim().replace(/\s+/g, ' ') : '';
    if (s && s.length <= LABEL_MAX) return s;
  }
  return typeof sampleText === 'string' ? sampleText : null;
}

/** CVL-388 S14: per product (product.add_to_cart, subject its key), the visits that added it over its page views; none
 *  when the site sends no add_to_cart (null is not zero). */
function productSignals(raw: RawWindow, out: Signal[]): void {
  for (const g of raw.products?.groups ?? []) {
    if (g.addToCarts == null || !g.key) continue;
    push(out, 'product.add_to_cart', 'page', String(g.key), num(g.addToCarts), num(g.pageviews) || null, { name: g.identity?.name ?? null });
  }
}

/** CVL-388 S14: one signal per source (source.total) and per (source, landing page) (source.page, subject
 *  `source|path`), each its results over its visits; a page carries its source's totals to compare against. */
function sourceSignals(raw: RawWindow, out: Signal[]): void {
  const totals = new Map((raw.sources?.sources ?? []).map((r) => [String(r.source), r]));
  for (const [source, r] of totals) push(out, 'source.total', 'channel', source, num(r.conversions), num(r.visits));
  for (const p of raw.sources?.pages ?? []) {
    const t = totals.get(String(p.source));
    push(out, 'source.page', 'page', `${p.source}|${p.path}`, num(p.conversions), num(p.visits), {
      source: String(p.source), path: String(p.path), sourceVisits: num(t?.visits), sourceConversions: num(t?.conversions),
    });
  }
}

function frictionSignals(raw: RawWindow, out: Signal[], views: Map<string, number>): void {
  const a = raw.analytics;
  if (!a) return;
  const people = new Map((raw.sessionCounts?.friction ?? []).map((r) => [`${r.kind}|${r.path ?? ''}`, num(r.sessions)]));
  // A contact element that collects dead clicks is a broken phone number, not
  // a confusing block — the two need different sentences and different fixes.
  const CTA = /whatsapp|call|contact|book|enquir|\+\d{6,}/i;
  for (const f of a.friction ?? []) {
    const path = String(f.path ?? '');
    const denom = views.get(path) ?? null;
    // CVL-562 part 2: with no click on the row that had text, the reads send the element's NAME ("the url box",
    // sampleQuote false): it is never quoted as clicked text, and never read for contact words.
    const named = f.sampleQuote === false;
    const own = elementText(named ? null : f.sampleText, f.samples);
    // As before for a row with text (its newest text, as actions.js and analyticsInsights.js test it); never a name.
    const isCta = f.kind === 'dead_click' && !named && CTA.test(String(f.sampleText ?? ''));
    push(out, isCta ? 'friction.dead_cta' : `friction.${f.kind}`, 'page', path, num(f.n), denom, {
      sampleText: own ?? (named && typeof f.sampleText === 'string' ? f.sampleText : null),
      sampleQuote: own !== null,
      // CVL-399 #9: the clicked element's tag and the tracker's interactive stamp (null when not known).
      sampleTag: typeof f.sampleTag === 'string' ? f.sampleTag.toLowerCase() : null,
      sampleInteractive: typeof f.sampleInteractive === 'boolean' ? f.sampleInteractive : null,
      devices: f.devices ?? {},
      countries: f.countries ?? {},
      samples: f.samples ?? [],
      kind: f.kind,
      sessions: raw.sessionCounts ? (people.get(`${f.kind}|${path}`) ?? 0) : null,
    });
  }
  for (const c of a.contact ?? []) {
    const path = String(c.path ?? '');
    push(out, 'contact.click', 'page', path, num(c.n), views.get(path) ?? null, {
      method: c.method ?? null,
    });
  }
  for (const o of a.outbound ?? []) {
    push(out, 'outbound.click', 'page', String(o.path ?? ''), num(o.n), views.get(String(o.path ?? '')) ?? null, {
      href: o.href ?? null,
    });
  }
}

function behaviorSignals(raw: RawWindow, out: Signal[], totalSessions: number): void {
  const a = raw.analytics;
  if (!a) return;
  const scroll = a.scroll ?? [];
  const first = num(scroll[0]?.n);
  const bottom = num(scroll.find((s: any) => num(s.depth) === 100)?.n);
  if (first > 0) push(out, 'behavior.scroll_bottom', 'site', '', bottom, first);
  if (num(a.engagedSessions) > 0) {
    push(out, 'behavior.engaged_median_ms', 'site', '', num(a.engagedMedianMs), null, {
      sessions: num(a.engagedSessions),
    });
  }
  push(out, 'session.crashed', 'site', '', num(a.crashedSessions), totalSessions);

  // The form ladder. Present in the tracker and in the store since day one;
  // nothing has ever read it. PT25: only forms that are intent (or not known yet) — a newsletter or a
  // search box started and not sent is not a lead lost.
  const starts = intentFormTotal(raw, 'form_start');
  const submits = intentFormTotal(raw, 'form_submit');
  const abandons = intentFormTotal(raw, 'form_abandon');
  if (starts > 0) {
    push(out, 'form.completion', 'form', '', submits, starts, { abandons });
    push(out, 'form.abandon', 'form', '', abandons, starts);
  }

  // The ecommerce ladder, same story. Each rung is a share of the rung above,
  // so the drop is located rather than merely totalled.
  const ladder: Array<[string, string]> = [
    ['add_to_cart', 'checkout_start'],
    ['checkout_start', 'payment_info'],
    ['payment_info', 'purchase'],
  ];
  for (const [from, to] of ladder) {
    const top = eventTotal(a, from);
    if (top <= 0) continue;
    push(out, 'ecom.step', 'funnel', `${from}->${to}`, eventTotal(a, to), top, { from, to });
  }

  const searches = eventTotal(a, 'site_search');
  if (searches > 0) push(out, 'search.used', 'site', '', searches, totalSessions);
}

function healthSignals(raw: RawWindow, out: Signal[], views: Map<string, number>, totalSessions: number): void {
  const a = raw.analytics;
  if (!a) return;
  const ratings = a.vitalsRatings ?? {};
  for (const [metric, r] of Object.entries<any>(ratings)) {
    const measured = num(r?.good) + num(r?.mid) + num(r?.poor);
    if (measured === 0) continue;
    push(out, 'vitals.poor_share', 'site', metric, num(r.poor), measured, {
      p75: a.vitals?.[metric] ?? null,
      good: num(r.good),
      mid: num(r.mid),
    });
  }
  for (const p of a.slowPages ?? []) {
    push(out, 'page.slow', 'page', String(p.path ?? ''), num(p.poor), num(p.n) || null);
  }
  // The Errors room's stored placement (Q13: every reader on the one column), and the issue it belongs to,
  // so a finding words itself as the room does and opens that error (fix batch m3–4, #5). The tracker's old
  // `inApp` hint is no longer sent (Task 20) and is not read.
  const people = new Map((raw.sessionCounts?.exceptions ?? []).map((r) => [String(r.message ?? ''), num(r.sessions)]));
  for (const e of a.exceptions ?? []) {
    push(out, 'error.thrown', 'error', String(e.message ?? ''), num(e.n), totalSessions, {
      owner: typeof e.owner === 'string' ? e.owner : null,
      status: typeof e.status === 'string' ? e.status : null,
      fingerprint: typeof e.fingerprint === 'string' ? e.fingerprint : null,
      browsers: e.browsers ?? {},
      oses: e.oses ?? {},
      sessions: raw.sessionCounts ? (people.get(String(e.message ?? '')) ?? 0) : null,
    });
  }
  for (const r of a.resourceErrors ?? []) {
    push(out, 'resource.failed', 'error', String(r.url ?? ''), num(r.n), null);
  }
  // Exit share per page — the single strongest "people leave here" signal the
  // store already holds, and the old engine never looked at it.
  for (const e of raw.paths?.exits ?? []) {
    const path = String(e.path ?? '');
    push(out, 'page.exit', 'page', path, num(e.n), views.get(path) ?? null);
  }
  void views;
}

/**
 * The landing-page ledger — what became of the sessions that STARTED on a page.
 *
 * THREE NUMBERS, TWO DENOMINATORS. `PATHS_SQL.pageStats` carries `pageviews`,
 * `sessions` and `converted` on one row, and only the last two share a
 * denominator: `pageviews` counts a view at any position in a session, while
 * `sessions` and `converted` are computed over `entry_path` — the sessions that
 * ARRIVED on that page. So this signal's rate is a landing-page conversion
 * rate, its denominator is entry sessions, and a rule that divides `converted`
 * by `pageviews` has written defect §3.3 of the playbook again in miniature.
 * The pageview count travels in `meta` so a rule can mention it, and never as
 * the denominator.
 *
 * ABSENT IS NOT ZERO. `pageStats` is the pageview list LEFT JOINed to the entry
 * statistics, so a page that was never an entry point comes back with no
 * `sessions` at all. That is "this page is not a landing page", not "nobody who
 * landed here converted", and it carries a null denominator so no rule can
 * accidentally read it as a 0% page.
 */
function pathSignals(raw: RawWindow, out: Signal[]): void {
  for (const p of raw.paths?.pageStats ?? []) {
    if (!p?.path) continue;
    const entries = num(p.sessions);
    push(out, 'page.conversion', 'page', String(p.path), num(p.converted), entries || null, {
      pageviews: num(p.pageviews),
      avgEngagedMs: p.avgEngagedMs ?? null,
      topDevice: p.topDevice ?? null,
    });
  }
}

/**
 * One signal per RUNG of each owner-authored funnel.
 *
 * A rung is a pair of adjacent steps, and its identity is the funnel plus the
 * step being reached — `funnels.id` and `funnel_steps.id`, both stable across
 * rename and reorder. The subject is those two ids joined, so the same rung
 * matches itself across windows and a renamed funnel does not read as a new
 * one. Everything a sentence needs to NAME the funnel travels in `meta`, where
 * it cannot accidentally become part of a key.
 */
function funnelSignals(raw: RawWindow, out: Signal[]): void {
  for (const f of raw.funnels ?? []) {
    const steps = f?.steps ?? [];
    // #6: the page this funnel ends on, for the expected-exit filter.
    const end = steps[steps.length - 1]?.pathContains;
    if (typeof end === 'string' && end.trim() !== '') push(out, 'funnel.end', 'funnel', f.id, 1, null, { pathContains: end.trim() });
    // One step is not a rung. Nothing to compare it against.
    for (let i = 1; i < steps.length; i += 1) {
      const from = steps[i - 1];
      const to = steps[i];
      if (!from || !to) continue;
      push(out, 'funnel.step', 'funnel', `${f.id}:${to.id}`, num(to.visitors), num(from.visitors) || null, {
        funnelId: f.id,
        funnelName: f.name,
        fromStepId: from.id,
        toStepId: to.id,
        fromLabel: from.label,
        toLabel: to.label,
        // The LATER of the two, because either end changing breaks the
        // comparison equally.
        editedAt:
          [from.definitionUpdatedAt, to.definitionUpdatedAt]
            .filter((d): d is string => typeof d === 'string' && d.length > 0)
            .sort()
            .pop() ?? null,
      });
    }
  }
}

// ------------------------------------------------------------------- entry ---

/** Build one window's signals. `prior` (the same-length window immediately
 *  before) is optional; when present every signal that also exists there gets
 *  `priorN` / `priorRate`, which is what lets a rule say "worse than last
 *  week" without a second pass over the payload. */
export function buildSignals(raw: RawWindow, prior?: RawWindow | null): SignalSet {
  const a = raw.analytics;
  const totalSessions = num(a?.sessions ?? raw.summary?.totals?.sessions);
  // WINDOW ALIGNMENT. `SUMMARY_SQL` takes only a workspace id — its
  // `totals.conversions` is every conversion the workspace has ever had, with
  // no date predicate. Dividing that by a seven-day session count produced a
  // [removed when published: a note that named a real site or a private business detail]
  // 214 sessions in the week), and `acq.source-win` prints that number to the
  // owner verbatim. The window-scoped count is the sum of the per-channel
  // conversions in ANALYTICS_SQL, which is bounded by $2/$3 like everything
  // else in that blob. The all-time total is only a fallback for a caller
  // with no analytics payload, and then the rate is withheld rather than
  // computed across two different windows.
  const channelConversions = (a?.channels ?? []).reduce(
    (sum: number, c: any) => sum + num(c?.conversions),
    0,
  );
  const conversionsAreWindowed = Boolean(a?.channels);
  const conversions = conversionsAreWindowed
    ? channelConversions
    : num(raw.summary?.totals?.conversions);
  const views = pageviewsByPath(raw);
  const signals: Signal[] = [];

  acquisitionSignals(raw, signals, totalSessions);
  frictionSignals(raw, signals, views);
  sourceSignals(raw, signals);
  productSignals(raw, signals);
  behaviorSignals(raw, signals, totalSessions);
  healthSignals(raw, signals, views, totalSessions);
  pathSignals(raw, signals);
  funnelSignals(raw, signals);
  heatmapSignals(raw.heatmap, (k, sk, subj, n, d, meta) => push(signals, k, sk, subj, n, d, meta));
  seoSignals(raw.seo, (k, sk, subj, n, d, meta) => push(signals, k, sk, subj, n, d, meta));

  if (prior) {
    const before = buildSignals({
      ...prior,
      mappedEventKeys: raw.mappedEventKeys,
      conversionEventKeys: raw.conversionEventKeys,
      eventMeanings: raw.eventMeanings,
    });
    const byKey = new Map(before.signals.map((s) => [`${s.key}|${s.subject}`, s]));
    for (const s of signals) {
      const p = byKey.get(`${s.key}|${s.subject}`);
      s.priorN = p ? p.n : null;
      s.priorRate = p ? p.rate : null;
      s.priorDenominator = p ? p.denominator : null;
    }
  }

  return {
    windowFrom: raw.from,
    windowTo: raw.to,
    days: daysBetween(raw.from, raw.to),
    priorDays: prior ? daysBetween(prior.from, prior.to) : undefined,
    pageviews: [...views.values()].reduce((a, b) => a + b, 0),
    sessions: totalSessions,
    conversions,
    conversionRate: conversionsAreWindowed ? rateOf(conversions, totalSessions) : null,
    valuePerConversion: raw.valuePerConversion ?? null,
    currency: raw.currency ?? null,
    signals,
  };
}

/** Look one signal up. Rules use this rather than filtering by hand so a
 *  renamed key fails in one place. */
export function signal(set: SignalSet, key: string, subject = ''): Signal | undefined {
  return set.signals.find((s) => s.key === key && s.subject === subject);
}

/** Signals whose denominator is the page's own views (frictionSignals, contact, outbound, page.exit). */
const PAGE_VIEW_BASED = /^(friction\.[a-z_]+|contact\.click|outbound\.click|page\.exit)$/;
/** Signals whose denominator is the window's visits. */
const VISIT_BASED = new Set(['attribution.unknown', 'channel.sessions', 'session.crashed', 'search.used', 'error.thrown']);

/**
 * CVL-846 S23: the denominator a signal row WOULD carry, for a window with no row at all. Rows are only built for
 * what happened, so a dead-click page with none this window has no row; read against its own page views it is 0 of
 * them, not "not counted". Null when the window has no such base (no views for the page, or a signal whose
 * denominator comes from its own row).
 */
export function baseOf(raw: RawWindow, set: SignalSet, key: string, subject: string): number | null {
  if (PAGE_VIEW_BASED.test(key)) return pageviewsByPath(raw).get(subject) ?? null;
  if (VISIT_BASED.has(key)) return set.sessions;
  return null;
}

/** Every signal with this key, in payload order. */
export function signalsOf(set: SignalSet, key: string): Signal[] {
  return set.signals.filter((s) => s.key === key);
}
