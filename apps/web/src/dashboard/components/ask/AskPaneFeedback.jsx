import * as React from 'react';
import PropTypes from 'prop-types';
import IconButton from '@mui/material/IconButton';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import ThumbUpOutlinedIcon from '@mui/icons-material/ThumbUpOutlined';
import ThumbDownOutlinedIcon from '@mui/icons-material/ThumbDownOutlined';
import { WORK } from '../../../../../../packages/db/src/owner-words';
import { LOOK_C } from '../../../shared-theme/lookC';
import { pressFeedback } from '../../internals/askShare';

// CVL-664 follow-up (staging read, 8 Nov): Helpful / Not helpful under the pane's finished answer, where Ask works in
// production. The full view's words (WORK) and its one press procedure (pressFeedback): shown at once, a repeat or a
// press while one is in flight ignored, a refused press put back. AskPaneBody shows it under a done answer only.
export default function AskPaneFeedback({ ws, turnId, initial = null }) {
  const [shown, setShown] = React.useState(initial);
  React.useEffect(() => { setShown(initial); }, [turnId, initial]);
  const pending = React.useRef(new Set());
  const press = (value) => { void pressFeedback({ ws, turnId, value, before: shown, pending: pending.current, apply: setShown }); };
  const button = (value, label, Icon) => (
    <Tooltip title={label}>
      <IconButton
        aria-label={label}
        aria-pressed={shown === value}
        onClick={() => press(value)}
        sx={{ width: LOOK_C.tap, height: LOOK_C.tap, color: shown === value ? 'primary.main' : 'text.secondary' }}
      >
        <Icon sx={{ fontSize: 18 }} />
      </IconButton>
    </Tooltip>
  );
  return (
    <Stack direction="row" data-ask-feedback="" sx={{ ml: -1.25 }}>
      {button(1, WORK.helpful, ThumbUpOutlinedIcon)}
      {button(-1, WORK.notHelpful, ThumbDownOutlinedIcon)}
    </Stack>
  );
}

AskPaneFeedback.propTypes = {
  ws: PropTypes.string.isRequired,
  turnId: PropTypes.string.isRequired,
  initial: PropTypes.oneOf([1, -1, null]),
};
