/**
 * EVERY TO-DO TITLE, FROM ITS STORED FACTS (CVL-388 What to do rework, owner-decided 2026-10-19).
 *
 * One pure function per rule whose words the owner set (todo-wording-audit.md 4b), reading ONLY what an insights row
 * already stores — its subject, stable key, evidence, metric value and denominator — plus the site's result words. Two
 * callers, one wording: the weekly run (rules-shared.ts candidate()) and the post-deploy re-render
 * (scripts/todos/rerender-titles.ts), which rewrites stored titles without new analysis so new words show at once.
 * A rule not listed here keeps the title its run wrote. A function answers null when its facts are missing, and the
 * stored title stands.
 */
import { elementLabel } from '../element-label';
import { ACTIONS, SOURCES, TODO_GROUPS, type ResultWords } from '../owner-words';
import { pct } from './math';

export type TitleFacts = {
  subject: string;
  stableKey: string;
  evidence: ReadonlyArray<{ name: string; value: unknown }>;
  metricValue: number | null;
  denominator: number | null;
  words: ResultWords;
  /** The copy table's current words for a crawl problem id (apps/web seo/copy-table.js), when the caller has them: a
   *  stored row's "Problem (indexed)" holds the words of the week it was written (the re-render passes this). */
  crawlTitle?: (issueId: string) => string | null;
};
type TitleOf = (f: TitleFacts) => string | null;

/** A count as an owner reads it (rules-shared.ts full; not imported, rules-shared imports this file). */
const full = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(Number(n)) ? '—' : Math.round(Number(n)).toLocaleString('en-US');
const ev = (f: TitleFacts, name: string): unknown => f.evidence.find((e) => e?.name === name)?.value;
const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const sourceWord = (code: unknown): string => (SOURCES as Record<string, { label: string }>)[String(code)]?.label ?? String(code);
const stepWord = (key: string): string => `“${(ACTIONS as Record<string, string>)[key] ?? key.replace(/_/g, ' ')}”`;
/** What was clicked, quoted; "something" when the click had no words. */
// IR-5: a label only when it reads whole (element-label.ts, ≤ 40), never a paragraph cut short; else the plain words.
const clicked = (v: unknown, none: string): string => (String(v ?? '').trim() === '—' ? none : elementLabel(v) ?? none);
/** "a sale", "an enquiry" (rules-shared.ts aOrAn; not imported, rules-shared imports this file's caller chain). */
const aOrAn = (word: string): string => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
const pages = (n: number): string => `${full(n)} ${n === 1 ? 'page' : 'pages'}`;

/** paths.exit-spike that did not fire as an outlier: by its key (":usual"), or by the evidence a row stored before it. */
export const exitUsual = (stableKey: string, evidence: ReadonlyArray<{ name: string; value: unknown }> = []): boolean =>
  stableKey.endsWith(':usual') || evidence.some((e) => e?.name === 'Why it fired' && e.value === 'above three visits in four');

/** S11 glossary SPEED words for the vital each health.vital-poor row names (rules-health.ts reads these too). */
export const VITAL_TITLE: Record<string, string> = {
  lcp: 'Pages load slowly (LCP)', inp: 'Pages react slowly to a tap (INP)', cls: 'Pages jump while loading (CLS)',
  fcp: 'Pages take long to show anything (FCP)', ttfb: 'The server answers slowly (TTFB)',
};

