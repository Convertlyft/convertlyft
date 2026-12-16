import PropTypes from 'prop-types';
import { useTheme } from '@mui/material/styles';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { BarChart } from '@mui/x-charts/BarChart';
import { axisNumber, fullNumber } from '../../internals/homeFormat';
import { tickEvery } from '../../internals/homeFormat';
import { trendModel } from '../../internals/frictionPage';
import { X_AXIS_HEIGHT } from '../../internals/xAxis';

/**
 * THE PER-DAY SERIES, KEPT (PR #358, frictionDaily): clicks that did nothing and
 * bursts of repeated clicks each day, cut from the same clicks as the tiles and
 * the list. The mockup dropped the old sparkline because it had no label, no
 * axis and read a different population; the population was fixed in #358, and
 * this one says what it draws and dates its axis. A <figure> whose <figcaption>
 * names it: that is how tests/e2e/chart-ticks.pw.mjs finds it. Neutral colours:
 * a count of clicks is not good or bad by itself.
 */

function Swatch({ color }) {
  return <Box component="span" aria-hidden="true" sx={{ width: 10, height: 10, borderRadius: '2px', bgcolor: color, flexShrink: 0 }} />;
}

Swatch.propTypes = { color: PropTypes.string.isRequired };

export default function FrictionTrend({ daily, from, to }) {
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const model = trendModel(daily, from, to);
  if (!model) return null;
  const { palette } = theme.vars || theme;
  const n = model.labels.length;
  const step = tickEvery(n, narrow);
  // Anchor the labels on the last day, so the newest date is always printed.
  const tickInterval = (_v, i) => (n - 1 - i) % step === 0;
  const unit = (v, one, many) => `${fullNumber(v)} ${v === 1 ? one : many}`;
  const series = [
    { id: 'dead', label: 'Clicks that did nothing', color: palette.primary.main, data: model.dead, stack: 'day', valueFormatter: (v) => unit(v ?? 0, 'click', 'clicks') },
  ];
  if (model.hasRage) {
    series.push({ id: 'rage', label: 'Bursts of repeated clicks', color: palette.text.secondary, data: model.rage, stack: 'day', valueFormatter: (v) => unit(v ?? 0, 'burst', 'bursts') });
  }
  return (
    <Card variant="outlined" sx={{ mt: 2, p: { xs: 2, md: 2.5 } }}>
      <Box component="figure" sx={{ m: 0 }}>
        <Typography component="figcaption" variant="subtitle2">
          Each day in this period
        </Typography>
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
          Counted the same way as the list above.
        </Typography>
        <BarChart
          height={narrow ? 160 : 200}
          xAxis={[{ scaleType: 'band', data: model.labels, height: X_AXIS_HEIGHT, categoryGapRatio: 0.35, tickInterval }]}
          yAxis={[{ width: 36, valueFormatter: (v) => axisNumber(v), tickNumber: 3, tickMinStep: 1 }]}
          series={series}
          grid={{ horizontal: true }}
          // Room for the newest date, centred on the last bar at the right edge.
          margin={{ left: 0, right: 20, top: 12, bottom: 0 }}
          hideLegend
        />
        <Box sx={{ display: 'flex', flexWrap: 'wrap', columnGap: 2.5, rowGap: 0.5 }}>
          {series.map((s) => (
            <Typography key={s.id} variant="caption" sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75, color: 'text.secondary' }}>
              <Swatch color={s.color} />
              {s.label}
            </Typography>
          ))}
        </Box>
      </Box>
    </Card>
  );
}

FrictionTrend.propTypes = {
  daily: PropTypes.arrayOf(PropTypes.shape({ key: PropTypes.string, daily: PropTypes.arrayOf(PropTypes.number) })),
  from: PropTypes.string,
  to: PropTypes.string,
};
