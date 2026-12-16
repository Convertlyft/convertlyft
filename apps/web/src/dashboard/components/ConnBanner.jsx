import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';

// Amber connection banner — honesty over silence when live data stops flowing.
export default function ConnBanner({ asOf, children }) {
  return (
    <Box
      sx={{
        width: '100%',
        maxWidth: { sm: '100%', md: '1700px' },
        border: '1px solid',
        borderColor: SEVERITIES.warn.ink,
        borderRadius: 1,
        px: 2,
        py: 1,
      }}
    >
      <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>
        {children ?? `Live connection lost — numbers are as of ${asOf}.`}
      </Typography>
    </Box>
  );
}

ConnBanner.propTypes = { asOf: PropTypes.string, children: PropTypes.node };
