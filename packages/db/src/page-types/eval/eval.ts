import { freshReading, type NativeRow, type Page } from '../job';
import type { PageFacts, Platform } from '../page-facts';
import { pagePathKey } from '../path-key';
import { rulesV2, type RulesInput, type RulesReading } from '../rules-v2';
import { PAGE_TYPES, type PageType, type PageTypeStatus } from '../types';
import type { EvalLang, SiteType } from './sample';

/**
 * THE EVALUATION (Page types PT6; owner ruling PT-Q3). Offline and deterministic: no vendor call.
 *
 * Three readings of every labelled page of the set:
 *   rules     — rules v2 on the recorded page facts, any strength (what the rules alone would say);
 *   second    — the second reading's RECORDED reply (second-reading.json; one recording run per
 *               snapshot, the model pinned), so CI never calls the vendor;
 *   combined  — the status the job writes (job.ts freshReading, the same function): agree →
 *               Estimated; disagree → Needs you; a lone second reading → Estimated (PT-Q5); no
 *               answer → a strong rules reading, else Not sorted yet; a platform reading and a
 *               never-asked page keep the rules reading. Only an Estimated row shows a type, so only
 *               Estimated rows count toward its precision; the rest lower its coverage.
 *
 * Every figure is a ratio with its numerator and denominator (n), page-weighted and visit-weighted
 * (each page weighs its 30-day pageviews). A page without a gold label is out of every figure.
 */

export interface EvalPage {
  id: string;
  /** Opaque: w-<first 8 hex of sha256(workspace id)>. Never the domain. */
  site: string;
  siteType: SiteType;
  lang: EvalLang;
  /** The URL's path (no domain). */
  path: string;
  folder?: string;
  sampleReason?: string;
  title: string | null;
  h1: string | null;
  description: string | null;
  linkCount: number | null;
  pageFacts: PageFacts | null;
  /** Pageviews over the snapshot's visits window (aggregate count; 0 when none, null when unknown). */
  visits30d: number | null;
  /** The site's platform from its sampled pages (what the job reads off the whole crawl). */
  sitePlatform: Platform | null;
}

export interface Snapshot {
  version: 1;
  frozenAt: string;
  source: string;
  pinnedSecondReading: string;
  cap: number;
  visitsWindow: string;
  /** Sampled pages left out because the live page could not be read, by reason. */
  skipped: Record<string, number>;
  /** hostHash / labelHash: sha256 of the bare host / of its first label, 16 hex (redact.ts) — let a test prove the host is not in
   *  the text, nor the brand word in a path, without naming either.
   *  crawled: the crawl's row count, null when the snapshot was frozen from the rolling table (which never held it). */
  sites: Array<{ site: string; hostHash: string; labelHash: string; siteType: SiteType; siteTypeReason: string; crawled: number | null; sampled: number; kept: number; sitePlatform: Platform | null }>;
  pages: EvalPage[];
}

export interface SecondReadingReply {
  id: string;
  answer: PageType | null;
  /** The vendor call's status ('ok', 'aborted', 'http_429', …). */
  status: string;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
}

export interface SecondReadingFile {
  model: string;
  recordedAt: string;
  /** Where the calls' cost is written down (vendor_calls, or this file — see EVAL.md). */
  costRecordedIn: string;
  replies: SecondReadingReply[];
}

/** Checked-in precision floors: measured − margin, per type, for rules v2 and the combined status. */
export interface Floors {
  margin: number;
  measuredOn: string;
  /** A type with no floor of its own (it had no page shown it when measured) fails below this once it appears. */
  defaultFloor: number;
  /** Why a floor is what it is, where it needs saying (a zero floor is a known gap, not a target). */
  notes?: Record<string, string>;
  rules: Partial<Record<PageType, number>>;
  combined: Partial<Record<PageType, number>>;
}

export interface Ratio {
  num: number;
  den: number;
  value: number | null;
}

export interface Cell {
  /** Correct / shown, pages. */
  precision: Ratio;
  /** Correct / shown, weighted by visits. */
  precisionVisits: Ratio;
  /** Pages shown a type / labelled pages. */
  coverage: Ratio;
}

export interface TypeCell extends Cell {
  /** Labelled pages of this type shown this type / labelled pages of this type. */
  recall: Ratio;
}

export interface MethodReport {
  global: Cell;
  byType: Record<PageType, TypeCell>;
  byLang: Partial<Record<EvalLang, Cell>>;
  bySiteType: Partial<Record<SiteType, Cell>>;
}

export interface EvalReport {
  pages: number;
  labelled: number;
  methods: {
    rules: MethodReport;
    second: MethodReport;
    combined: MethodReport & { statuses: Record<Exclude<PageTypeStatus, 'confirmed'>, number> };
  };
}

export type RulesFn = (input: RulesInput) => RulesReading | null;

export interface Readings {
  rules: PageType | null;
  second: PageType | null;
  combined: { status: PageTypeStatus; type: PageType | null };
}

/**
 * The three readings of one page. `answer` is the recorded reply (null: no answer).
 *
 * As the job reads it, with two documented differences: (1) the job passes the crawl row's checks and
 * resources too — rules v2 reads them ONLY when a page has no page facts, and every snapshot page has
 * them, so they cannot change a reading here; (2) the job's site platform is the commonest over the
 * WHOLE crawl, the snapshot's over the sampled pages (on the seed: both shops' sampled pages say
 * Shopify, and no other site's sampled page names a platform).
 */
