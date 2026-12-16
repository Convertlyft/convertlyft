import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import KeyboardArrowDownRoundedIcon from '@mui/icons-material/KeyboardArrowDownRounded';
import TuneRoundedIcon from '@mui/icons-material/TuneRounded';
import { C, LOOK_C } from '../../shared-theme/lookC';
import { SHELL } from '../../../../../packages/db/src/owner-words';

const chipSx = {
  minHeight: LOOK_C.tap, px: 1.5, borderRadius: LOOK_C.radius.control, textTransform: 'none',
  fontSize: LOOK_C.type.body, fontWeight: 500, color: 'text.primary', borderColor: 'divider', bgcolor: 'background.paper',
};

/**
 * The one filter bar (period · compare · sources · Phones & computers), the same in every
 * room. Its state lives in the URL, so it follows you between rooms and survives a reload;
 * this block only draws it. On a phone it folds to the period plus one "Filters" button.
 * S7-2: an item may be a `node` (the shell's own period picker, compare control or live link),
 * drawn as it is so the bar never fakes a control; "Filters" shows only with an `onFilters` to open.
 */
export default function FilterBar({ items, onFilters, live }) {
  const [first, ...rest] = items;
  const chip = (it) => (it.node ? (
    <Box key={it.key} data-filter={it.key} sx={{ display: 'inline-flex', alignItems: 'center' }}>{it.node}</Box>
  ) : (
    <Button key={it.key} variant="outlined" onClick={it.onClick} startIcon={it.icon} endIcon={<KeyboardArrowDownRoundedIcon />} sx={chipSx} aria-label={it.ariaLabel}>
      {it.label}
    </Button>
  ));
  return (
    <Box data-block="filter-bar" role="group" aria-label="Filters" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      {first && chip(first)}
      <Box sx={{ display: { xs: 'none', md: 'contents' } }}>{rest.map(chip)}</Box>
      {rest.length > 0 && onFilters && (
        <Button variant="outlined" onClick={onFilters} startIcon={<TuneRoundedIcon />} sx={{ ...chipSx, display: { xs: 'inline-flex', md: 'none' } }}>
          {SHELL.filters}
        </Button>
      )}
      {live && (
        <Box component="span" sx={{ ...chipSx, display: 'inline-flex', alignItems: 'center', gap: 1, borderWidth: LOOK_C.line, borderStyle: 'solid' }} data-chip="live">
          <Box component="span" aria-hidden="true" sx={{ width: LOOK_C.bar, height: LOOK_C.bar, borderRadius: LOOK_C.radius.pill, bgcolor: C.up }} />
          {live}
        </Box>
      )}
    </Box>
  );
}

FilterBar.propTypes = {
  items: PropTypes.arrayOf(PropTypes.shape({ key: PropTypes.string.isRequired, label: PropTypes.node, node: PropTypes.node, icon: PropTypes.node, onClick: PropTypes.func, ariaLabel: PropTypes.string })).isRequired,
  onFilters: PropTypes.func,
  live: PropTypes.node,
};
