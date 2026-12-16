'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import AppShell from '../components/app-shell';
import { DEFAULT_FILTERS, filterQuery, type FilterState } from '../filter-bar';
import { money } from '../kpi-row';
import { useWorkspace } from '../use-workspace';

/**
 * Paid media (CVL-67 / S4) — the design draft's tpl-paid, built on real data:
 * where sessions and sales come from, then the top campaigns and countries.
 *
 * Revenue is per currency and never summed (PRD "Revenue"). Sessions whose
 * channel, campaign or country was never captured keep their place in an
 * "Unknown" row rather than quietly vanishing from the totals.
 *
 * Declared deviations from the draft's tpl-paid:
 *  - ADDED to the drawn note (CVL-81 / T6, CVL-83 / T8): two pointers. The
 *    first/last-touch control belongs to /api/funnel-report and is drawn on
 *    the Overview funnel — this section's own API accepts no attribution
 *    param, so a toggle here would change nothing (the silent no-op PRD A1 /
 *    panel-v2 H4 forbid) and making it work would be the new server logic T6
 *    rules out. The second points at the landing's reconciliation answer,
 *    because "these don't match GA4" is asked in front of THIS table.
 */

/** "Top" tables show the busiest few; the channel table always shows them all. */
const TOP_N = 5;

interface Row {
  key: string | null;
  label: string;
  sessions: number;
  conversions: number;
  conversion_rate: number | null;
  revenue: Array<{ currency: string; amount: number }>;
  /** Of `sessions`, how many arrived with no UTM tag and no referrer and were
   *  credited to the visitor's last known non-direct channel (CVL-205). These
   *  are ESTIMATED, not measured, and the table has to say so. */
  inherited_sessions: number;
  signal?: 'best' | 'steady' | 'below' | 'untagged' | null;
}

interface AttributionReport {
  channels: Row[];
  campaigns: Row[];
  countries: Row[];
}

/** "Steady" states no win — green marks lift only (BRAND.md §Color), so a
 *  channel holding its own is quiet metadata, like "Before tagging". */
const SIGNALS: Record<string, { tone: string; label: string }> = {
  best: { tone: 'ok', label: 'Best conv. rate' },
  steady: { tone: 'mut', label: 'Steady' },
  below: { tone: 'warn', label: 'Below site average' },
  untagged: { tone: 'mut', label: 'Before tagging' },
};

function num(value: number): string {
  return value.toLocaleString('en-US');
}

/** No conversions means no rate to report — an honest dash, never 0.00%. */
function rate(row: Row): string {
  return row.conversion_rate === null ? '—' : `${(row.conversion_rate * 100).toFixed(2)}%`;
}

function revenueCell(row: Row): ReactNode {
  if (row.revenue.length === 0) return '—';
  return row.revenue.map((r) => (
    <span className="money" key={r.currency}>
      {money(r.amount, r.currency, row.revenue.length > 1)}
    </span>
  ));
}

function Empty({ children }: { children: ReactNode }) {
  return (
    <div className="locked">
      <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="1" />
      </svg>
      <h3>Nothing to attribute yet</h3>
      <p>{children}</p>
    </div>
  );
}

/**
 * The estimated share of a row's sessions, or nothing when the row is entirely
 * observed. One component so the channel table and the campaigns table cannot
 * disclose differently — the whole defect this fixes was one surface knowing
 * something the reader was not told.
 */
function EstimatedShare({ row }: { row: Row }) {
  if (row.inherited_sessions <= 0) return null;
  return (
    <span
      className="muted"
      style={{ display: 'block', fontSize: '0.85em' }}
      title="Return visits that arrived with no UTM tag and no referrer. They are credited to the visitor's last known non-direct channel and campaign within 90 days, so this part of the number is estimated, not measured."
    >
      {num(row.inherited_sessions)} estimated
    </span>
  );
}

/** The small "Top …" panels: same three numbers, busiest first.
 *
 *  `disclose` is on for campaigns and OFF for countries, on purpose. Inheritance
 *  copies the entry UTMs, not only the channel (ingest walks SESSION_UTM_KEYS,
 *  which includes utm_campaign), so a campaign row really does contain sessions
 *  that never sent that tag. A country does not come from a tag at all — it is
 *  IP enrichment at ingest, which ITP does not strip — so there is nothing
 *  inferred there to disclose. */
