import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import { LineChart } from '@mui/x-charts/LineChart';
import { ChartsReferenceLine } from '@mui/x-charts/ChartsReferenceLine';
import { SEVERITIES } from '../internals/severity';

/**
 * One measure's daily reading, 40px tall, under its tile (Site health
 * redesign). The line runs across days with no reading; a lone day is a dot;
 * Google's good limit is a dashed line in neutral ink with no label (an
 * annotation does not get to carry a verdict); the prior window, in compare
 * mode, is a dotted line on the SAME scale. The scale is capped
 * (healthPage.sparkSeries) so one outlier day read off a single page load does
 * not flatten the rest; the hover still says the real value and that day's own
 * count. No axes are drawn, so there is no date label to cut.
 */
export default function HealthSpark({ series, color, label, priorLabel = null }) {
  const { values, prior, yMax, good } = series;
  const clamp = (arr) => arr.map((v) => (v == null ? null : Math.min(v, yMax)));
  const lone = values.filter((v) => v != null).length === 1;
  return (
    <Box aria-hidden="true" sx={{ mt: 'auto', pt: 1.5 }}>
      <LineChart
        height={40}
        margin={{ top: 2, right: 2, bottom: 2, left: 2 }}
        hideLegend
        // A 40px line has nothing to gain from being drawn in, and the draw
        // restarts on every resize, leaving the line blank mid-way.
        skipAnimation
        xAxis={[{
          scaleType: 'point',
          data: values.map((_, i) => i),
          position: 'none',
          valueFormatter: (i) => series.dayOf(i),
        }]}
        yAxis={[{ min: 0, max: yMax, position: 'none' }]}
        series={[
          ...(prior
            ? [{
              id: 'prior',
              data: clamp(prior),
              label: priorLabel ?? 'Before',
              // Painted by the sx rule below, through the scheme's own variable.
              color,
              connectNulls: true,
              showMark: false,
              valueFormatter: (_v, { dataIndex }) => series.priorTip(dataIndex),
            }]
            : []),
          {
            id: 'current',
            data: clamp(values),
            label,
            color,
            connectNulls: true,
            showMark: lone,
            valueFormatter: (_v, { dataIndex }) => series.tip(dataIndex),
          },
        ]}
        sx={{
          '& .MuiLineElement-series-current': { strokeWidth: 1.5 },
          '& .MuiLineElement-series-prior': { stroke: SEVERITIES.info.ink, strokeWidth: 1.5, strokeDasharray: '1 3', strokeLinecap: 'round' },
        }}
      >
        <ChartsReferenceLine y={good} lineStyle={{ stroke: SEVERITIES.info.ink, strokeDasharray: '4 3', strokeWidth: 1, opacity: 0.7 }} />
      </LineChart>
    </Box>
  );
}

HealthSpark.propTypes = {
  color: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  priorLabel: PropTypes.string,
  series: PropTypes.shape({
    dayOf: PropTypes.func.isRequired,
    good: PropTypes.number.isRequired,
    prior: PropTypes.array,
    priorTip: PropTypes.func,
    tip: PropTypes.func.isRequired,
    values: PropTypes.array.isRequired,
    yMax: PropTypes.number.isRequired,
  }).isRequired,
};
