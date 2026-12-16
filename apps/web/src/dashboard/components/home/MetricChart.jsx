import PropTypes from 'prop-types';
import { useTheme } from '@mui/material/styles';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { BarChart } from '@mui/x-charts/BarChart';
import { LineChart } from '@mui/x-charts/LineChart';
import { axisNumber, fullNumber } from '../../internals/homeFormat';
import { tickEvery } from '../../internals/homeFormat';
import { X_AXIS_HEIGHT } from '../../internals/xAxis';
import { useLiveJson } from '../../internals/useLiveJson';
import { crossesSoftwareGraphicsDay, visitRuleNote } from '../../internals/visitRuleNote';

/**
 * The one chart under Home's tiles (app audit 2026-09-30). A range of days is a
 * line, with the period before dotted under it by position; a single day is bars
 * with the day before for context. The slot of a day still counting is dashed.
 *
 * It is a <figure> whose <figcaption> names what it draws ("Visits per day"):
 * that is how tests/e2e/chart-ticks.pw.mjs names a chart, and how a screen
 * reader hears it. The x-axis row is X_AXIS_HEIGHT (internals/xAxis.js).
 */
const noun = (m, v) => (v === 1 ? m.noun[0] : m.noun[1]);

function Swatch({ dotted }) {
  return (
    <svg width="18" height="8" aria-hidden="true" style={{ flexShrink: 0 }}>
      <line
        x1="2"
        x2="16"
        y1="4"
        y2="4"
        stroke={dotted ? 'var(--template-palette-text-secondary)' : 'var(--template-palette-primary-main)'}
        strokeWidth="2"
        strokeDasharray={dotted ? '1 4' : undefined}
        strokeLinecap="round"
      />
    </svg>
  );
}

Swatch.propTypes = { dotted: PropTypes.bool };