export function readingsOf(page: EvalPage, answer: PageType | null, rules: RulesFn = rulesV2): Readings {
  const row: NativeRow = {
    url: page.path, statusCode: 200, bodyAudited: true, title: page.title, h1: page.h1, description: page.description,
    linkCount: page.linkCount, pageFacts: page.pageFacts,
  };
  const reading = rules({ url: page.path, facts: page.pageFacts, platform: page.sitePlatform });
  const key = pagePathKey(page.path);
  const p: Page = { key, row, rules: reading, base: { pathKey: key, url: page.path, candidates: null, fingerprint: '', runId: '' } };
  const r = freshReading(p, answer);
  return { rules: reading?.type ?? null, second: answer, combined: { status: r.status, type: r.status === 'estimated' ? r.type : null } };
}

const ratio = (num: number, den: number): Ratio => ({ num, den, value: den === 0 ? null : num / den });

interface Scored {
  page: EvalPage;
  gold: PageType;
  shown: PageType | null;
}

function cell(rows: Scored[]): Cell {
  const shown = rows.filter((r) => r.shown !== null);
  const right = shown.filter((r) => r.shown === r.gold);
  const w = (xs: Scored[]) => xs.reduce((s, r) => s + (r.page.visits30d ?? 0), 0);
  return { precision: ratio(right.length, shown.length), precisionVisits: ratio(w(right), w(shown)), coverage: ratio(shown.length, rows.length) };
}

function method(rows: Scored[]): MethodReport {
  const byType = {} as Record<PageType, TypeCell>;
  for (const t of PAGE_TYPES) {
    const shownT = rows.filter((r) => r.shown === t);
    const goldT = rows.filter((r) => r.gold === t);
    const base = cell(shownT);
    byType[t] = { ...base, coverage: ratio(goldT.filter((r) => r.shown !== null).length, goldT.length), recall: ratio(goldT.filter((r) => r.shown === t).length, goldT.length) };
  }
  const group = <K extends string>(of: (p: EvalPage) => K) => {
    const out: Partial<Record<K, Cell>> = {};
    for (const k of [...new Set(rows.map((r) => of(r.page)))].sort()) out[k] = cell(rows.filter((r) => of(r.page) === k));
    return out;
  };
  return { global: cell(rows), byType, byLang: group((p) => p.lang), bySiteType: group((p) => p.siteType) };
}

export interface EvalInput {
  pages: readonly EvalPage[];
  gold: ReadonlyMap<string, PageType>;
  /** Recorded second-reading replies by page id (absent or null: no answer). */
  answers: ReadonlyMap<string, PageType | null>;
  rules?: RulesFn;
}

export function evaluate(input: EvalInput): EvalReport {
  const rules: Scored[] = [];
  const second: Scored[] = [];
  const combined: Scored[] = [];
  const statuses = { estimated: 0, needs_you: 0, not_sorted: 0 };
  for (const page of input.pages) {
    const gold = input.gold.get(page.id);
    if (!gold) continue;
    const r = readingsOf(page, input.answers.get(page.id) ?? null, input.rules);
    rules.push({ page, gold, shown: r.rules });
    second.push({ page, gold, shown: r.second });
    combined.push({ page, gold, shown: r.combined.type });
    if (r.combined.status !== 'confirmed') statuses[r.combined.status] += 1;
  }
  return {
    pages: input.pages.length,
    labelled: rules.length,
    methods: { rules: method(rules), second: method(second), combined: { ...method(combined), statuses } },
  };
}

/** A type that newly appears (no floor of its own) must be at least this precise. */
export const DEFAULT_FLOOR = 0.9;

/** The floors from a measured report: each type's precision − margin, floored at 0, to 3 decimals (down). */
export function floorsFrom(report: EvalReport, margin: number, measuredOn: string): Floors {
  const of = (m: MethodReport) => {
    const out: Partial<Record<PageType, number>> = {};
    for (const t of PAGE_TYPES) {
      const v = m.byType[t].precision.value;
      if (v !== null) out[t] = Math.max(0, Math.floor((v - margin) * 1000) / 1000);
    }
    return out;
  };
  const notes: Record<string, string> = {};
  for (const m of ['rules', 'combined'] as const) {
    for (const t of PAGE_TYPES) {
      const p = report.methods[m].byType[t].precision;
      if (p.value === 0) notes[`${m}.${t}`] = `measured 0/${p.den}: a known gap, not a target — the floor can only rise`;
    }
  }
  return { margin, measuredOn, defaultFloor: DEFAULT_FLOOR, ...(Object.keys(notes).length ? { notes } : {}), rules: of(report.methods.rules), combined: of(report.methods.combined) };
}

/** Every type whose precision fell below its floor (or can no longer be measured). Empty = pass. */
export function gateFailures(report: EvalReport, floors: Floors): string[] {
  const out: string[] = [];
  for (const m of ['rules', 'combined'] as const) {
    for (const [t, floor] of Object.entries(floors[m]) as Array<[PageType, number]>) {
      const p = report.methods[m].byType[t].precision;
      if (p.value === null) out.push(`${m} ${t}: no page shown this type any more (floor ${floor})`);
      else if (p.value < floor) out.push(`${m} ${t}: precision ${p.num}/${p.den} = ${p.value.toFixed(3)} < floor ${floor}`);
    }
    for (const t of PAGE_TYPES) {
      if (floors[m][t] !== undefined) continue;
      const p = report.methods[m].byType[t].precision;
      if (p.value !== null && p.value < floors.defaultFloor) {
        out.push(`${m} ${t}: newly shown, precision ${p.num}/${p.den} = ${p.value.toFixed(3)} < default floor ${floors.defaultFloor}`);
      }
    }
  }
  return out;
}
