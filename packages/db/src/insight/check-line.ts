/**
 * "HOW WE'LL CHECK", FROM THE PREDICTION A FINDING ALREADY STORES (CVL-388 name-the-fix, owner rule 2026-10-20).
 *
 * Nineteen rules write a prediction with every finding — the metric, its direction, the size and the day it is due
 * (insights.predicted_metric / _direction / _delta_pct / verify_after) — and the to-do never showed it: every one read
 * "the weekly check looks again on Monday". Here it becomes the owner's sentence. A metric this file has no words for
 * gets null, and the reader keeps its own line: nothing is invented.
 */
import { ACTIONS, SOURCES, type ResultWords } from '../owner-words';
import { MOVE_BAND, isCountMetric } from './verdict-band';
import { BRAND_COPY } from './brand-copy';

export interface Prediction { metric: string | null; direction: string | null; delta_pct: number | null; verify_after: string | null }

const stepWords = (pair: string): string | null => {
  const m = /^(.+)->(.+)$/.exec(pair);
  if (!m) return null;
  const w = (k: string) => (ACTIONS as Record<string, string>)[k] ?? k.replace(/_/g, ' ');
  return `the share of people who go from “${w(m[1]!)}” to “${w(m[2]!)}”`;
};

/** What the metric counts, in owner words, by its key (the part before the first ':') and its subject. */
function measure(key: string, subject: string, words: ResultWords): string | null {
  switch (key) {
    case 'friction.rageclick': return `repeated clicks on ${subject}`;
    case 'friction.dead_click': return `clicks that do nothing on ${subject}`;
    case 'friction.dead_cta': return `taps on the contact button on ${subject} that do nothing`;
    case 'page.exit': return `visits that end on ${subject}`;
    case 'page.slow': return `very slow loads of ${subject}`;
    case 'vitals.poor_share': return `page views in the poor band for ${subject.toUpperCase()}`;
    case 'error.thrown': return 'reports of this error';
    case 'session.crashed': return 'visits that hit an error';
    case 'ecom.step': return stepWords(subject);
    case 'form.completion': return 'forms sent, of forms started';
    case 'contact.click': return `taps to contact you on ${subject}`;
    case 'channel.conversion': {
      const label = (SOURCES as Record<string, { label: string }>)[subject]?.label ?? subject;
      return `${words.many} from ${label}`;
    }
    case 'conversions': return `${words.many} recorded`;
    case 'attribution.unknown': return 'visits with no source we can name';
    case 'seo.rank_lost': return 'searches you lost your position in';
    case 'seo.brand_unrecognised': return BRAND_COPY.check;
    default: return null;
  }
}

const dayWords = (day: string | null): string | null => {
  if (!day || !/^\d{4}-\d{2}-\d{2}/.test(day)) return null;
  return new Date(`${day.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

/** How a finding's to-do leaves the list (todos.ts syncTodos): the run that no longer finds it ends it, to Fixed only
 *  if the owner pressed "I fixed it". */
export const LEAVES = 'When the check no longer finds this, it leaves your list (under Fixed, if you pressed “I fixed it”).';

const FRACTION: Record<number, string> = { 0.1: 'a tenth', 0.2: 'a fifth', 0.25: 'a quarter', 0.5: 'half' };
/** judge()'s real bar in words: it tests the direction past MOVE_BAND, never the predicted size. */
export const BAR = FRACTION[MOVE_BAND] ?? `${Math.round(MOVE_BAND * 100)}%`;

/** "We check: from Oct 27, the Monday check compares repeated clicks on /cart with before. It counts as working if it
 *  falls by at least a fifth and the visits are enough to rule out chance. …" — the measuring is verifyDue
 *  (insight/store.ts) on the first weekly run on or after verify_after; judge() applies the one rule (math.ts
 *  diffVerdict: past MOVE_BAND in the predicted direction AND the 95% interval past 0), and says it cannot tell when
 *  too few visits came. CVL-921 S14 (owner Q-S14): no predicted size ("we expect about N%"); a bare count gets no
 *  verdict, so its line names no bar. Null when the metric has no words here. */
export function checkLine(p: Prediction | null | undefined, words: ResultWords): string | null {
  if (!p?.metric || (p.direction !== 'up' && p.direction !== 'down')) return null; // judge() is inconclusive without one
  const i = p.metric.indexOf(':');
  const what = measure(i < 0 ? p.metric : p.metric.slice(0, i), i < 0 ? '' : p.metric.slice(i + 1), words);
  if (!what) return null;
  const way = p.direction === 'down' ? 'fall' : 'rise';
  const when = dayWords(p.verify_after);
  const rule = isCountMetric(p.metric) ? ''
    : ` It counts as working if it ${way}s by at least ${BAR} and the visits are enough to rule out chance. If too few visits came to compare, it says it can’t tell yet.`;
  return `We check: ${when ? `from ${when}, ` : ''}the Monday check compares ${what} with before.${rule} ${LEAVES}`;
}
