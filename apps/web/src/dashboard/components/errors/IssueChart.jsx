import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import useMediaQuery from '@mui/material/useMediaQuery';
import { LineChart } from '@mui/x-charts/LineChart';
import { ChartsReferenceLine } from '@mui/x-charts/ChartsReferenceLine';
import { SEVERITIES } from '../../internals/severity';
import { X_AXIS_HEIGHT } from '../../internals/xAxis';
import { compactNumber } from '../../internals/liveFormat';
import {
  CHART_NONE,
  changeMarkerLabel,
  chartTitle,
  earlierFixLabel,
  fixMarkerLabel,
} from '../../internals/errorsDetailCopy';
import { chartDay, countsWindow, instantIn, pointValue } from '../../internals/errorsDetailWords';

// Events over time on one error's page (Task 19; spec §9.2): a line of the payload's daily counts over
// its own window, with the fix marker and every other change in that window (`change_markers`, 0029)
// drawn as labelled reference lines. Every line carries its words ON the chart and again in the list
// under it — a line is never told apart by its colour alone. Neither colour is a severity: a fix going
// live is not yet a win (the verdict line says whether it was), so the fix is the page's own ink and
// every other change a neutral dashed grey.

const DAY = 86_400_000;
const utcDay = (iso) => Date.parse(`${String(iso).slice(0, 10)}T00:00:00.000Z`);

/**
 * One point per day of the counts' window — the workspace's days when the payload names them (fix batch
 * m3–4, #3), drawn on a UTC axis so a calendar day stays one tick; a day with no row is a day with none.
 */
export function dailySeries(counts) {
  const from = utcDay(counts?.fromDay ?? counts?.from);
  const to = utcDay(counts?.toDay ?? counts?.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return { days: [], values: [] };
  const byDay = new Map((counts.daily ?? []).map((r) => [r.d, r.n]));
  const days = [];
  const values = [];
  for (let t = from; t <= to; t += DAY) {
    days.push(new Date(t));
    values.push(byDay.get(new Date(t).toISOString().slice(0, 10)) ?? 0);
  }
  return { days, values };
}

/**
 * The lines to draw: the fix in force first, then every other change. The issue's own marker rows (note =
 * its ref) are its fixes, merge or deploy. While one is in force it is drawn from `fixMarkedAt` and its
 * rows are not drawn again (a deploy replaces a merge). Once "came back" has spent the marker
 * (`fixMarkedAt` null), those rows are the only record of the earlier fix, so they are drawn as it.
 */
export function chartMarkers(issue, changeMarkers) {
  const out = [];
  if (issue?.fixMarkedAt) out.push({ key: 'fix', at: issue.fixMarkedAt, label: fixMarkerLabel(issue.fixMarkerSource), fix: true });
  const own = String(issue?.ref ?? '').toLowerCase();
  for (const m of changeMarkers ?? []) {
    const ours = own !== '' && String(m.note ?? '').trim().toLowerCase() === own;
    if (ours && issue?.fixMarkedAt) continue;
    out.push({ key: `m-${m.id}`, at: m.marked_at, label: ours ? earlierFixLabel(m.source) : changeMarkerLabel(m), fix: ours });
  }
  return out;
}

export default function IssueChart({ issue, counts, changeMarkers, width }) {
  const theme = useTheme();
  const ink = (theme.vars || theme).palette;
  const { days, values } = dailySeries(counts);
  const lo = days[0]?.getTime() ?? 0;
  const hi = Date.parse(counts?.to ?? '') || lo;
  const markers = chartMarkers(issue, changeMarkers).filter((m) => {
    const t = Date.parse(m.at);
    return t >= lo && t <= hi;
  });
  const fixInk = ink.text.primary;
  const changeInk = SEVERITIES.info.ink;
  // A tick a week; a tick a fortnight on a phone, so the axis stays readable at 390 (error-detail redesign).
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const ticks = days.filter((_, i) => i % (phone ? 14 : 7) === 0);

  return (
    <Box component="figure" sx={{ m: 0 }}>
      <Typography component="figcaption" variant="subtitle2">
        {chartTitle(issue?.kind)}
      </Typography>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
        {countsWindow(counts)}
      </Typography>
      {counts?.value > 0 && days.length > 0 ? (
        <LineChart
          colors={[ink.primary.main]}
          xAxis={[{
            scaleType: 'utc',
            data: days,
            min: days[0],
            max: new Date(hi),
            tickInterval: ticks,
            valueFormatter: (d) => chartDay(d),
            height: X_AXIS_HEIGHT,
          }]}
          // Compact only on the axis (5K, 10K, 15K), on an axis wide enough for them; hover says the full
          // number in en-US whatever the browser's own locale (the owner's number rule; change 9).
          yAxis={[{ width: 44, tickMinStep: 1, valueFormatter: (v) => compactNumber(v) }]}
          series={[{
            id: 'daily', data: values, showMark: false, curve: 'linear', label: chartTitle(issue?.kind),
            valueFormatter: (v) => pointValue(issue?.kind, v),
          }]}
          height={phone ? 160 : 180}
          width={width}
          margin={{ left: 0, right: 16, top: 24, bottom: 0 }}
          grid={{ horizontal: true }}
          hideLegend
        >
          {markers.map((m) => (
            <ChartsReferenceLine
              key={m.key}
              x={new Date(m.at)}
              label={m.label}
              labelAlign="start"
              lineStyle={{ stroke: m.fix ? fixInk : changeInk, strokeWidth: m.fix ? 2 : 1, strokeDasharray: m.fix ? undefined : '5 4' }}
              labelStyle={{ fill: m.fix ? fixInk : changeInk, fontSize: 11 }}
            />
          ))}
        </LineChart>
      ) : (
        <Typography variant="body2" sx={{ color: 'text.secondary', my: 2 }}>
          {CHART_NONE}
        </Typography>
      )}
      {markers.length > 0 && (
        <Stack component="ul" spacing={0.5} sx={{ p: 0, m: 0, mt: 1, listStyle: 'none' }}>
          {markers.map((m) => (
            <Stack component="li" key={m.key} data-marker={m.fix ? 'fix' : 'change'} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
              <Box
                aria-hidden="true"
                sx={{ width: 16, borderTop: m.fix ? '2px solid' : '1px dashed', borderColor: m.fix ? fixInk : changeInk, flex: 'none' }}
              />
              <Typography variant="caption" sx={{ fontWeight: m.fix ? 600 : 400 }}>
                {m.label}
              </Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>
                {instantIn(m.at, counts?.timezone)}
              </Typography>
            </Stack>
          ))}
        </Stack>
      )}
    </Box>
  );
}

IssueChart.propTypes = {
  changeMarkers: PropTypes.array,
  counts: PropTypes.object,
  issue: PropTypes.object,
  width: PropTypes.number,
};