function TopPanel({ title, sub, head, rows, read, disclose = false }: { title: string; sub?: string; head: string; rows: Row[]; read: boolean; disclose?: boolean }) {
  return (
    <div className="panel">
      <div className="panel-h">
        <h2>{title}</h2>
        {sub ? <span className="sub">{sub}</span> : null}
      </div>
      {!read ? (
        <div className="panel-b">
          <p className="muted" style={{ margin: 0 }}>
            Loading…
          </p>
        </div>
      ) : rows.length === 0 ? (
        <Empty>Nothing arrived in this range — try a wider date range.</Empty>
      ) : (
        <div className="tscroll">
          <table className="t">
            <thead>
              <tr>
                <th>{head}</th>
                <th className="r">Sessions</th>
                <th className="r">Conv.</th>
                <th className="r">Revenue</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.key ?? 'unknown'}>
                  <td>{row.label}</td>
                  <td className="r">
                    {num(row.sessions)}
                    {disclose ? <EstimatedShare row={row} /> : null}
                  </td>
                  <td className="r">{row.conversions > 0 ? num(row.conversions) : '—'}</td>
                  <td className="r">{revenueCell(row)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function PaidMediaPage() {
  const { workspace, loadError } = useWorkspace();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [report, setReport] = useState<AttributionReport | null>(null);
  // Memoized on the filter STATE — see kpi-row.tsx: a per-render query string
  // carries the current millisecond and turns this effect into a fetch loop.
  const query = useMemo(() => filterQuery(filters), [filters]);

  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    fetch(`/api/reports/attribution?${query.replace(/^&/, '')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AttributionReport | null) => {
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

  const channels = report?.channels ?? [];
  const campaigns = [...(report?.campaigns ?? [])]
    .sort((a, b) => b.conversions - a.conversions || b.sessions - a.sessions)
    .slice(0, TOP_N);
  const countries = (report?.countries ?? []).slice(0, TOP_N);

  return (
    <AppShell
      title="Paid media"
      current="/app/paid"
      workspace={workspace}
      filters={filters}
      onFiltersChange={setFilters}
    >
      <div className="panel">
        <div className="panel-h">
          <h2>Where sessions and sales come from</h2>
          <span className="sub">channel → sessions → conversions → revenue</span>
        </div>
        {report === null ? (
          // LOADING IS NOT EMPTY (same rule as the board's LOADING_BODY):
          // "nothing to attribute yet" is a verdict on a read still in flight.
          <div className="panel-b">
            <p className="muted" style={{ margin: 0 }}>
              Loading…
            </p>
          </div>
        ) : channels.length === 0 ? (
          <Empty>
            Attribution is built from your UTM tags and referrers, plus an estimate for return
            visits that arrive carrying neither. It fills in as visitors arrive.
          </Empty>
        ) : (
          <div className="tscroll">
            <table className="t">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th className="r">Sessions</th>
                  <th className="r">Conversions</th>
                  <th className="r">Revenue</th>
                  <th className="r">Conv. rate</th>
                  <th>Signal</th>
                </tr>
              </thead>
              <tbody>
                {channels.map((row) => {
                  const signal = row.signal ? SIGNALS[row.signal] : undefined;
                  return (
                    <tr key={row.key ?? 'unknown'}>
                      <td>{row.label}</td>
                      <td className="r">
                        {num(row.sessions)}
                        <EstimatedShare row={row} />
                      </td>
                      <td className="r">{row.conversions > 0 ? num(row.conversions) : '—'}</td>
                      <td className="r">{revenueCell(row)}</td>
                      <td className="r">{rate(row)}</td>
                      <td>{signal ? <span className={`chip ${signal.tone}`}>{signal.label}</span> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="note">
          Built from your UTM tags and referrers, which are accurate the moment the tag is
          installed. Some return visits arrive carrying neither — Safari and in-app browsers strip
          both on a repeat visit — and those are credited to the same visitor&apos;s last known
          non-direct channel from the previous 90 days. That part is <strong>estimated</strong>, not
          measured, and each row says how many of its sessions it covers. Each session is credited
          to the first channel it reported; to compare that with the campaign that first brought
          someone here, use the attribution control on the{' '}
          <a href="/app">Overview funnel</a>. These totals won&apos;t line up exactly with Google
          Analytics — <a href="/#ga4">here is why</a>. Connecting ad accounts for spend &amp; ROAS
          is on the runway; the ads copilot arrives with the agent roster.
        </div>
      </div>
      <div className="grid2">
        <TopPanel title="Top campaigns" sub="by conversions" head="Campaign" rows={campaigns} read={report !== null} disclose />
        <TopPanel title="Top countries" head="Country" rows={countries} read={report !== null} />
      </div>
    </AppShell>
  );
}
