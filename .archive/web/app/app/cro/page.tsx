'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import AppShell from '../components/app-shell';
import { DEFAULT_FILTERS, filterQuery, type FilterState } from '../filter-bar';
import { useWorkspace } from '../use-workspace';
import HeatmapPanel from './heatmap-panel';

/**
 * Funnel & behavior (CVL-68 / S5) — the design draft's tpl-cro: where visitors
 * struggle, and how far they get through your forms.
 *
 * Rage and dead clicks are classified at read time from click rows the tracker
 * already stores, on the PRD's pinned constants. The API sends the thresholds
 * with the data so this page can say what it counted in plain words instead of
 * keeping a second copy of the numbers.
 *
 * Declared deviations from the draft's tpl-cro:
 *  - LANDED (S8, CVL-71): the Click heatmap panel and its Desktop/Mobile
 * [removed when published: a note that named a real site or a private business detail]
 *    cron. The S5 note that recorded its omission is retired with it.
 *  - MOVED, not dropped: the Top pages panel S5 had substituted into that slot
 *    now runs full-width UNDER the pairing. PRD story 10 requires engaged time
 *    and scroll depth per page and the draft draws neither, so the panel has to
 *    live somewhere; below the grid it keeps the drawn two-column read intact
 *    and gets the width its four columns wanted anyway.
 *  - ADDED to the heatmap's drawn note: what the dots actually mean. The
 *    tracker (frozen) measures clicks against the WINDOW with no scroll
 *    offset, so the overlay is honest about window position and not about
 *    which element was hit. The draft's note implies neither, but a picture
 *    this literal invites the stronger reading, so the panel says it outright.
 *  - CHANGED in the heatmap's panel head: the draft prints one fixed path
 *    (`/products/linen-set`); the cron captures N pages, so the label becomes a
 *    picker when there is more than one to choose from.
 *  - OMITTED, and now permanently: the Friction signals list's third row,
 *    "Drop point". S11 shipped the detector that would feed it, so the reason
 *    is no longer "not built" — it is that the row cannot be honest here. This
 *    list is scoped by the filter bar; a stage leak is a fixed single-day
 *    finding, and a day-scoped row inside a range-scoped list misdates itself
 *    against whatever range the reader picked. The draft's own drawing of the
 *    row is step-level ("Shipping step"), a diagnosis the stage-level detector
 *    cannot produce and PRD A8 already deleted from the landing. The digest's
 *    conversion rows therefore link to the Overview funnel's stage drill-down
 *    (`/app?stage=…`), which does answer "what happens between these two
 *    steps": arrivals, sources, what they did, and the trend.
 *  - The funnel itself is not repeated here: the draft draws it on the
 *    Overview (tpl-overview) and this view has no funnel panel of its own.
 */

interface PageRow {
  path: string;
  views: number;
  engaged_ms_median: number | null;
  engaged_samples: number;
  scroll_depth_median: number | null;
  scroll_samples: number;
}

interface FrictionRow {
  path: string | null;
  target: string | null;
  target_key: string;
  count: number;
  people: number;
}

interface FormRow {
  key: string;
  label: string | null;
  path: string | null;
  starts: number;
  submits: number;
  completion_rate: number | null;
}

interface BehaviorReport {
  pages: PageRow[];
  rage_clicks: FrictionRow[];
  dead_clicks: FrictionRow[];
  forms: FormRow[];
  thresholds: {
    rage_click_min_clicks: number;
    rage_click_window_ms: number;
    dead_click_window_ms: number;
    page_median_min_samples: number;
  };
}

/** SEO S1 (CVL-89): one landing page × one channel, from /api/reports/paths. */
interface LandingRow {
  path: string;
  channel: string;
  sessions: number;
  engaged_ms_avg: number;
  conversions: number;
  crashes: number;
}

interface PathsReport {
  status: 'ok' | 'before_data_floor';
  data_floor?: string;
  rows?: LandingRow[];
}

