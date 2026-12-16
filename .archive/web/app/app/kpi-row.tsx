'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { filterQuery, type FilterState } from './filter-bar';

/**
 * The adaptive KPI header drawn in the design draft (tpl-overview, `.kpis`):
 * Visitors · Sessions · Conversion · Revenue-when-present · Engaged time ·
 * Crash-free% / Slowest page loads.
 *
 * Every number comes from /api/reports/kpi, which computes the PRD's pinned
 * formulas. Nothing here invents a figure: a tile with no data renders the
 * action that unlocks it, the Revenue tile disappears entirely when the
 * workspace has never sent a purchase, and "vs prior" is omitted rather than
 * shown as 0% when there is no comparable prior range.
 *
 * CVL-184 — AND NOTHING HERE COMPUTES ONE EITHER. This file used to hold three
 * delta implementations (`countDelta`, `pointDelta`, `durationDelta`) and four
 * formatters, and the MCP door had none of them — so a model asking the same
 * question got raw numbers and did the division itself. Both now arrive
 * rendered: each figure ships `state`, a `display` string and, when there is a
 * comparable prior window, a `delta` with its own direction and sentence. The
 * tiles below choose layout and tone. They no longer choose a number, and the
 * empty-state copy they used to hold is now the server's `reason`, so the
 * dashboard and an agent are told the same thing in the same words.
 */

interface CurrencyAmount {
  currency: string;
  amount: number;
}

/** Mirrors `lib/composers/honesty.ts`. A client bundle may not import from the
 *  server composer — that drags `pg` into the browser — so the shape is
 *  restated, and `361-composer-parity` is what keeps the two honest. */
type Figure<T> =
  | {
      state: 'ok';
      value: T;
      display: string;
      previous?: T;
      delta?: { direction: 'up' | 'down' | 'flat'; display: string };
      comparison_reason?: string;
    }
  | { state: 'unmapped' | 'absent' | 'no_amount' | 'sub_threshold' | 'partial_before_epoch' | 'never_stamped'; reason: string; display: string };

export interface KpiReport {
  kpis: {
    visitors: Figure<number>;
    sessions: Figure<number>;
    converted_sessions: Figure<number>;
    conversion: Figure<number>;
    revenue: Figure<CurrencyAmount[]>;
    engaged_time: Figure<number>;
    health: { tile: 'crash_free' | 'lcp' | 'none'; crash_free_rate: Figure<number>; lcp_p75_ms: Figure<number> };
  };
}

const UP = 'M6 15l6-6 6 6';
const DOWN = 'M6 9l6 6 6-6';

