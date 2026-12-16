import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import { C, LOOK_C } from '../../shared-theme/lookC';

/**
 * Rows with a bar (layer 3 evidence, e.g. "Pages that matter"): label, the counts, a bar
 * scaled to the largest row. On a phone the bar drops under the label instead of shrinking.
 */
export default function BarList({ rows }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <Box component="ul" data-block="bar-list" sx={{ m: 0, p: 0, listStyle: 'none' }}>
      {rows.map((r) => (
        <Box
          component="li"
          key={r.key ?? r.label}
          sx={{
            display: 'grid', alignItems: 'center', columnGap: 2, rowGap: 0.5, py: 1,
            gridTemplateColumns: { xs: '1fr auto', md: 'minmax(0, 2fr) auto minmax(0, 3fr)' },
            borderTop: `${LOOK_C.line} solid`, borderColor: 'divider', '&:first-of-type': { borderTop: 0 },
          }}
        >
          <Box sx={{ fontSize: LOOK_C.type.body, overflowWrap: 'anywhere', minWidth: 0 }}>{r.label}</Box>
          <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary', fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>{r.counts}</Box>
          <Box aria-hidden="true" sx={{ gridColumn: { xs: '1 / -1', md: 'auto' }, height: LOOK_C.bar, borderRadius: LOOK_C.radius.pill, bgcolor: C.barTrack }}>
            <Box sx={{ height: 1, width: `${(r.value / max) * 100}%`, borderRadius: LOOK_C.radius.pill, bgcolor: C.barFill }} />
          </Box>
        </Box>
      ))}
    </Box>
  );
}

BarList.propTypes = {
  rows: PropTypes.arrayOf(PropTypes.shape({ key: PropTypes.string, label: PropTypes.node.isRequired, counts: PropTypes.node, value: PropTypes.number.isRequired })).isRequired,
};
