'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import AppShell from '../components/app-shell';
import CopyFix from '../components/copy-fix';
import { DEFAULT_FILTERS, filterQuery, type FilterState } from '../filter-bar';
import { useWorkspace } from '../use-workspace';

/**
 * Errors (CVL-69 / S6) — the design draft's tpl-errors: crash-free visits,
 * open issues, people affected, then every error grouped into one row.
 *
 * Crash-free% is the same number and the same formula the Overview's KPI tile
 * prints. Titles render exactly as stored — `type: message` fingerprints, no
 * humanizer this epic (PRD A5).
 *
 * Declared deviations from the draft's tpl-errors:
 *  - COPY: the first tile keeps the draft's "Crash-free visits" label; the
 *    Overview's shipped tile calls the identical number "Crash-free sessions".
 *    Renaming the shipped tile is outside this slice; the figures are equal by
 *    construction (one function computes both).
 *  - REPLACED: the draft's "Investigating" status chip. `issue_groups` stores
 *    one flag — resolved — so the only honest states are Resolved, New (first
 *    seen inside the last week) and Open. A drawn "Investigating" would be a
 *    workflow this product does not track; the Issues view that owns the full
 *    ladder is beyond this epic.
 *  - ADDED: the status chip is a button (PRD story 25 — resolve and unresolve).
 *    The draft's Errors table draws no action; its Issues view, which does, is
 *    beyond this epic, so the chip itself carries the affordance.
 *  - ADDED: a stack disclosure per row. PRD story 12 ships symbolicated
 *    stacks and the drawn table has nowhere to put one.
 *  - ADDED (CVL-78 / T3): a second disclosure per row carrying the paste-ready
 *    builder instructions. Behind a disclosure on purpose — the row's one
 *    control is the status chip, and the instructions must not compete with it.
 *  - TRIMMED: the note's digest and Changes sentences (neither ships until
 *    S11 / CVL-13), and its "stacks exactly as your site reports them" claim,
 *    which stopped being true the moment symbolication was wired in.
 */

type IssueStatus = 'new' | 'open' | 'resolved';

interface Frame {
  fn?: string;
  file?: string;
  line?: number;
  col?: number;
  orig?: { source: string; line: number; column: number; name: string | null };
  sym_reason?: string;
}

interface Issue {
  fingerprint: string;
  title: string;
  path: string | null;
  site_wide: boolean;
  people: number;
  events: number;
  first_seen: string;
  resolved: boolean;
  status: IssueStatus;
  frames: Frame[];
  /** The paste-ready message for whoever built the site (CVL-78 / T3). */
  fix_instruction: string;
}

interface ErrorsReport {
  crash_free: {
    state: 'ok' | 'unmeasurable' | 'no_sessions';
    rate: number | null;
    previous_rate: number | null;
    sessionless_error_events: number;
  };
  totals: {
    open_issues: number;
    new_issues: number;
    people_affected: number;
    top_issue_people: number;
  };
  issues: Issue[];
}

/* CVL-202: tones are the v9 badge vocabulary (good/warn/bad), not the legacy
 * chip's 'ok'. */
const STATUS_CHIP: Record<IssueStatus, { tone: string; label: string }> = {
  new: { tone: 'bad', label: 'New' },
  open: { tone: 'warn', label: 'Open' },
  resolved: { tone: 'good', label: 'Resolved' },
};

const UP = 'M6 15l6-6 6 6';
const DOWN = 'M6 9l6 6 6-6';

function arrow(path: string): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

/** Percentage POINTS, never a percent of a percent — same rule as the KPI row. */
function pointDelta(current: number | null, previous: number | null): ReactNode {
  if (current === null || previous === null) return null;
  const points = (current - previous) * 100;
  if (Math.abs(points) < 0.05) return null;
  const up = points > 0;
  // CVL-202: 'lift' not 'up' — 'up' collides with an unrelated .cvl-home
  // label class under 203-v9-cascade's whole-app trailing-class check.
  return (
    <div className={up ? 'd lift' : 'd down'}>
      {arrow(up ? UP : DOWN)}
      {Math.abs(points).toFixed(1)} pt vs prior
    </div>
  );
}

function relativeDay(iso: string): string {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  return weeks < 9 ? `${weeks} weeks ago` : `${Math.floor(days / 30)} months ago`;
}

/** One stack line: the original source when a map resolved it, else the file
 *  the browser reported. Nothing is invented for frames that stayed minified. */
function StackLine({ frame }: { frame: Frame }) {
  if (frame.orig) {
    return (
      <li>
        <span className="orig">
          {frame.orig.name || frame.fn || '?'} — {frame.orig.source}:{frame.orig.line}
        </span>
        <span className="min">
          {' '}
          ({frame.file}:{frame.line})
        </span>
      </li>
    );
  }
  return (
    <li>
      <span className="min">
        {frame.fn || '?'} — {frame.file ?? 'unknown file'}:{frame.line ?? 0}
      </span>
      {/* CVL-156 S6: a minified line says why it stayed minified, so "no map
          uploaded" never reads the same as "your map missed this line". */}
      {frame.sym_reason ? <span className="reason"> {frame.sym_reason}</span> : null}
    </li>
  );
}

