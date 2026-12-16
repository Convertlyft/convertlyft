/**
 * WHAT THIS SITE CAN BE MEASURED FOR — read once per turn, before a figure is
 * narrated.
 *
 * THE DEFECT THIS EXISTS FOR, verbatim from a live Q&A on 2026-08-25:
 *
 *   "Your conversion rate is 0% for 2026-07-26 to 2026-08-25 (from cvl_kpi).
 * [removed when published: a note that named a real site or a private business detail]
 *
 * That site has never once received the event that DEFINES a conversion there.
 * Nobody took that measurement. There is no rate to be 0% — the honest
 * sentence is "we cannot measure conversions here, because the event that
 * marks one has never arrived", which is the voice law's own rule (`no
 * connector → "we cannot measure this yet", never "no effect"`) applied to an
 * event stream instead of a connector. A second turn was asked about July for
 * a workspace whose first event ever landed on 8 August and answered "0 people
 * and 0 visits" — a month nobody was watching, reported as a month nobody
 * came.
 *
 * THREE SHAPES, ONE MECHANISM. An absence is not turned into a careful
 * sentence by asking the model for one; the FIGURE IS NOT PUBLISHED. The
 * citation never reaches the sheet, gate rule (a) withholds any answer that
 * tries to state it, and the brief carries the limit so the model writes the
 * honest sentence instead of answering around a hole.
 *
 *   1. a signal that has never arrived      -> the metric derived from it is
 *      (`neverStamped`)                        unmeasurable, not zero
 *   2. a window before the data floor       -> no reading exists for it
 *      (`firstEventAt`)
 *   3. a conversion nothing defines         -> the definition is missing, so
 *      (`unreachable`)                         the figure measures nothing
 *
 * NOTHING NEW IS QUERIED FOR (1) AND (3). `funnelWiringOf` /
 * `stageWiringSets` are CVL-310's own all-time answer to "which steps are
 * mapped and have never once been stamped", already read by the funnel report
 * and the agent door. Deriving it a second time here would be a second place
 * for the owner's screen and Ask's answer to disagree. Only the data floor (2)
 * needed a reader, because none existed.
 */
import type { PgDriver } from './connections-store.ts';
import { funnelWiringOf, stageWiringSets } from '../../../packages/db/src/onboarding.ts';
import { firstEventAt } from '../../../packages/db/src/reports.ts';
import { asDbDriver, type AskToolOutcome } from './ask-tools.ts';
import type { Coverage } from '../../../packages/db/src/ask-coverage-limits.ts';

// CVL-649 S5.2: the pure half moved to packages/db, so S4's door runs the same limits.
export { CONVERSION_STAGE, coverageLimits, type Coverage, type CoverageLimits } from '../../../packages/db/src/ask-coverage-limits.ts';

export async function readCoverage(db: PgDriver, workspaceId: string): Promise<Coverage> {
  try {
    const driver = asDbDriver(db);
    const [wiring, floor] = await Promise.all([
      funnelWiringOf(driver, workspaceId),
      firstEventAt(driver, workspaceId),
    ]);
    const sets = stageWiringSets(wiring);
    return {
      firstEventAt: floor,
      neverStamped: sets.neverStamped,
      unreachable: sets.unreachable,
      read: true,
    };
  } catch {
    // The reason is a detail of our database and an owner cannot act on it.
    // What they CAN act on is knowing the conversion figure was withheld.
    return { firstEventAt: null, neverStamped: [], unreachable: [], read: false };
  }
}

/** The window a turn actually asked about, off the reading it qualifies.
 *  Null when no windowed reading ran, and then no floor rule can apply. */
export function askedWindow(
  outcomes: readonly AskToolOutcome[],
): { from: string; to: string } | null {
  const kpi = outcomes.find((o) => o.name === 'cvl_kpi' && o.ok);
  const window = (kpi?.payload as { window?: unknown } | undefined)?.window;
  if (typeof window !== 'object' || window === null) return null;
  const { from, to } = window as { from?: unknown; to?: unknown };
  return typeof from === 'string' && typeof to === 'string' ? { from, to } : null;
}