export const TITLES: Record<string, TitleOf> = {
  // Set-up
  'install.conversion-mapping': (f) =>
    ev(f, 'Fired but unmapped') != null ? `Your ${f.words.many} aren't being counted yet` : `We don't know what ${aOrAn(f.words.one)} is on your site yet`,
  'install.site-type': () => TODO_GROUPS.knowTheType,
  'acq.unattributed': (f) => (f.metricValue == null ? null : `${full(f.metricValue)} visits came with no source we can name`),
  'health.ad-blocked': (f) => {
    const who = String(ev(f, 'Platforms affected') ?? '');
    const name = !who || who === 'unrecognised host' ? 'an ad platform' : who;
    const many = /,| and /.test(name);
    return `Some visitors' browsers block ${name}, so ${many ? 'they report' : 'it reports'} fewer ${f.words.many} than happened`;
  },
  'seo.not-set-up': () => "We haven't checked how you show up on Google yet",

  // Lost {result}
  'acq.paid-no-conversion': (f) => {
    const visits = num(ev(f, 'Visits'));
    return visits == null ? null : `${sourceWord(ev(f, 'Channel'))} brought ${full(visits)} visits and no ${f.words.many}`;
  },
  'acq.conversion-trend': (f) => `Visits from ${sourceWord(ev(f, 'Channel'))} ${f.words.did} less often than last period`,
  'form.abandon': (f) => {
    const starts = num(ev(f, 'Form starts'));
    const lost = num(ev(f, 'Abandoned'));
    return starts == null || lost == null ? null : `${full(lost)} of ${full(starts)} people who started your form didn't send it`;
  },
  'ecom.step-drop': (f) => {
    const m = /^ecom:step:(.+)->(.+)$/.exec(f.stableKey);
    return m ? `Most people stop between ${stepWord(m[1]!)} and ${stepWord(m[2]!)}` : null;
  },
  'heatmaps.no-contact': (f) => {
    const views = num(ev(f, 'Page views in range'));
    return `Nobody on ${f.subject} tapped to contact you${views != null ? ` (${full(views)} page views)` : ''}`;
  },
  'paths.exit-spike': (f) => {
    if (f.stableKey === 'paths:exit:site-wide') return 'Most of your pages end the visit';
    // A page that ends visits no more than the site usually does (kept, last in its group): its key says ":usual", and a
    // row stored before that key says so in its evidence ("Why it fired"). Never the outlier's claim for it.
    return exitUsual(f.stableKey, f.evidence) ? `Most visits to ${f.subject} end there` : `${f.subject} ends more visits than your other pages`;
  },
  'cro.page-leak': (f) =>
    /page views$/.test(String(ev(f, 'This page') ?? ''))
      ? `Fewer people contact you from ${f.subject} than from your other pages`
      : `Visitors who land on ${f.subject} ${f.words.did} less often than on your other pages`,

  // Broken
  'health.results-stopped': (f) => {
    const day = String(ev(f, 'Last recorded') ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
    const when = new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return `${f.words.many[0]!.toUpperCase()}${f.words.many.slice(1)} stopped being recorded after ${when}`;
  },
  'friction.dead-cta': (f) => `Your contact button on ${f.subject} doesn't work`,
  // S14 (Pane 4, #1230): a dead swipe on a phone counts here too (S5), so the title never says it was a click only.
  // CVL-487: the count is the page's; the clicked thing is only its newest sample, so the title names it as one of them.
  'friction.dead-block': (f) => {
    const what = clicked(ev(f, 'What was clicked'), '');
    return what ? `People click or swipe things on ${f.subject} that do nothing, among them ${what}` : `People click or swipe something on ${f.subject} and nothing happens`;
  },
  'friction.rage': (f) => `People clicked ${clicked(ev(f, 'What was clicked'), 'the same spot')} on ${f.subject} again and again`,
  'health.vital-poor': (f) => {
    const metric = String(ev(f, 'Metric') ?? f.subject).toLowerCase();
    const share = pct(num(ev(f, 'Poor loads')) ?? 0, num(ev(f, 'Measured loads')));
    return share == null ? null : `${VITAL_TITLE[metric] ?? 'Pages are slow'} on ${share}% of page views`;
  },
  'health.slow-page': (f) => {
    const slow = num(ev(f, 'Very slow loads'));
    const all = num(ev(f, 'Measured loads'));
    return !slow || !all ? null : `${f.subject} is slow for 1 visitor in ${Math.max(2, Math.round(all / slow))}`;
  },
  'replays.friction-evidence': (f) => {
    // CVL-399: recordings, not rows — a finding stored before IR-4 can hold one visit twice (Session 1 = Session 2).
    const n = new Set(f.evidence.filter((e) => /^Session \d+$/.test(e?.name ?? '')).map((e) => String(e.value))).size;
    return n ? `${n} ${n === 1 ? 'recording shows' : 'recordings show'} people stuck on ${f.subject}` : null;
  },

  // Found on Google
  'seo.crawl-problem': (f) => {
    const problem = f.crawlTitle?.(f.stableKey.replace(/^seo:defect:/, '')) ?? ev(f, 'Problem (indexed)');
    const n = num(ev(f, 'Pages affected'));
    if (problem == null) return null;
    if (!n) return String(problem);
    // A title whose subject is already "Some pages" reads the count in brackets (owner 2026-10-19), never "on N pages".
    return /^Some pages\b/.test(String(problem)) ? `${String(problem)} (${pages(n)})` : `${String(problem)} on ${pages(n)}`;
  },
  'seo.crawl-stale': (f) => (f.metricValue == null ? null : `Your last site check is ${full(f.metricValue)} days old`),

  // Good news
  'acq.source-win': (f) => `Visitors from “${String(ev(f, 'Source') ?? f.subject)}” ${f.words.did} more often than your average visitor`,
  'cro.page-win': (f) =>
    /page views$/.test(String(ev(f, 'This page') ?? ''))
      ? `More people contact you from ${f.subject} than from your other pages`
      : `${f.subject} turns more of its visitors into ${f.words.many} than your other pages`,
};

/** The title for a rule from its facts, or null when the rule keeps its own (not listed, or facts missing). */
export function titleFor(ruleId: string, facts: TitleFacts): string | null {
  return TITLES[ruleId]?.(facts) ?? null;
}
