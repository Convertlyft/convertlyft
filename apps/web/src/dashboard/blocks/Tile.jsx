import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Tooltip from '@mui/material/Tooltip';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import ArrowUpwardRoundedIcon from '@mui/icons-material/ArrowUpwardRounded';
import ArrowDownwardRoundedIcon from '@mui/icons-material/ArrowDownwardRounded';
import { C, LOOK_C, cardSx } from '../../shared-theme/lookC';

const TONE = { up: C.up, down: C.down, flat: 'text.secondary' };

/**
 * One number tile (Look C): label, the figure, its change against a like-for-like period.
 * The figure is NEVER cut short: no ellipsis, no clipped box; a long one wraps (S7 accept).
 * `value` arrives formatted ("1,428", "25.7%"); the tile does no maths of its own.
 */
export default function Tile({ label, value, change, tone = 'flat', vs, info }) {
  const Arrow = tone === 'up' ? ArrowUpwardRoundedIcon : tone === 'down' ? ArrowDownwardRoundedIcon : null;
  return (
    <Box data-block="tile" sx={{ ...cardSx, p: { xs: 2, md: 2.5 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box component="span" sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{label}</Box>
        {info && (
          <Tooltip title={info}>
            <InfoOutlinedIcon aria-label={info} fontSize="small" sx={{ color: 'text.secondary' }} />
          </Tooltip>
        )}
      </Box>
      <Box
        sx={{
          mt: 0.5, fontSize: LOOK_C.type.figure, fontWeight: 650, lineHeight: 1.15, letterSpacing: '-0.02em',
          overflowWrap: 'anywhere', color: 'text.primary', // proportional figures: tabular spaced the comma out
        }}
      >
        {value}
      </Box>
      {(change || vs) && (
        <Box sx={{ mt: 0.75, display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', fontSize: LOOK_C.type.small }}>
          {change && (
            <Box component="span" sx={{ display: 'inline-flex', alignItems: 'center', color: TONE[tone], fontWeight: 600 }}>
              {Arrow && <Arrow aria-hidden="true" sx={{ fontSize: LOOK_C.type.body }} />}
              {change}
            </Box>
          )}
          {vs && <Box component="span" sx={{ color: 'text.secondary' }}>{vs}</Box>}
        </Box>
      )}
    </Box>
  );
}

Tile.propTypes = {
  label: PropTypes.node.isRequired,
  value: PropTypes.node.isRequired,
  change: PropTypes.node,
  tone: PropTypes.oneOf(['up', 'down', 'flat']),
  vs: PropTypes.node,
  info: PropTypes.string,
};
