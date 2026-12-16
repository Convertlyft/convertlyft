import PropTypes from 'prop-types';
import Box from '@mui/material/Box';

/** The tiles across: four on a computer, two by two on a phone. */
export default function TileRow({ children }) {
  return (
    <Box data-block="tiles" sx={{ display: 'grid', gap: { xs: 1.5, md: 2 }, gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', lg: 'repeat(4, minmax(0, 1fr))' } }}>
      {children}
    </Box>
  );
}

TileRow.propTypes = { children: PropTypes.node.isRequired };
