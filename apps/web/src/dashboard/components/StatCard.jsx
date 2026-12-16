import * as React from 'react';
import { useTheme } from '@mui/material/styles';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SparkLineChart } from '@mui/x-charts/SparkLineChart';
import { lineClasses } from '@mui/x-charts/LineChart';
import { SEVERITIES, tinted } from '../internals/severity';
import AreaGradient from '../internals/components/AreaGradient';
import { RISE_IN } from '../internals/motion';

function StatCard({ title, value, interval, trend, trendLabel, data, xLabels }) {
  const theme = useTheme();
  // No fallbacks here: labels and the chip text come from real data or don't render.
  const daysInWeek = xLabels ?? [];
  const gradientId = React.useId();

  // Voice law: red = broken only. A down-delta is a dip, not a failure —
  // the chip reads warn-amber, the sparkline falls back to the brand line.
  //
  // Palette paths, not values: with `cssVariables` on, theme.palette.mode is
  // the DEFAULT scheme at runtime rather than the live one, so a colour picked
  // in JS by branching on it is picked once and never follows the toggle —
  // internals/severity.js documents the same landmine for the chip inks. Each
  // token below already carries its own AA-tuned value in each scheme, so
  // naming the variable lets CSS resolve it per scheme and the branch goes
  // away with the bug. x-charts writes this straight onto the line's `stroke`
  // attribute; measured in Chromium, a `var()` resolves there and follows the
  // scheme selector.
  const { palette } = theme.vars || theme;
  const trendColors = {
    up: palette.success.main,
    down: palette.primary.main,
    neutral: palette.grey[400],
  };

  const labelColors = {
    up: 'success',
    neutral: 'default',
  };

  const color = labelColors[trend];
  const chartColor = trendColors[trend];

  return (
    <Card variant="outlined" sx={{ height: '100%', flexGrow: 1, ...RISE_IN }}>
      <CardContent>
        <Typography component="h2" variant="subtitle2" gutterBottom>
          {title}
        </Typography>
        <Stack
          direction="column"
          sx={{ justifyContent: 'space-between', flexGrow: '1', gap: 1 }}
        >
          <Stack sx={{ justifyContent: 'space-between' }}>
            <Stack
              direction="row"
              sx={{ justifyContent: 'space-between', alignItems: 'center' }}
            >
              <Typography variant="h4" component="p">
                {value}
              </Typography>
              {trendLabel && (
                <Chip
                  size="small"
                  label={trendLabel}
                  {...(trend === 'down' ? { sx: tinted(SEVERITIES.warn.color) } : { color })}
                />
              )}
            </Stack>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              {interval}
            </Typography>
          </Stack>
          <Box sx={{ width: '100%', height: 50 }}>
            <SparkLineChart
              color={chartColor}
              data={data}
              area
              showHighlight
              showTooltip
              xAxis={{
                scaleType: 'band',
                data: daysInWeek, // Use the correct property 'data' for xAxis
              }}
              sx={{
                [`& .${lineClasses.area}`]: {
                  fill: `url(#${gradientId})`,
                },
              }}
            >
              <AreaGradient color={chartColor} id={gradientId} />
            </SparkLineChart>
          </Box>
        </Stack>
      </CardContent>
    </Card>
  );
}

StatCard.propTypes = {
  data: PropTypes.arrayOf(PropTypes.number).isRequired,
  interval: PropTypes.string.isRequired,
  title: PropTypes.string.isRequired,
  trend: PropTypes.oneOf(['down', 'neutral', 'up']).isRequired,
  trendLabel: PropTypes.string,
  value: PropTypes.string.isRequired,
  xLabels: PropTypes.arrayOf(PropTypes.string),
};

export default StatCard;
