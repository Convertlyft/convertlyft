import { PAGE_TYPES } from '../types';
import type { Cell, EvalReport, MethodReport, Ratio, Snapshot } from './eval';
import type { agreement } from './labels';

/**
 * The measured report as Markdown (docs/page-types/EVAL.md, and the dated sections recompute.ts
 * writes). Every figure is printed as value with its numerator and denominator, so no number stands
 * without its n. A ratio with no denominator prints "—" (nothing to measure), never 0.
 */

export const pct = (r: Ratio): string => (r.value === null ? '— (n = 0)' : `${(r.value * 100).toFixed(1)}% (${r.num}/${r.den})`);
const pctVisits = (r: Ratio): string => (r.value === null ? '— (0 visits)' : `${(r.value * 100).toFixed(1)}% (${r.num}/${r.den} visits)`);

const METHODS = [['rules', 'Rules v2'], ['second', 'Second reading'], ['combined', 'Combined status']] as const;

function row(label: string, cells: Cell[]): string {
  return `| ${label} | ${cells.map((c) => `${pct(c.precision)} | ${pctVisits(c.precisionVisits)} | ${pct(c.coverage)}`).join(' | ')} |`;
}

function table(title: string, keys: string[], pick: (m: MethodReport, k: string) => Cell | undefined, report: EvalReport): string[] {
  const head = METHODS.map(([, name]) => `${name} precision | ${name} precision (visits) | ${name} coverage`).join(' | ');
  const out = [`### ${title}`, '', `| | ${head} |`, `|---|${METHODS.map(() => '---|---|---').join('|')}|`];
  const empty: Cell = { precision: { num: 0, den: 0, value: null }, precisionVisits: { num: 0, den: 0, value: null }, coverage: { num: 0, den: 0, value: null } };
  for (const k of keys) out.push(row(k, METHODS.map(([m]) => pick(report.methods[m], k) ?? empty)));
  return [...out, ''];
}

export function strataTable(snapshot: Snapshot): string[] {
  const out = ['| Site | Site type (reason) | Crawled rows | Sampled | Read live | en | ar | other |', '|---|---|---|---|---|---|---|---|'];
  for (const s of snapshot.sites) {
    const pages = snapshot.pages.filter((p) => p.site === s.site);
    const n = (lang: string) => pages.filter((p) => p.lang === lang).length;
    out.push(`| ${s.site} | ${s.siteType} (${s.siteTypeReason}) | ${s.crawled ?? '—'} | ${s.sampled} | ${s.kept} | ${n('en')} | ${n('ar')} | ${n('other')} |`);
  }
  const t = snapshot.pages.length;
  const n = (lang: string) => snapshot.pages.filter((p) => p.lang === lang).length;
  out.push(`| **all** | ${snapshot.sites.length} sites | ${snapshot.sites.some((x) => x.crawled === null) ? '—' : snapshot.sites.reduce((s, x) => s + (x.crawled ?? 0), 0)} | ${snapshot.sites.reduce((s, x) => s + x.sampled, 0)} | ${t} | ${n('en')} | ${n('ar')} | ${n('other')} |`);
  const bySiteType = new Map<string, number>();
  for (const p of snapshot.pages) bySiteType.set(p.siteType, (bySiteType.get(p.siteType) ?? 0) + 1);
  out.push('', `Pages by site type: ${[...bySiteType.entries()].sort().map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  return out;
}

export function measuredMarkdown(input: {
  report: EvalReport;
  agree: ReturnType<typeof agreement>;
  disputed: number;
  heading: string;
}): string {
  const { report, agree } = input;
  const lines = [
    `## ${input.heading}`,
    '',
    `Pages in the set: ${report.pages}. With a gold label: ${report.labelled}. Disputed (A ≠ B, not yet settled by the owner, left out of every figure): ${input.disputed}.`,
    '',
    `Labeller agreement (agent labeller A vs agent labeller B): ${agree.rate === null ? '— (n = 0)' : `${(agree.rate * 100).toFixed(1)}% (${agree.agree}/${agree.n})`}; Cohen's kappa ${agree.kappa === null ? '—' : agree.kappa.toFixed(3)} (n = ${agree.n}).`,
    '',
    `Combined status over the labelled pages: Estimated ${report.methods.combined.statuses.estimated}, Needs you ${report.methods.combined.statuses.needs_you}, Not sorted yet ${report.methods.combined.statuses.not_sorted} (of ${report.labelled}).`,
    '',
    'Precision = correct / pages shown a type. Visits = the same, each page weighted by its pageviews in the snapshot window. Coverage = pages shown a type / labelled pages (per type: labelled pages of that type that were shown any type). Rules v2 counts every rules reading, weak ones included; the combined status shows a type only when Estimated.',
    '',
    ...table('Global', ['all pages'], (m) => m.global, report),
    ...table('By page type (precision n = pages shown that type; coverage n = labelled pages of that type)', [...PAGE_TYPES], (m, k) => m.byType[k as (typeof PAGE_TYPES)[number]], report),
    ...table('By language', Object.keys(report.methods.rules.byLang).sort(), (m, k) => m.byLang[k as keyof MethodReport['byLang']], report),
    ...table('By site type', Object.keys(report.methods.rules.bySiteType).sort(), (m, k) => m.bySiteType[k as keyof MethodReport['bySiteType']], report),
  ];
  return lines.join('\n');
}
