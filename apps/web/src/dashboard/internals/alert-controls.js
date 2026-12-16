// The Alerts page's small pure decisions: what a snooze choice means as an
// instant, and what a write that did not save says.
//
// Split out because there is no React test harness in this repo (vitest runs
// with environment:'node' and .test.tsx is not collected) — the convention is a
// pure module plus a .test.ts, exactly as internals/digestsPage.js has one.
// The component stays mechanical.
//
// The create form's vocabulary and the four-way grouping left with the redesign
// (app audit 2026-09-30, 06-follow-up/alerts): every condition is now a
// switchable row (alert-catalogue.js), and creating one is switching it on.

/**
 * How long "snooze" can mean.
 *
 * Bounded, and every option is well inside the 90 days the write route accepts.
 * There is deliberately no "forever": an alert quieted for ever is an alert
 * that is OFF, and the page says so for that — a rule that claims to be
 * watching while it can never speak is the kind of quiet lie this whole feature
 * exists to avoid.
 */
export const SNOOZE_CHOICES = [
  { days: 1, label: 'Until tomorrow' },
  { days: 7, label: 'For a week' },
  { days: 30, label: 'For a month' },
];

/** A snooze choice as an absolute instant. The caller supplies `now` so the
 *  arithmetic is testable without a clock. */
export function snoozeUntilIso(days, now) {
  return new Date(Date.parse(now) + days * 86_400_000).toISOString();
}

/**
 * What a write that did not save says — never a silent no-op. The service's own
 * sentence word for word when it gave one (alert-routes.ts decides what a rule
 * may be, and says why when it refuses), and otherwise the plain fact.
 */
export function refusalSentence(res) {
  if (res?.status === 0) return 'We could not reach the service that saves this, so nothing changed.';
  if (typeof res?.body?.reason === 'string' && res.body.reason !== '') return res.body.reason;
  if (res?.status === 403) return 'You cannot change alerts on this site, so nothing changed.';
  return 'That did not save, and nothing changed.';
}