function Chart({ model }) {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const { palette } = theme.vars || theme;
  const n = model.labels.length;
  const step = tickEvery(n, narrow);
  // Anchor the labels on the last day, so the newest date is always printed.
  const tickInterval = (_v, i) => (n - 1 - i) % step === 0;
  const height = narrow ? 200 : 260;
  // [removed when published: a note that named a real site or a private business detail]
  const yAxis = [{ width: 44, valueFormatter: (v) => axisNumber(v), tickNumber: 4, tickMinStep: 1 }];
  const fmt = (v) => (v == null ? null : `${fullNumber(v)} ${noun(model, v)}`);

  if (model.mode === 'none') {
    // A metric /summary gives no day-by-day figures for: say so, draw nothing.
    return (
      <Box component="figure" sx={{ m: 0 }}>
        <Typography component="figcaption" variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.5 }}>
          {model.caption}
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', minHeight: height / 2, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {model.empty}
        </Typography>
      </Box>
    );
  }

  let chart;
  if (model.mode === 'bars') {
    const last = n - 1;
    chart = (
      <BarChart
        height={height}
        xAxis={[{ scaleType: 'band', data: model.labels, height: X_AXIS_HEIGHT, categoryGapRatio: 0.5, tickInterval }]}
        yAxis={yAxis}
        series={[
          {
            id: 'day',
            label: model.caption,
            color: palette.primary.main,
            data: model.values,
            valueFormatter: (v, { dataIndex }) => `${fmt(v)}${model.partialLast && dataIndex === last ? ' so far' : ''}`,
          },
        ]}
        grid={{ horizontal: true }}
        margin={{ left: 0, right: 8, top: 16, bottom: 0 }}
        hideLegend
        sx={
          model.partialLast
            ? {
                // The day still counting: an outline, not a filled bar.
                '& g[data-series="day"] > rect:last-of-type': {
                  fill: 'color-mix(in srgb, var(--template-palette-primary-main) 12%, transparent)',
                  stroke: palette.primary.main,
                  strokeWidth: 1.5,
                  strokeDasharray: '4 3',
                },
              }
            : undefined
        }
      />
    );
  } else {
    // A day still counting is drawn as a dashed last segment, so its dip does
    // not read as a drop: the solid line stops a day early and a dashed `tail`
    // carries the last two points. The tail stays out of the tooltip.
    const solid = model.partialLast && n > 1 ? model.values.map((v, i) => (i === n - 1 ? null : v)) : model.values;
    const series = [
      {
        id: 'cur',
        label: model.curName,
        color: palette.primary.main,
        data: solid,
        showMark: n <= 14,
        curve: 'linear',
        valueFormatter: (v, { dataIndex }) => fmt(v ?? model.values[dataIndex]),
      },
    ];
    if (model.partialLast && n > 1) {
      series.push({
        id: 'tail',
        color: palette.primary.main,
        data: model.values.map((v, i) => (i >= n - 2 ? v : null)),
        showMark: false,
        curve: 'linear',
        valueFormatter: () => null,
      });
    }
    if (model.prevValues) {
      series.push({
        id: 'prev',
        label: model.prevName,
        color: palette.text.secondary,
        data: model.prevValues,
        showMark: false,
        curve: 'linear',
        valueFormatter: (v, { dataIndex }) => `${fmt(v)} on ${model.prevLabels[dataIndex]}`,
      });
    }
    chart = (
      <LineChart
        height={height}
        xAxis={[{ scaleType: 'point', data: model.labels, tickInterval, height: X_AXIS_HEIGHT }]}
        yAxis={yAxis}
        series={series}
        grid={{ horizontal: true }}
        // right: half the widest date label. The newest day sits on the right edge, and with 16px
        // x-charts shortened it to "Oct…" — the one date the tick anchoring above exists to print.
        margin={{ left: 0, right: 24, top: 16, bottom: 0 }}
        hideLegend
        sx={{
          // x-charts 9 marks each series' path with data-series, not a class.
          '& path[data-series="prev"]': { strokeDasharray: '1 5', strokeLinecap: 'round', strokeWidth: 2 },
          '& path[data-series="tail"]': { strokeDasharray: '4 4' },
        }}
      />
    );
  }

  return (
    <Box component="figure" sx={{ m: 0, position: 'relative' }}>
      <Typography component="figcaption" variant="caption" sx={{ display: 'block', color: 'text.secondary', mb: 0.5 }}>
        {model.caption}
      </Typography>
      <Box sx={{ position: 'relative' }}>
        {chart}
        {model.empty ? (
          <Typography
            variant="body2"
            sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'text.secondary', pointerEvents: 'none' }}
          >
            {model.empty}
          </Typography>
        ) : null}
      </Box>
      {model.mode === 'line' ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5, mt: 0.5 }}>
          <Typography variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
            <Swatch />
            {model.curName}
          </Typography>
          {model.prevValues ? (
            <Typography variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
              <Swatch dotted />
              {model.prevName}
            </Typography>
          ) : null}
        </Box>
      ) : null}
      {model.note ? (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>
          {model.note}
        </Typography>
      ) : null}
    </Box>
  );
}

Chart.propTypes = { model: PropTypes.object.isRequired };

/**
 * Home's chart, and under it CVL-523's note: why visits step down on the rule's day, on a site that had such visits,
 * when the dates cross the day. It reads here, in the chart's lazy chunk, not in MetricCard: the Dashboard chunk is
 * signed-in JS, and that budget (scripts/ci/bundle-budget.mjs) had no room for it.
 */
export default function MetricChart({ model, ws = null, from = null, to = null }) {
  const { data: rule } = useLiveJson(ws && crossesSoftwareGraphicsDay(from, to) ? `/visit-rule-note?ws=${ws}` : null);
  const ruleNote = visitRuleNote({ from, to, affected: rule?.affected });
  return (
    <>
      <Chart model={model} />
      {ruleNote ? (
        <Typography variant="caption" data-home="visit-rule-note" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>{ruleNote}</Typography>
      ) : null}
    </>
  );
}

MetricChart.propTypes = { model: PropTypes.object.isRequired, ws: PropTypes.string, from: PropTypes.string, to: PropTypes.string };
