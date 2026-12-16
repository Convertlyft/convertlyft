'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import AppShell from '../components/app-shell';
import { DEFAULT_FILTERS, filterQuery, type FilterState } from '../filter-bar';
import { useWorkspace } from '../use-workspace';

/**
 * Performance (CVL-70 / S7) — the design draft's tpl-perf: page speed for real
 * visitors, p75, page by page.
 *
 * Every figure comes from /api/reports/vitals, whose LCP p75 is the same
 * computation the Overview's KPI tile prints. A metric no browser reported for
 * a page shows a dash — never a 0.0s that reads as instant.
 *
 * Declared deviations from the draft's tpl-perf:
 *  - OMITTED: the Device segmented control (All / Desktop / Mobile). Device is
 *    not one of the filters the shipped filter bar carries (PRD A1 carries
 *    date, source and campaign), so a drawn control here would either no-op or
 *    invent a filter dimension this slice was not asked for. The drawn table
 *    is the "all devices combined" one the draft's own sub-copy describes.
 *  - TRIMMED: the note's last two sentences. They describe the Insight digest
 *    flagging regressions and a drafted fix shipping through Changes — neither
 *    is shipped (S11 / CVL-13), and the draft's own rule is that nothing links
 *    to an unshipped view.
 *  - ADDED to the note, in their place: one sentence naming Good / Needs work
 *    / Poor as the published Core Web Vitals thresholds, measured on real
 *    visitors' devices rather than in a lab. The chips ship in this table and
 *    nothing else on the page says what decides them once the trimmed
 *    sentences are gone.
 *  - REWORDED: the panel sub keeps the draft's "all devices combined" — the
 *    Device omission's own justification, and the one line on the page that
 *    admits the table blends phones and desktops — but drops the draft's
 *    "sample shows", which was true only of its illustrative rows.
 */

type VitalStatus = 'good' | 'needs_work' | 'poor' | null;

interface Metric {
  p75_ms?: number | null;
  p75?: number | null;
  samples: number;
  status: VitalStatus;
  /** CVL-327. `sub_threshold` = measured, and over too few readings to say. */
  state?: 'ok' | 'absent' | 'sub_threshold';
  /** The sentence for it, composed server-side by the same helper the KPI
   *  header uses — never re-worded here, or one limit gets two wordings. */
  reason?: string;
}

interface PathRow {
  path: string | null;
  samples: number;
  lcp: Metric;
  cls: Metric;
  inp: Metric;
  status: VitalStatus;
}

interface VitalsReport {
  min_sample?: number;
  paths: PathRow[];
}

/** Poor is the deep end of the same severity Needs work names — a leak, not
 *  the product broken — so both wear the warn tone (BRAND.md §Color: two kinds
 *  of the same severity share one tone; red is reserved for broken). */
const STATUS_CHIP: Record<Exclude<VitalStatus, null>, { tone: string; label: string }> = {
  good: { tone: 'good', label: 'Good' },
  needs_work: { tone: 'warn', label: 'Needs work' },
  poor: { tone: 'warn', label: 'Poor' },
};

/** A measurement nobody took is a dash, not a zero. */
function seconds(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? '—' : `${(ms / 1000).toFixed(1)}s`;
}

function millis(ms: number | null | undefined): string {
  return ms === null || ms === undefined ? '—' : `${Math.round(ms)}ms`;
}

function ratio(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : value.toFixed(2);
}

function chip(status: VitalStatus): ReactNode {
  if (status === null) return null;
  const { tone, label } = STATUS_CHIP[status];
  return <span className={`badge ${tone}`}>{label}</span>;
}

/**
 * CVL-327 — a cell for a metric measured over too few readings to report.
 *
 * Production showed `1.7s · Good` here over fourteen page loads while `/app`,
 * on the same session, said that number was not reportable. A dash alone would
 * have been half the fix: a dash reads as "nobody measured it", and something
 * WAS measured — there is just not enough of it to say. So the cell carries the
 * count, and the server's own sentence is the title, which is where this page
 * already puts its qualifications.
 */
