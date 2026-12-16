import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { FUNNEL_DEVICES } from '../internals/funnelReads';
import { DEVICE_STEP1_NOTE } from '../internals/funnelPage';

// The device buttons beside a counted funnel (All · Phones · Computers, CVL-388 S16), and whose device
// a person is counted under once one is pressed. Moved out of FunnelsGrid to keep it under 500 lines.
export default function FunnelDevices({ device, onPick }) {
  return (
    <Box sx={{ flexShrink: 0, maxWidth: { md: 380 } }}>
      <ToggleButtonGroup
        exclusive
        size="small"
        value={device}
        onChange={(_, v) => v && onPick(v)}
        aria-label="Device of the first step"
        sx={(t) => ({
          width: { xs: '100%', md: 'auto' },
          // On a phone the theme's 18px side padding made the four buttons wider than a 320 px card; Desktop was cut off.
          '& .MuiToggleButton-root': { flex: { xs: 1, md: 'none' }, minWidth: 0, [t.breakpoints.down('sm')]: { px: 1 } },
        })}
      >
        {FUNNEL_DEVICES.map((d) => (
          <ToggleButton key={d.value} value={d.value}>
            {d.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {device !== 'all' && (
        <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.75 }}>
          {DEVICE_STEP1_NOTE}
        </Typography>
      )}
    </Box>
  );
}

FunnelDevices.propTypes = {
  device: PropTypes.string.isRequired,
  onPick: PropTypes.func.isRequired,
};
