import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonGroup from '@mui/material/ButtonGroup';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import ArrowDropDownRoundedIcon from '@mui/icons-material/ArrowDropDownRounded';
import { COPY_CHEVRON, COPY_CHEVRON_LABEL, RENDERING_LABEL } from '../../internals/errorsDetailCopy';
import { mainActionOf } from '../../internals/errorsDetailWords';
import { BringBack } from './SetAsidePile';

// One error's main action (error-detail redesign, brief.json changes 1 and 5; spec §10, §11): one press,
// on the first screen. The owner's own code: "Copy the write-up", the short write-up for an AI, with
// Claude's "Copy ▾" beside it for the other renderings. Where only a message can help, the label names
// who it is for and the button copies the message written for them; a 5xx's door holds one rendering, so
// its button has no chevron. A set-aside error's action is bringing it back (the pile's own control).
// It sits at the top right at desktop width and straight under "Whose code" on a phone; `doorAttrs` marks
// the one instance that names the copy door, so the page lists each door once.

export default function MainAction({ detail, mayAct, busy = false, onCopy, onBringBack, fullWidth = false, doorAttrs = false }) {
  const [anchor, setAnchor] = React.useState(null);
  const menuId = React.useId();
  const action = mainActionOf(detail);
  if (!action) return null;
  if (action.kind === 'bring_back') {
    return mayAct ? (
      <BringBack
        issue={detail.issue}
        variant="contained"
        disabled={busy}
        onBringBack={(_it, owner) => onBringBack(owner)}
        sx={fullWidth ? { width: '100%', minHeight: 44 } : undefined}
      />
    ) : null;
  }
  const copy = detail.doors.find((d) => d.door === 'copy');
  const attrs = doorAttrs ? { 'data-door': 'copy', 'data-choices': copy.renderings.join(' ') } : {};
  const main = (
    <Button variant="contained" onClick={() => onCopy(action.rendering)} sx={{ flex: '1 1 auto', whiteSpace: 'nowrap', minHeight: fullWidth ? 44 : undefined }}>
      {action.label}
    </Button>
  );
  if (!action.chevron) {
    return <Box {...attrs} data-main-action sx={{ display: 'flex', width: fullWidth ? '100%' : 'auto' }}>{main}</Box>;
  }
  return (
    <Box {...attrs} data-main-action sx={{ display: 'flex', width: fullWidth ? '100%' : 'auto' }}>
      <ButtonGroup variant="contained" sx={{ width: fullWidth ? '100%' : 'auto' }}>
        {main}
        <Button
          aria-label={COPY_CHEVRON_LABEL}
          aria-haspopup="menu"
          aria-expanded={Boolean(anchor)}
          aria-controls={menuId}
          onClick={(e) => setAnchor(e.currentTarget)}
          endIcon={<ArrowDropDownRoundedIcon />}
          sx={{ flex: 'none', width: fullWidth ? 96 : 'auto' }}
        >
          {COPY_CHEVRON}
        </Button>
      </ButtonGroup>
      <Menu id={menuId} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {copy.renderings.map((r) => (
          <MenuItem key={r} onClick={() => { setAnchor(null); onCopy(r); }}>
            {RENDERING_LABEL[r] ?? r}
          </MenuItem>
        ))}
      </Menu>
    </Box>
  );
}

MainAction.propTypes = {
  busy: PropTypes.bool,
  detail: PropTypes.object.isRequired,
  doorAttrs: PropTypes.bool,
  fullWidth: PropTypes.bool,
  mayAct: PropTypes.bool,
  onBringBack: PropTypes.func.isRequired,
  onCopy: PropTypes.func.isRequired,
};
