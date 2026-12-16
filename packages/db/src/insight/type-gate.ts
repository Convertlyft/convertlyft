/**
 * PT13 (Page types epic, rulings F-Q8 and F-Q9): WHAT A PAGE TYPE MAY DO TO AN INSIGHT.
 *
 * Silent suppression is the highest-harm error an insight can make, so this is the ONE place that
 * decides it, per page, for every exit-type finding (expected-exit.ts, and the site-wide exit row in
 * rules-paths.ts):
 *
 *   HIDE        only on the owner's own funnel end, or a TRUSTED type (`trustedType`: Confirmed, or
 *               Estimated by a platform convention) that expected-exit hid before: thank-you, legal.
 *   DEMOTE      a trusted contact page or blog post; ANY Estimated type that is not platform-certain
 *               (thank-you, legal, contact, blog post); and a page with no store row or one not sorted
 *               yet, read from its address alone (page-intent.ts). Never hidden.
 *   NOT COUNTED a Needs-you page: its type is in question, so it changes nothing here and is counted
 *               for the "N pages not counted — sort them →" line.
 *
 * `estimated` says whether the reading the verdict rests on is an estimate (evidence follows status:
 * a Confirmed type is the owner's record; a platform convention is still Estimated).
 */

import type { IndexedType } from '../page-types/store';
import { pagePathKey } from '../page-types/path-key';
import { exitIntent, matchesFunnelEnd } from './page-intent';

/** The workspace's page types by path key (`typeIndex`, read once per weekly run). */
export type PageTypeLookup = ReadonlyMap<string, IndexedType>;

export type ExitVerdict =
  | { act: 'hide'; why: 'funnel end' | 'confirmation' | 'legal'; estimated: boolean }
  | { act: 'demote'; why: 'confirmation' | 'legal' | 'contact' | 'article'; estimated: boolean }
  | { act: 'not_counted' }
  | null;

/** The page types leaving is expected on, and the ones people read and then leave. */
const KIND: Partial<Record<string, 'confirmation' | 'legal' | 'contact' | 'article'>> = {
  thank_you: 'confirmation',
  legal: 'legal',
  contact: 'contact',
  blog_post: 'article',
};
const HIDES: ReadonlySet<string> = new Set(['confirmation', 'legal']);

/**
 * What an exit finding on `path` may become. `funnelEnds` are the path filters of each owner funnel's
 * last step. No `types` (or an empty one) means no page has a store row: nothing is hidden by type.
 */
export function exitVerdict(path: string, funnelEnds: readonly string[], types?: PageTypeLookup): ExitVerdict {
  if (funnelEnds.some((f) => matchesFunnelEnd(path, f))) return { act: 'hide', why: 'funnel end', estimated: false };
  const row = types?.get(pagePathKey(path));
  if (row?.trusted) {
    const why = KIND[row.trusted];
    if (!why) return null;
    return { act: HIDES.has(why) ? 'hide' : 'demote', why, estimated: row.status !== 'confirmed' } as ExitVerdict;
  }
  if (row?.status === 'needs_you') return { act: 'not_counted' };
  if (row?.status === 'estimated' && row.type) {
    const why = KIND[row.type];
    return why ? { act: 'demote', why, estimated: true } : null;
  }
  // No store row, or not sorted yet: the address alone, and an address may only demote.
  const intent = exitIntent(path);
  if (!intent || intent.why === 'funnel end') return null;
  return { act: 'demote', why: intent.why, estimated: true };
}

/** Whether leaving `path` is expected strongly enough to hide a finding on it. */
export function hidesExit(path: string, funnelEnds: readonly string[], types?: PageTypeLookup): boolean {
  return exitVerdict(path, funnelEnds, types)?.act === 'hide';
}
