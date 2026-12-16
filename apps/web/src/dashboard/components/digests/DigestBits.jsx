import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { tinted } from '../../internals/severity';

// Two small pieces an open day's findings and its error group share (Digests redesign).

/** A chip column at 1440, stacked at 390. */
export function Block({ sev, word, children }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '100px minmax(0, 1fr)' }, columnGap: 1.5, rowGap: 0.75, alignItems: 'start' }}>
      <Chip size="small" label={word} sx={{ justifySelf: 'start', mt: '1px', ...(sev ? tinted(sev) : {}) }} />
      <Box sx={{ minWidth: 0, maxWidth: 820, '& > * + *': { mt: 0.75 } }}>{children}</Box>
    </Box>
  );
}
Block.propTypes = { children: PropTypes.node, sev: PropTypes.string, word: PropTypes.string.isRequired };

/** The small text button the page uses for "The numbers behind this" and "Show N more". */
export function TextToggle({ open, onClick, children, chevron = false }) {
  return (
    <ButtonBase
      aria-expanded={open}
      onClick={onClick}
      sx={{
        ml: '-6px', px: 1, py: '3px', borderRadius: '6px', typography: 'caption', fontWeight: 500, color: chevron ? 'text.secondary' : 'text.primary',
        '&:hover': { bgcolor: 'action.hover', color: 'text.primary' },
        '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.light' },
      }}
    >
      {chevron && (
        <ExpandMoreRoundedIcon sx={{ fontSize: 18, mr: '2px', transition: 'transform 150ms ease', transform: open ? 'rotate(180deg)' : 'none' }} />
      )}
      <span>{children}</span>
    </ButtonBase>
  );
}
TextToggle.propTypes = { chevron: PropTypes.bool, children: PropTypes.node, onClick: PropTypes.func, open: PropTypes.bool };