function arrow(path: string): ReactNode {
  return (
    <svg viewBox="0 0 24 24" fill="none" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
}

/** "9% vs prior", drawn from the server's own delta — omitted when there is none. */
function Delta({ figure }: { figure: Figure<unknown> }): ReactNode {
  if (figure.state !== 'ok' || !figure.delta) return null;
  // A flat change has no arrow (backlog 45): "level with prior" is the sentence.
  if (figure.delta.direction === 'flat') return <div className="d">{figure.delta.display}</div>;
  const up = figure.delta.direction === 'up';
  return (
    <div className={up ? 'd up' : 'd down'}>
      {arrow(up ? UP : DOWN)}
      {figure.delta.display}
    </div>
  );
}

export function money(amount: number, currency: string, withCode = false): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      currencyDisplay: withCode ? 'code' : 'symbol',
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${Math.round(amount).toLocaleString('en-US')}`;
  }
}

/** Core Web Vitals p75 thresholds — the standard, not a house opinion. A tone,
 *  not a figure, which is why it is still decided here. */
function lcpStatus(ms: number): { tone: 'up' | 'down'; label: string } {
  if (ms <= 2500) return { tone: 'up', label: 'good' };
  if (ms <= 4000) return { tone: 'down', label: 'needs work' };
  return { tone: 'down', label: 'poor' };
}

function Tile({ label, value, children }: { label: string; value: ReactNode; children?: ReactNode }) {
  return (
    <div className="kpi">
      <div className="l">{label}</div>
      <div className="v">{value}</div>
      {children}
    </div>
  );
}

/** The tile every absent figure gets: an em dash and the server's own sentence. */
function AbsentTile({ label, figure }: { label: string; figure: Figure<unknown> }): ReactNode {
  return (
    <Tile label={label} value="—">
      <div className="z">{figure.state === 'ok' ? null : figure.reason}</div>
    </Tile>
  );
}

export default function KpiRow({ filters }: { filters: FilterState }) {
  const [report, setReport] = useState<KpiReport | null>(null);
  // Memoized on the filter STATE, never recomputed per render: `rangeFrom`
  // stamps the current millisecond, so an unmemoized query string is a new
  // effect dependency on every render and the fetch below would re-fire
  // forever off its own setState.
  const query = useMemo(() => filterQuery(filters), [filters]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/reports/kpi?${query.replace(/^&/, '')}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: KpiReport | null) => {
        if (!cancelled && data) setReport(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [query]);

  if (!report) return null;
  const { kpis } = report;
  const revenue = kpis.revenue;
  const health = kpis.health.tile === 'crash_free' ? kpis.health.crash_free_rate : kpis.health.lcp_p75_ms;

  return (
    <div className="kpis">
      {kpis.visitors.state === 'ok' ? (
        <Tile label="Visitors" value={kpis.visitors.display}>
          <Delta figure={kpis.visitors} />
        </Tile>
      ) : (
        <AbsentTile label="Visitors" figure={kpis.visitors} />
      )}

      {kpis.sessions.state === 'ok' ? (
        <Tile label="Sessions" value={kpis.sessions.display}>
          <Delta figure={kpis.sessions} />
        </Tile>
      ) : (
        <AbsentTile label="Sessions" figure={kpis.sessions} />
      )}

      {kpis.conversion.state === 'ok' ? (
        <Tile label="Conversion" value={kpis.conversion.display}>
          <Delta figure={kpis.conversion} />
        </Tile>
      ) : (
        <AbsentTile label="Conversion" figure={kpis.conversion} />
      )}

      {/* Absent means absent: no purchases at all -> no tile, never a $0. Every
          other non-ok revenue state has a sentence worth showing. */}
      {revenue.state === 'absent' ? null : revenue.state !== 'ok' ? (
        <AbsentTile label="Revenue" figure={revenue} />
      ) : revenue.value.length === 1 ? (
        <Tile
          label={`Revenue (${revenue.value[0]!.currency})`}
          value={money(revenue.value[0]!.amount, revenue.value[0]!.currency)}
        >
          <Delta figure={revenue} />
        </Tile>
      ) : (
        // Currencies are never summed — one figure each, stacked in one tile.
        <Tile
          label="Revenue"
          value={
            <span className="stack">
              {revenue.value.map((r) => (
                <span className="money" key={r.currency}>
                  {money(r.amount, r.currency, true)}
                </span>
              ))}
            </span>
          }
        />
      )}

      {kpis.engaged_time.state === 'ok' ? (
        <Tile label="Engaged time" value={kpis.engaged_time.display}>
          <Delta figure={kpis.engaged_time} />
        </Tile>
      ) : (
        <AbsentTile label="Engaged time" figure={kpis.engaged_time} />
      )}

      {/* The tile is a SELECTOR over two figures the server always publishes;
          it picks which one this range can honestly show. */}
      {health.state !== 'ok' ? (
        <AbsentTile label="Site health" figure={health} />
      ) : kpis.health.tile === 'crash_free' ? (
        <Tile label="Crash-free sessions" value={health.display}>
          <Delta figure={health} />
        </Tile>
      ) : (
        <Tile label="Slowest page loads" value={health.display}>
          <div className={`d ${lcpStatus(health.value).tone}`}>{lcpStatus(health.value).label}</div>
        </Tile>
      )}
    </div>
  );
}
