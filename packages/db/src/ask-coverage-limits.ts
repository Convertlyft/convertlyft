/**
 * CVL-649 S5.2 — what a site cannot be measured for, as citation ids to withhold and the lines said instead. Pure, so
 * both readers of Ask's tools run it: the in-process Chat (apps/connect-server/lib/ask-coverage.ts, which reads the
 * Coverage from the database and explains why this exists) and S4's door (ask-mcp-door.ts), which reads it through
 * production's door on the step credential and hands the loop `limits` with cvl_kpi and cvl_sessions_summary.
 */

/** The stage key that defines a conversion, on every template. The ecommerce
 *  templates map a `purchase` event onto it; lead-gen maps a secret-key event.
 *  Either way it is the rung `cvl_kpi` counts conversions against. */
export const CONVERSION_STAGE = 'purchase';

export interface Coverage {
  /** The first event this site ever sent, ISO. Null = none, ever. */
  firstEventAt: string | null;
  /** Stage keys mapped for this workspace and never once stamped, all time. */
  neverStamped: string[];
  /** Stage keys nothing here can ever stamp — no mapping at all. */
  unreachable: string[];
  /** False when the coverage read itself failed. Fails CLOSED: an unchecked
   *  conversion figure is withheld rather than assumed sound. */
  read: boolean;
}

export interface CoverageLimits {
  /** Citation ids that must not be published — an absence, not a figure. */
  blocked: Set<string>;
  /** Said in the same breath as the finding, in the owner's words. */
  lines: string[];
}

/** Every figure `cvl_kpi` counts over the window it was given. A window with
 *  no data behind it makes all of them absences rather than measurements. */
const WINDOWED = [
  'kpi.visitors',
  'kpi.sessions',
  'kpi.converted_sessions',
  'kpi.conversion_rate',
  'kpi.crash_free_rate',
  'kpi.engaged_ms_median',
  'kpi.lcp_p75',
];

/** Everything derived from the conversion rung, from either reader. */
const CONVERSION = [
  'kpi.conversion_rate',
  'kpi.converted_sessions',
  'sessions.converted',
];

/** `cvl_sessions_summary`'s all-time counts. Only a site that has never sent
 *  anything makes these absences too. */
const ALL_TIME = [
  'sessions.total',
  'sessions.converted',
  'sessions.crashed',
  'sessions.crash_free_rate',
  'sessions.engaged_ms_median',
];

const day = (iso: string): string => iso.slice(0, 10);

export function coverageLimits(
  coverage: Coverage,
  window: { from: string; to: string } | null,
): CoverageLimits {
  const blocked = new Set<string>();
  const lines: string[] = [];
  const block = (ids: readonly string[]): void => ids.forEach((id) => blocked.add(id));

  if (!coverage.read) {
    block(CONVERSION);
    lines.push(
      'We could not check what this site is set up to count as a sale or enquiry, so no figure for ' +
        'sales and enquiries is shown here. A number we cannot stand behind is worse than no number.',
    );
    return { blocked, lines };
  }

  // 1. NOTHING HAS EVER ARRIVED. Every count over every window is an absence.
  if (coverage.firstEventAt === null) {
    block(WINDOWED);
    block(ALL_TIME);
    lines.push(
      'Nothing has ever arrived from this site, so there is no figure to report over any period. ' +
        'Every figure would be missing data rather than a zero. That is an install problem, not a ' +
        'measurement — check the tracking snippet is on the live pages.',
    );
    return { blocked, lines };
  }

  const floor = day(coverage.firstEventAt);

  // 2. THE DATA FLOOR. Before it we were not watching, and a count of a period
  //    nobody watched is not a count of nothing happening.
  if (window && window.to < floor) {
    block(WINDOWED);
    lines.push(
      `We have nothing from this site before ${floor} — that is the first event we ever received. ` +
        `The period asked about ends before it, so there is no figure for it at all. The figures ` +
        `for that period are missing data, not zeros.`,
    );
  } else if (window && window.from < floor) {
    lines.push(
      `We have nothing from this site before ${floor}, so these figures cover ${floor} to ` +
        `${window.to} rather than the whole period asked about.`,
    );
  }

  // 3. THE CONVERSION RUNG. Mapped and never once stamped, or not mapped at
  //    all. Both make a conversion rate a measurement of a thing nobody
  //    defined; neither makes it zero.
  if (coverage.unreachable.includes(CONVERSION_STAGE)) {
    block(CONVERSION);
    lines.push(
      'Nothing on this site is set up to count as a sale or enquiry — nothing is connected to the ' +
        'step that marks one — so we cannot measure sales and enquiries here at all. A rate of zero would be ' +
        'measuring a definition that does not exist.',
    );
  } else if (coverage.neverStamped.includes(CONVERSION_STAGE)) {
    block(CONVERSION);
    lines.push(
      'We cannot measure sales and enquiries on this site. The event that marks one has never arrived — ' +
        "not once, in this site's whole history — so there is no rate to report. Zero would be a " +
        'measurement nobody took. Send that event and it becomes measurable.',
    );
  }

  // The other steps that have never fired, named rather than left as empty
  // bars a reader will take for no traffic.
  const others = coverage.neverStamped.filter((key) => key !== CONVERSION_STAGE);
  if (others.length > 0) {
    lines.push(
      `These funnel steps have never once been recorded on this site: ${others.join(', ')}. ` +
        'They are empty because nothing has ever reached them, which is not the same as nobody ' +
        'getting there.',
    );
  }

  return { blocked, lines };
}