function cell(m: Metric, render: (v: number | null | undefined) => string): ReactNode {
  if (m.state === 'sub_threshold') {
    // `muted` and nothing else: `203`'s cascade gate refuses a class no rule can
    // reach, and a wrapper invented for one cell is exactly what it is for.
    return (
      <span className="muted" title={m.reason}>
        — ({m.samples} so far)
      </span>
    );
  }
  return render('p75' in m && m.p75 !== undefined ? m.p75 : m.p75_ms);
}

export default function PerformancePage() {
  const { workspace, loadError } = useWorkspace();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [report, setReport] = useState<VitalsReport | null>(null);
  // Memoized on the filter STATE — see kpi-row.tsx: a per-render query string
  // carries the current millisecond and turns this effect into a fetch loop.
  const query = useMemo(() => filterQuery(filters), [filters]);

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    fetch(`/api/reports/vitals?${query.replace(/^&/, '')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: VitalsReport | null) => {
        if (!cancelled && data) setReport(data);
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

  const paths = report?.paths ?? [];

  return (
    <AppShell
      title="Performance"
      current="/app/perf"
      workspace={workspace}
      filters={filters}
      onFiltersChange={setFilters}
    >
      <div className="v9">
      {/* CVL-202: the first surface on the v9 framework. Structure and classes
          come from apps/web/app/v9.css — no page-local CSS, which is the point:
          if this page needed a rule of its own the framework would not
          generalise. See docs/design/V9.md. */}
      <div className="pagehead">
        <h1 className="page-title">Speed for real visitors, page by page</h1>
        <span className="fresh f-hourly">Updated hourly, from your own visitors</span>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2 className="section-title">Core Web Vitals, p75</h2>
          <span className="updated">
            p75 — what 3 of 4 visitors actually experience · all devices combined
          </span>
          <button type="button" className="info" aria-label="How this is measured">
            i
            <span className="tip">
              Source: your own visitors&apos; browsers · window: the selected range · sample: every
              page view that reported a measurement. Not a lab test.
            </span>
          </button>
        </div>
        {report === null ? (
          // LOADING IS NOT EMPTY (same rule as the board's LOADING_BODY): "no
          // speed readings yet" is a verdict on a read still in flight.
          <p className="loading">Loading…</p>
        ) : paths.length === 0 ? (
          // The empty state is a first-class screen, not a fallback: it names
          // what is missing and what will fill it (V9.md law 1).
          <div className="empty">
            <h3>No speed readings yet</h3>
            <p>
              Your pages report their own load times as real visitors open them — this fills in on
              its own, usually within a day of your first traffic.
            </p>
          </div>
        ) : (
          <div className="tablewrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Page</th>
                  <th className="num">Load (LCP)</th>
                  <th className="num">Stability (CLS)</th>
                  <th className="num">Response (INP)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {paths.map((row) => (
                  <tr key={row.path ?? 'unknown'}>
                    <td>{row.path ?? 'Unknown page'}</td>
                    <td className="num">{cell(row.lcp, seconds)}</td>
                    <td className="num">{cell(row.cls, ratio)}</td>
                    <td className="num">{cell(row.inp, millis)}</td>
                    <td>{chip(row.status)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {/* The measured fact and the limit, in the same breath (voice.md).
            "A slow page loses sales" claimed a causation nothing here holds
            evidence for — nothing on this page attributes a sale to speed. */}
        <div className="note">
          Good, needs work and poor are the published Core Web Vitals thresholds, measured on your
          own visitors&apos; devices rather than a lab. A page with fewer than{' '}
          {report?.min_sample ?? 30} readings for a measurement shows a dash and the count instead
          of a figure — a p75 over a handful reads exactly like one over thousands, and it is not
          one. We can see how slow each page is for the people who open it; we cannot see what that
          speed costs you in sales, so nothing here claims a figure for it.
        </div>
      </div>
      </div>
    </AppShell>
  );
}
