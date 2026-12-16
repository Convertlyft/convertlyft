import { count, percent, type KpiReport } from '../composers/kpi';

/**
 * What a KPI receipt stores as its figures (CVL-596), for cvl_kpi and GET /api/reports/kpi alike: the figures, and
 * Home's tiles that say something the figures do not, in the owner's words — the result ("Sign-ups"), its rate and
 * From Google — so a sentence in the words cvl_kpi tells agents to use can be certified (check-claim.ts
 * `tileVerdict`). Each carries its state (the figure the API publishes for it), its display and, for the rate, the
 * visits it is out of. Not the Visits tile: it is `sessions`, already here.
 */
export function kpiReceiptFigures(report: Pick<KpiReport, 'kpis' | 'home'>): Record<string, unknown> {
  if (!report.home) return report.kpis;
  const visits = report.home.slots.find((s) => s.key === 'visits');
  const stateOf = (key: string, value: number | null) => {
    if (value === null) return 'absent';
    // The tile is published exactly when the figure it repeats is (a rate below the sample is not, CVL-184).
    if (key === 'result') return report.kpis.converted_sessions.state;
    if (key === 'result_rate') return report.kpis.conversion.state;
    return 'ok';
  };
  const shown = (key: string, n: number | null) => (n === null ? null : key === 'result_rate' ? percent(n) : count(n));
  const home_tiles = report.home.slots.filter((s) => s.key !== 'visits').map((s) => ({
    key: s.key,
    label: s.label,
    state: stateOf(s.key, s.value),
    value: s.value,
    previous: s.previous,
    display: shown(s.key, s.value),
    previous_display: shown(s.key, s.previous),
    ...(s.key === 'result_rate' ? { of_visits: visits?.value ?? null, of_visits_previous: visits?.previous ?? null } : {}),
  }));
  return { ...report.kpis, home_tiles };
}
