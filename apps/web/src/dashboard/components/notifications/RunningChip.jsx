import PropTypes from 'prop-types';
import Chip from '@mui/material/Chip';

/**
 * #7 — beside a long job's button while the job runs. The promise is real: the press wrote this
 * person onto the job (apps/web/notify-requests.mjs) and the 5-minute sweep writes the bell item when
 * it ends, finished or not. Neutral, because running is neither a win nor a warning.
 */
export default function RunningChip({ sx }) {
  return <Chip size="small" variant="outlined" label="Running… we'll let you know when it's done." sx={sx} />;
}

RunningChip.propTypes = { sx: PropTypes.object };
