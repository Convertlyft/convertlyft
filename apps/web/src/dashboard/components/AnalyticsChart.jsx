import PropTypes from 'prop-types';
import { useTheme } from '@mui/material/styles';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { LineChart } from '@mui/x-charts/LineChart';
import { axisNumber, fullNumber } from '../internals/homeFormat';
import { tickEvery } from '../internals/homeFormat';
import { X_AXIS_HEIGHT } from '../internals/xAxis';

/**
 * The day-by-day line in an open "What people did" row (Analytics, redesigned).
 * Neutral ink, never green: nothing here is a judged win. A day still counting
 * is a dashed last segment, so its dip does not read as a drop; with compare on,
 * the window before is dotted under it, lined up by position (Home's chart does
 * [removed when published: a note that named a real site or a private business detail]
 * The chart is named by its card's h2 ("What people did") for
 * tests/e2e/chart-ticks.pw.mjs, which reads its x-axis labels.
 */

function Swatch({ kind }) {
  const dash = { prev: '1 4', tail: '3 3' }[kind];
  return (
    <svg width="18" height="8" aria-hidden="true" style={{ flexShrink: 0 }}>
      <line
        x1="2"
        x2="16"
        y1="4"
        y2="4"
        stroke={kind === 'prev' ? 'var(--template-palette-text-secondary)' : 'var(--template-palette-primary-main)'}
        strokeWidth="2"
        strokeDasharray={dash}
        strokeLinecap="round"
      />
    </svg>
  );
}

Swatch.propTypes = { kind: PropTypes.oneOf(['cur', 'prev', 'tail']) };

export function EventChart({ series, noun, partial, curName, prevName, lastLabel }) {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const { palette } = theme.vars || theme;
  const { labels, values, prev, prevLabels } = series;
  const n = labels.length;
  if (n <= 1) {
    return <Typography variant="body2" sx={{ color: 'text.secondary' }}>One day, so there’s no line to draw.</Typography>;
  }
  const step = tickEvery(n, narrow);
  const tickInterval = (_v, i) => (n - 1 - i) % step === 0;
  const tail = partial && n > 1;
  const fmt = (v) => (v == null ? null : `${fullNumber(v)} ${noun}`);
  const out = [
    {
      id: 'cur',
      label: curName,
      color: palette.primary.main,
      data: tail ? values.map((v, i) => (i === n - 1 ? null : v)) : values,
      showMark: n <= 14,
      curve: 'linear',
      valueFormatter: (v, { dataIndex }) => `${fmt(v ?? values[dataIndex])}${tail && dataIndex === n - 1 ? ' so far' : ''}`,
    },
  ];
  if (tail) {
    out.push({ id: 'tail', color: palette.primary.main, data: values.map((v, i) => (i >= n - 2 ? v : null)), showMark: false, curve: 'linear', valueFormatter: () => null });
  }
  if (prev) {
    out.push({ id: 'prev', label: prevName, color: palette.text.secondary, data: prev, showMark: false, curve: 'linear', valueFormatter: (v, { dataIndex }) => `${fmt(v)} on ${prevLabels[dataIndex]}` });
  }
  return (
    <Box>
      <LineChart
        height={narrow ? 160 : 180}
        xAxis={[{ scaleType: 'point', data: labels, tickInterval, height: X_AXIS_HEIGHT }]}
        yAxis={[{ width: 40, valueFormatter: (v) => axisNumber(v), tickNumber: 3, tickMinStep: 1 }]}
        series={out}
        grid={{ horizontal: true }}
        // Room on the right for half of the last date ("Oct 5"), which 12 cut to "O…".
        margin={{ left: 0, right: 24, top: 12, bottom: 0 }}
        hideLegend
        sx={{
          '& path[data-series="prev"]': { strokeDasharray: '1 5', strokeLinecap: 'round', strokeWidth: 2 },
          '& path[data-series="tail"]': { strokeDasharray: '4 4' },
        }}
      />
      {prev || tail ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5, mt: 0.25 }}>
          {prev ? (
            <>
              <Typography variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
                <Swatch kind="cur" />
                {curName}
              </Typography>
              <Typography variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
                <Swatch kind="prev" />
                {prevName}
              </Typography>
            </>
          ) : null}
          {tail ? (
            <Typography variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
              <Swatch kind="tail" />
              {lastLabel} so far
            </Typography>
          ) : null}
        </Box>
      ) : null}
    </Box>
  );
}

EventChart.propTypes = {
  curName: PropTypes.string,
  lastLabel: PropTypes.string,
  noun: PropTypes.string.isRequired,
  partial: PropTypes.bool,
  prevName: PropTypes.string,
  series: PropTypes.object.isRequired,
};

/** A row's 120 × 24 sparkline (from sm up). Its own scale; it shows shape, not size. */
export function Spark({ values }) {
  const n = values.length;
  if (n < 2) return <Box component="span" aria-hidden sx={{ display: { xs: 'none', sm: 'block' }, width: 120 }} />;
  const max = Math.max(1, ...values);
  const x = (i) => ((i / (n - 1)) * 118 + 1).toFixed(1);
  const y = (v) => (22 - (v / max) * 20).toFixed(1);
  return (
    <Box component="span" aria-hidden sx={{ display: { xs: 'none', sm: 'block' }, width: 120, height: 24 }}>
      <svg width="120" height="24" viewBox="0 0 120 24" style={{ display: 'block', overflow: 'visible' }}>
        <path
          d={values.map((v, i) => `${i ? 'L' : 'M'}${x(i)},${y(v)}`).join('')}
          fill="none"
          stroke="var(--template-palette-primary-main)"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>
    </Box>
  );
}

Spark.propTypes = { values: PropTypes.arrayOf(PropTypes.number).isRequired };
