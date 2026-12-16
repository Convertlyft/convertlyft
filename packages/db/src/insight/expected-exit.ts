/**
 * #6 EXPECTED EXITS (touch-ups 2026-10-11, owner Q10): facts first, no model.
 *
 * Four rules read "people leave this page" as a problem: an exit spike, a page
 * leaking against the site's own outcome rate, a page nobody contacts from,
 * and the scroll observation. On some pages leaving IS the visit ending as it
 * should, and a finding there is a false alarm the owner learns to ignore:
 *
 *   HIDDEN   — an owner funnel's last step, a confirmation page (thank-you,
 *              order received, booking confirmed) or a legal page. Held back
 *              as `expected_exit` and counted in the footer, never listed.
 *   DEMOTED  — a contact page or an article: people read it and go. Kept,
 *              lowered to a note, scored ×0.3, and the sentence says why.
 *
 * PT13: which of the two a page gets is decided by its PAGE TYPE through the
 * one gate, type-gate.ts `exitVerdict`: only a trusted type (Confirmed, or a
 * platform convention) may hide; any other estimate, and the address alone,
 * may only demote; a Needs-you page is left as it fired and counted.
 *
 * Applied by `fire` after a rule fires, so each rule keeps its own maths (the
 * median it compares against still includes every page it measured) and a
 * hidden finding is a finding we chose not to say, counted as such.
 * `behavior.scroll-bottom` is a whole-site observation with no page to judge;
 * it passes through.
 */

import type { Candidate, SignalSet } from './types';
import { signalsOf } from './signals';
import { exitVerdict, type PageTypeLookup } from './type-gate';

export const EXIT_RULES: ReadonlySet<string> = new Set([
  'paths.exit-spike',
  'cro.page-leak',
  'heatmaps.no-contact',
  'behavior.scroll-bottom',
]);

const WHY: Record<string, string> = {
  'funnel end': 'it is the last step of one of your funnels',
  confirmation: 'it is a confirmation page (thank-you, order or booking confirmed)',
  legal: 'it is a legal page (privacy, terms, policies)',
};

/** The path filters of every owner funnel's last step, from the window. */
export function funnelEnds(set: SignalSet): string[] {
  return signalsOf(set, 'funnel.end')
    .map((s) => s.meta?.pathContains)
    .filter((p): p is string => typeof p === 'string' && p !== '');
}

/** What the evidence row calls the page, and how people leave it. */
const KIND_WORD = { confirmation: 'confirmation page', legal: 'legal page', contact: 'contact page', article: 'article' } as const;
const LEAVE = {
  confirmation: 'once they have finished',
  legal: 'after reading it',
  contact: 'after reading it',
  article: 'after reading it',
} as const;

/**
 * Hide or demote one exit-type rule's candidates. Candidates of any other rule,
 * and whole-site ones, are returned untouched. `types` defaults to the window's
 * own (`set.pageTypes`); each Needs-you page a candidate was on is added to
 * `notCounted`.
 */
export function applyExpectedExits(
  ruleId: string,
  produced: Candidate[],
  set: SignalSet,
  types: PageTypeLookup | undefined = set.pageTypes,
  notCounted?: Set<string>,
): Candidate[] {
  if (!EXIT_RULES.has(ruleId)) return produced;
  const ends = funnelEnds(set);
  return produced.map((c) => {
    if (c.subjectKind !== 'page' || !c.subject) return c;
    const v = exitVerdict(c.subject, ends, types);
    if (!v) return c;
    if (v.act === 'not_counted') {
      notCounted?.add(c.subject);
      return c;
    }
    const tag = v.estimated ? ' (estimated)' : '';
    if (v.act === 'hide') {
      return {
        ...c,
        hold: {
          code: 'expected_exit' as const,
          page: c.subject,
          reason: `not flagged: leaving ${c.subject} is expected — ${WHY[v.why]}${tag}`,
        },
      };
    }
    const said = `People often leave ${c.subject} ${LEAVE[v.why]} — ranked lower for that reason.`;
    return {
      ...c,
      severity: c.severity === 'warn' ? ('info' as const) : c.severity,
      demoted: true,
      body: `${c.body} ${said}`,
      evidence: [...c.evidence, { name: 'Page kind', value: `${KIND_WORD[v.why]}${tag}` }],
    };
  });
}
