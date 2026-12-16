import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import { LOOK_C, cardSx } from '../../shared-theme/lookC';

/** A card with a heading: the container for a ranked list, a chart, or the evidence. */
export default function Section({ title, aside, children }) {
  return (
    <Box component="section" data-block="section" sx={{ ...cardSx, p: { xs: 2, md: 2.5 }, minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, mb: 1.5 }}>
        <Box component="h2" sx={{ m: 0, fontSize: LOOK_C.type.title, fontWeight: 650, color: 'text.primary' }}>{title}</Box>
        {aside}
      </Box>
      <Box sx={{ display: 'grid', gap: 1 }}>{children}</Box>
    </Box>
  );
}

Section.propTypes = { title: PropTypes.node.isRequired, aside: PropTypes.node, children: PropTypes.node };
