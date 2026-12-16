'use client';

import AppShell from '../components/app-shell';
import ChangePanel from '../components/change-panel';
import { useWorkspace } from '../use-workspace';

/**
 * Activity (CVL-202) — what changed on your site, and whether it helped.
 *
 * ONE OF THE TWO SURFACES THE FRAMEWORK WAS NEVER ASKED TO DRAW. The ticket's
 * route table marks this NEW, with `activity.html` as its reference and no data
 * behind it: *"ships reading whatever change markers exist today; fills up when
 * CVL-99 lands the ledger"*. Measured 2026-08-19, `/app/activity` answered
 * `404 /404` in production while every ported surface answered 200.
 *
 * NO SECOND READER. `components/change-panel` already reads `/api/changes` and
 * composes every sentence server-side so nothing here can invent a verdict
 * (lib/verdict-copy). Writing a second changes reader for this page would be
 * the same "two machines for one job" failure CVL-191 refuses, and the two
 * would drift the first time a verdict's wording changed. So this page is the
 * shell, the heading, and that panel.
 *
 * WHAT IT IS NOT YET. CVL-99's change ledger does not exist, so the only rows
 * here are the markers a person created by pressing "I changed something" plus
 * whatever `data-release` the tracker happened to stamp. The panel says so
 * itself in its own empty state; this page does not add a second claim about
 * coverage on top of it.
 *
 * NO FRESHNESS LINE. `.pagehead` carries one per data source and the framework
 * means it literally — `f-live` / `f-hourly` / `f-nightly` are cadence claims.
 * Change markers arrive when a person makes one, on no cadence at all, so any
 * of the three would be a lie about a schedule that does not exist.
 */
export default function ActivityPage() {
  const { workspace, loadError } = useWorkspace();

  if (!workspace) {
    return (
      <main className="container">
        <p className="muted">
          {loadError
            ? 'We could not open your workspace. Please refresh the page.'
            : 'Opening your workspace…'}
        </p>
      </main>
    );
  }

  return (
    <AppShell title="Activity" current="/app/activity" workspace={workspace}>
      {/* CVL-348: the v9 scope class is what makes v9.css's rules apply at all —
          .pagehead has no styling home outside it. ChangePanel carries its own. */}
      <div className="v9">
        <div className="pagehead">
          <h1 className="page-title">What changed, and what happened next</h1>
        </div>
        <ChangePanel />
      </div>
    </AppShell>
  );
}