function engagedTime(ms: number | null): string {
  if (ms === null) return '—';
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function people(n: number): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'person' : 'people'}`;
}

function Empty({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    // `.empty`, not `.locked`. Seam 6 drew that line — a connected source with
    // no rows yet is not a surface closed to you — and this component is the
    // former. The heatmap's four `.locked` states are the latter: no site
    // address, capture failed, load failed.
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

const PAGES_ICON = (
  <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 5h16M6.5 12h11M9.5 19h5" />
  </svg>
);

export default function BehaviorPage() {
  const { workspace, loadError } = useWorkspace();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [report, setReport] = useState<BehaviorReport | null>(null);
  const [pathsReport, setPathsReport] = useState<PathsReport | null>(null);
  // Memoized on the filter STATE — see kpi-row.tsx: a per-render query string
  // carries the current millisecond and turns this effect into a fetch loop.
  const query = useMemo(() => filterQuery(filters), [filters]);

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    fetch(`/api/reports/behavior?${query.replace(/^&/, '')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BehaviorReport | null) => {
        if (!cancelled && data) setReport(data);
      })
      .catch(() => {});
    fetch(`/api/reports/paths?${query.replace(/^&/, '')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PathsReport | null) => {
        if (!cancelled && data) setPathsReport(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspace, query]);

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

  const pages = report?.pages ?? [];
  const rage = report?.rage_clicks ?? [];
  const dead = report?.dead_clicks ?? [];
  const forms = report?.forms ?? [];
  const thresholds = report?.thresholds;
  const rageSeconds = thresholds ? thresholds.rage_click_window_ms / 1000 : 1;
  const deadSeconds = thresholds ? thresholds.dead_click_window_ms / 1000 : 1;
  // A median over one reading looks exactly as solid as one over five thousand,
  // so below the floor the cell shows a dash and the note names the floor.
  const minSamples = thresholds?.page_median_min_samples ?? 5;
  const median = (value: string, samples: number): string =>
    samples >= minSamples ? value : '—';

  return (
    <AppShell
      title={'Funnel & behavior'}
      current="/app/cro"
      workspace={workspace}
      filters={filters}
      onFiltersChange={setFilters}
    >
      {/* CVL-202 seam 6: the last of the three undrawn surfaces. `HeatmapPanel`
          renders inside this wrapper and has no other consumer, so the scope
          belongs to the page — unlike `ChannelCards`, which the onboarding
          wizard also renders and therefore carries its own. */}
      <div className="v9">
      <div className="split">
        <HeatmapPanel filters={filters} />

        <div>
          <div className="card">
            <div className="cardhead">
              <h2>Friction signals</h2>
            </div>
            <div>
              {report === null ? (
                // LOADING IS NOT EMPTY (same rule as the board's LOADING_BODY):
                // "nothing is fighting your visitors" is a verdict on a read
                // that has not come back yet.
                <p className="muted body">
                  Loading…
                </p>
              ) : rage.length === 0 && dead.length === 0 ? (
                <p className="muted body">
                  Nothing is fighting your visitors in this range.
                </p>
              ) : (
                <ul className="list">
                  {/* Rage and dead clicks are one severity — friction, a leak
                      — and two kinds of the same severity share one tone
                      (BRAND.md §Color). Red stays reserved for broken. */}
                  {rage.map((row) => (
                    <li className="item row" key={`rage-${row.path}-${row.target_key}`}>
                      <span className="badge warn">Rage clicks</span>
                      <span>{row.target ?? 'Unnamed element'}</span>
                      <span className="path">{row.path ?? '—'}</span>
                      <span className="meta">{people(row.people)}</span>
                    </li>
                  ))}
                  {dead.map((row) => (
                    <li className="item row" key={`dead-${row.path}-${row.target_key}`}>
                      <span className="badge warn">Dead clicks</span>
                      <span>{row.target ?? 'Unnamed element'}</span>
                      <span className="path">{row.path ?? '—'}</span>
                      <span className="meta">
                        {row.count.toLocaleString('en-US')} click{row.count === 1 ? '' : 's'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="note">
              Rage clicks are {thresholds?.rage_click_min_clicks ?? 3} or more clicks on the same
              thing within {rageSeconds} second{rageSeconds === 1 ? '' : 's'}. Dead clicks are
              clicks where nothing happened on the page for the next {deadSeconds} second
              {deadSeconds === 1 ? '' : 's'}.
            </div>
          </div>

          <div className="card">
            <div className="cardhead">
              <h2>Forms</h2>
              <span className="sub">start vs. submit</span>
            </div>
            <div>
              {report === null ? (
                <p className="muted body">
                  Loading…
                </p>
              ) : forms.length === 0 ? (
                <p className="muted body">
                  No form activity in this range.
                </p>
              ) : (
                forms.map((form) => (
                  <div className="frow" key={form.key}>
                    <span className="fl">{form.label ?? form.key}</span>
                    <div
                      className="bar"
                      style={{ width: `${Math.round((form.completion_rate ?? 0) * 100)}%` }}
                    />
                    <span className="fv num">
                      {form.starts} / {form.submits}
                      {form.completion_rate === null
                        ? ''
                        : ` · ${Math.round(form.completion_rate * 100)}%`}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2>Top pages</h2>
          <span className="sub">most-visited first · time on the page → how far down they read</span>
        </div>
        {report === null ? (
          <div>
            <p className="muted body">
              Loading…
            </p>
          </div>
        ) : pages.length === 0 ? (
          <Empty icon={PAGES_ICON} title="No page activity yet">
            Time on page and scroll depth arrive with your visitors&apos; first full page view.
          </Empty>
        ) : (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Page</th>
                  <th className="num">Views</th>
                  <th className="num">Time on page</th>
                  <th className="num">Read down to</th>
                </tr>
              </thead>
              <tbody>
                {pages.map((page) => (
                  <tr key={page.path}>
                    <td>{page.path}</td>
                    <td className="num">{page.views.toLocaleString('en-US')}</td>
                    <td className="num">
                      {median(engagedTime(page.engaged_ms_median), page.engaged_samples)}
                    </td>
                    <td className="num">
                      {median(
                        page.scroll_depth_median === null ? '—' : `${page.scroll_depth_median}%`,
                        page.scroll_samples,
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="note">
          Time on page is the median engaged time of one visit — the seconds someone was actually
          looking, not the tab sitting open. Both medians need at least {minSamples} readings
          before we show them, so a page with fewer shows a dash rather than a number one visit
          could swing.
        </div>
      </div>

      {/* SEO S1 (CVL-89): landing page × channel, sessions-based. Floor-aware —
          a range that reaches back before the workspace's data floor gets the
          floor date in plain words, never numbers that would be wrong. Clamped
          server-side to workspaces that actually HAVE pre-floor visits, so the
          "earlier visits were stored" copy below is only ever shown when it is
          true — a fresh tenant's open or 28-day range serves numbers. */}
      <div className="card">
        <div className="cardhead">
          <h2>Landing pages</h2>
          <span className="sub">where each visit started · by traffic channel</span>
        </div>
        {pathsReport === null ? (
          <div>
            <p className="muted body">
              Loading…
            </p>
          </div>
        ) : pathsReport.status === 'before_data_floor' ? (
          <div>
            <p className="muted body">
              Landing-page numbers start {pathsReport.data_floor}. Earlier visits were stored
              before we recorded the landing page and channel, so numbers over this range would be
              wrong — pick a range that starts on or after that day.
            </p>
          </div>
        ) : (pathsReport.rows ?? []).length === 0 ? (
          <Empty icon={PAGES_ICON} title="No landing pages yet">
            Each visit&apos;s first page and the channel that brought it land here with your next
            visitors.
          </Empty>
        ) : (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Landing page</th>
                  <th>Channel</th>
                  <th className="num">Visits</th>
                  <th className="num">Engaged time</th>
                  <th className="num">Conversions</th>
                  <th className="num">Crashes</th>
                </tr>
              </thead>
              <tbody>
                {(pathsReport.rows ?? []).map((row) => (
                  <tr key={`${row.path}|${row.channel}`}>
                    <td>{row.path}</td>
                    <td>{row.channel}</td>
                    <td className="num">{row.sessions.toLocaleString('en-US')}</td>
                    <td className="num">{engagedTime(row.engaged_ms_avg)}</td>
                    <td className="num">{row.conversions.toLocaleString('en-US')}</td>
                    <td className="num">{row.crashes.toLocaleString('en-US')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="note">
          A visit counts once, on the page it started on. Your own visits to your site are
          excluded. Engaged time is the average per visit; conversions and crashes count visits
          where one happened.
        </div>
      </div>
      </div>
    </AppShell>
  );
}