export default function ErrorsPage() {
  const { workspace, loadError } = useWorkspace();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [report, setReport] = useState<ErrorsReport | null>(null);
  const [reload, setReload] = useState(0);
  // Two distinct outcomes, because they are two distinct facts: 403 is the
  // product telling you what your role may do; anything else is us failing.
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  // Memoized on the filter STATE — see kpi-row.tsx: a per-render query string
  // carries the current millisecond and turns this effect into a fetch loop.
  const query = useMemo(() => filterQuery(filters), [filters]);

  useEffect(() => {
    if (!workspace) return;
    // A refetch is a fresh look at the section: neither message survives it.
    setDenied(false);
    setFailed(false);
    let cancelled = false;
    fetch(`/api/reports/errors?${query.replace(/^&/, '')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ErrorsReport | null) => {
        if (!cancelled && data) setReport(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspace, query, reload]);

  async function toggleResolved(issue: Issue): Promise<void> {
    const res = await fetch(`/api/issues/${encodeURIComponent(issue.fingerprint)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ resolved: !issue.resolved }),
    }).catch(() => null);
    // Read-only members may open this section but never change it — but ONLY a
    // 403 establishes that. A dropped connection, a 404 or a 500 says nothing
    // about permissions, and claiming it does states a fact about the reader's
    // role the product has not learned.
    if (res?.status === 403) {
      setDenied(true);
      return;
    }
    if (!res || !res.ok) {
      setFailed(true);
      return;
    }
    setDenied(false);
    setFailed(false);
    setReload((n) => n + 1);
  }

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

  const crashFree = report?.crash_free;
  const totals = report?.totals;
  const issues = report?.issues ?? [];

  return (
    <AppShell
      title="Errors"
      current="/app/errors"
      workspace={workspace}
      filters={filters}
      onFiltersChange={setFilters}
    >
      <div className="v9">
      {/* CVL-202 seam 8. Structure and classes come from apps/web/app/v9.css —
          no page-local CSS, which is the point: if this page needed a rule of
          its own the framework would not generalise. See docs/design/V9.md. */}
      <div className="kpis kpis--3">
        <div className="kpi">
          <div className="l">Crash-free visits</div>
          <div className="v">
            {crashFree?.state === 'ok' && crashFree.rate !== null
              ? `${(crashFree.rate * 100).toFixed(1)}%`
              : '—'}
          </div>
          {crashFree?.state === 'ok' ? (
            pointDelta(crashFree.rate, crashFree.previous_rate)
          ) : crashFree?.state === 'unmeasurable' ? (
            <div className="z">
              We saw {crashFree.sessionless_error_events} error
              {crashFree.sessionless_error_events === 1 ? '' : 's'} reported from your server. This
              rate is measured on visits, so it cannot count them.
            </div>
          ) : (
            <div className="z">This fills in once real visitors load a page.</div>
          )}
        </div>
        <div className="kpi">
          <div className="l">Open issues</div>
          <div className="v">{totals ? totals.open_issues.toLocaleString('en-US') : '—'}</div>
          {totals && totals.new_issues > 0 ? (
            <div className="d warn">
              {arrow(UP)}
              {totals.new_issues} new this week
            </div>
          ) : null}
        </div>
        <div className="kpi">
          <div className="l">People affected</div>
          <div className="v">{totals ? totals.people_affected.toLocaleString('en-US') : '—'}</div>
          {totals && totals.people_affected > 0 ? (
            <div className="d mut">
              {totals.top_issue_people} of {totals.people_affected} from one issue
            </div>
          ) : null}
        </div>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2>Issues, grouped</h2>
          <span className="sub">every error is one row, however often it fires</span>
        </div>
        {report === null ? (
          // LOADING IS NOT EMPTY (same rule as the board's LOADING_BODY):
          // "nothing broke" is a verdict on a read still in flight.
          <p className="loading">Loading…</p>
        ) : issues.length === 0 ? (
          <div className="locked">
            <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 3.5 21.5 20h-19L12 3.5Z" />
              <path d="M12 10v4.5M12 17.5v.5" />
            </svg>
            <h3>Nothing broke in this range</h3>
            <p>
              Errors your visitors hit land here on their own, grouped so one bug is one row however
              often it fires.
            </p>
          </div>
        ) : (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>What broke</th>
                  <th>Where</th>
                  <th className="num">People</th>
                  <th className="num">First seen</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {issues.map((issue) => (
                  <tr key={issue.fingerprint}>
                    <td>
                      {issue.title}
                      {issue.frames.length > 0 ? (
                        <details className="stack">
                          <summary>Stack</summary>
                          <ol>
                            {issue.frames.map((frame, i) => (
                              <StackLine key={i} frame={frame} />
                            ))}
                          </ol>
                        </details>
                      ) : null}
                      {/* T3: behind its own disclosure, never a second control
                          competing with the row's status chip. */}
                      <details className="stack">
                        <summary>What to tell your builder</summary>
                        <CopyFix text={issue.fix_instruction} />
                      </details>
                    </td>
                    <td>{issue.site_wide ? 'site-wide' : (issue.path ?? '—')}</td>
                    <td className="num">{issue.people.toLocaleString('en-US')}</td>
                    <td className="num">{relativeDay(issue.first_seen)}</td>
                    <td>
                      <button
                        type="button"
                        className={`badge ${STATUS_CHIP[issue.status].tone}`}
                        onClick={() => void toggleResolved(issue)}
                        title={issue.resolved ? 'Mark as not fixed' : 'Mark as fixed'}
                      >
                        {STATUS_CHIP[issue.status].label}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="note">
          {denied ? (
            'Only the workspace owner can change an issue’s status.'
          ) : failed ? (
            // A failed write is the product broken — the red state, never a
            // muted aside (BRAND.md: red = broken).
            <span className="fail">We couldn’t update that issue — please try again.</span>
          ) : (
            'Where a source map has been uploaded for the release, stacks are resolved back to your original files; everything else is shown exactly as your site reported it. Mark an issue resolved when you have fixed it — if it comes back, mark it open again.'
          )}
        </div>
      </div>
      </div>
    </AppShell>
  );
}
