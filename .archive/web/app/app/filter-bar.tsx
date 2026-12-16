'use client';

export type RangePreset = 'all' | 'today' | '7d' | '28d' | '30d';

export interface FilterState {
  range: RangePreset;
  source: string | null;
  campaign: string | null;
}

export interface FilterValues {
  sources: Array<{ value: string; visitors: number }>;
  campaigns: Array<{ value: string; visitors: number }>;
}

const RANGES: Array<{ id: RangePreset; label: string }> = [
  { id: 'today', label: 'Today' },
  { id: '7d', label: 'Last 7 days' },
  { id: '28d', label: 'Last 28 days' },
  { id: '30d', label: 'Last 30 days' },
  { id: 'all', label: 'All time' },
];

/** The design draft's default face for every section (S4 / PRD A1). */
export const DEFAULT_RANGE: RangePreset = '28d';

export const DEFAULT_FILTERS: FilterState = { range: DEFAULT_RANGE, source: null, campaign: null };

export function rangeLabel(range: RangePreset): string {
  return RANGES.find((r) => r.id === range)?.label ?? 'All time';
}

/** Start-of-range ISO for a preset; null = all time (no from param). */
export function rangeFrom(range: RangePreset): string | null {
  const now = new Date();
  if (range === 'today') {
    now.setUTCHours(0, 0, 0, 0);
    return now.toISOString();
  }
  if (range === '7d') return new Date(now.getTime() - 7 * 86_400_000).toISOString();
  if (range === '28d') return new Date(now.getTime() - 28 * 86_400_000).toISOString();
  if (range === '30d') return new Date(now.getTime() - 30 * 86_400_000).toISOString();
  return null;
}

/** Active filters as a query-string fragment (`&from=…&source=…`). */
export function filterQuery(filters: FilterState): string {
  const params = new URLSearchParams();
  const from = rangeFrom(filters.range);
  if (from) params.set('from', from);
  if (filters.source) params.set('source', filters.source);
  if (filters.campaign) params.set('campaign', filters.campaign);
  const qs = params.toString();
  return qs ? `&${qs}` : '';
}

/**
 * The one filter control group: date presets as plain buttons, Source and
 * Campaign dropdowns fed by real values. Plain words — the person using this
 * does not know what a UTM parameter is.
 *
 * S4 (PRD A1): it now rides behind the draft's range-pill disclosure in the
 * topbar instead of sitting above the funnel, and wears the draft's classes.
 * Both controls are live on every section this slice ships — the KPI header
 * and Attribution read events_v2, which carries utm_source and utm_campaign,
 * so neither ever silently no-ops.
 */
export default function FilterBar({
  value,
  values,
  onChange,
}: {
  value: FilterState;
  values: FilterValues;
  onChange: (next: FilterState) => void;
}) {
  return (
    <div className="filters">
      {RANGES.map((r) => (
        <button
          key={r.id}
          type="button"
          className="chip-btn"
          aria-pressed={r.id === value.range}
          onClick={() => onChange({ ...value, range: r.id })}
        >
          {r.label}
        </button>
      ))}
      <select
        aria-label="Where they came from"
        value={value.source ?? ''}
        onChange={(e) => onChange({ ...value, source: e.target.value || null })}
      >
        <option value="">All sources</option>
        {values.sources.map((s) => (
          <option key={s.value} value={s.value}>
            {s.value} ({s.visitors})
          </option>
        ))}
      </select>
      <select
        aria-label="Campaign"
        value={value.campaign ?? ''}
        onChange={(e) => onChange({ ...value, campaign: e.target.value || null })}
      >
        <option value="">All campaigns</option>
        {values.campaigns.map((c) => (
          <option key={c.value} value={c.value}>
            {c.value} ({c.visitors})
          </option>
        ))}
      </select>
    </div>
  );
}
