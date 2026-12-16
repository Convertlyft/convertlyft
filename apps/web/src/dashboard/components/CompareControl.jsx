import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded';

/**
 * What Home's numbers are compared to, said as dates ("compared to Sep 21–27")
 * rather than the old mono "vs prior" chip (app audit 2026-09-30). One control
 * turns the pills and the dotted line on and off together. On Today it is off
 * and says why: a day that is not over cannot be compared fairly.
 *
 * Home only: the other date-scoped rooms keep the "vs prior" chip, because their
 * compare windows are their own.
 */
function CompareControl({ labels, compare, onCompareChange, short = false }) {
  const [anchor, setAnchor] = React.useState(null);
  const text = !compare ? 'No comparison' : short ? labels.compareShort : labels.compareLabel;
  if (labels.disabledWhy) {
    return (
      <Tooltip title={labels.disabledWhy} describeChild>
        <Box component="span" tabIndex={0} sx={{ display: 'inline-flex' }}>
          <Button variant="outlined" size="small" disabled endIcon={<KeyboardArrowDownRoundedIcon fontSize="small" />} sx={{ minWidth: 'fit-content' }}>
            No comparison
          </Button>
        </Box>
      </Tooltip>
    );
  }
  return (
    <>
      <Button
        variant="outlined"
        size="small"
        aria-haspopup="menu"
        endIcon={<KeyboardArrowDownRoundedIcon fontSize="small" />}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ minWidth: 'fit-content', whiteSpace: 'nowrap' }}
      >
        {text}
      </Button>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        <MenuItem
          selected={compare}
          onClick={() => {
            setAnchor(null);
            onCompareChange(true);
          }}
        >
          <ListItemText primary={labels.prevName} secondary={labels.prevSpan} />
        </MenuItem>
        <MenuItem
          selected={!compare}
          onClick={() => {
            setAnchor(null);
            onCompareChange(false);
          }}
        >
          <ListItemText primary="No comparison" />
        </MenuItem>
      </Menu>
    </>
  );
}

CompareControl.propTypes = {
  compare: PropTypes.bool,
  labels: PropTypes.shape({
    compareLabel: PropTypes.string,
    compareShort: PropTypes.string,
    disabledWhy: PropTypes.string,
    prevName: PropTypes.string,
    prevSpan: PropTypes.string,
  }).isRequired,
  onCompareChange: PropTypes.func.isRequired,
  short: PropTypes.bool,
};

// L10: memoised; Dashboard keeps `labels` the same object while its dates are the same.
export default React.memo(CompareControl);
