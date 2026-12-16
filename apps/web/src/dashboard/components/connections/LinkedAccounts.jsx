import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';
import LinkedRow, { DESK_COLUMNS } from './LinkedRow';
import { COPY } from '../../internals/connectionsPage';

/**
 * B: "Linked accounts" — one outlined card, one row per linked account, ordered
 * by what needs the owner (reconnect, then not finished, then connected). Hidden
 * when nothing is linked. When one read failed, the rows that answered still
 * render and the card's foot says one may be missing, with Try again.
 */

const SR_ONLY = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };
const HEADS = ['Account', 'Reads', 'Used by', 'Since', 'Status'];

export default function LinkedAccounts({ rows, rowProps, partial, onRetry }) {
  if (!rows.length && !partial) return null;
  return (
    <Box component="section" aria-labelledby="linked-accounts-h" sx={{ mt: 3 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
        <Typography id="linked-accounts-h" component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
          Linked accounts
        </Typography>
        <Chip size="small" label={rows.length.toLocaleString('en-US')} />
      </Box>
      <Card variant="outlined" role="table" aria-labelledby="linked-accounts-h" sx={{ p: 0, overflow: 'hidden' }}>
        <Box
          role="row"
          sx={{
            display: { xs: 'none', lg: 'grid' },
            gridTemplateColumns: DESK_COLUMNS,
            alignItems: 'center',
            minHeight: 40,
            px: 2,
            bgcolor: 'background.inset',
            typography: 'caption',
            color: 'text.secondary',
          }}
        >
          {HEADS.map((h, i) => (
            <Box key={h} role="columnheader" sx={i === 0 ? { gridColumn: '1 / 3' } : undefined}>
              {h}
            </Box>
          ))}
          <Box role="columnheader">
            <Box component="span" sx={SR_ONLY}>
              Next step
            </Box>
          </Box>
          <Box role="columnheader">
            <Box component="span" sx={SR_ONLY}>
              More
            </Box>
          </Box>
        </Box>
        {rows.map((entry, i) => (
          <LinkedRow key={entry.provider} entry={entry} first={i === 0} {...rowProps(entry)} />
        ))}
        {partial && (
          // S7-1 (axe aria-required-children): inside role="table" the retry line is a row with one cell.
          <Box role="row" sx={{ px: 2, py: 1.5, borderTop: rows.length ? 1 : 0, borderColor: 'divider' }}>
            <Box role="cell" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                {COPY.readFailed}
              </Typography>
              <Button variant="text" size="small" onClick={onRetry}>
                Try again
              </Button>
            </Box>
          </Box>
        )}
      </Card>
    </Box>
  );
}

LinkedAccounts.propTypes = {
  onRetry: PropTypes.func.isRequired,
  partial: PropTypes.bool,
  rowProps: PropTypes.func.isRequired,
  rows: PropTypes.array.isRequired,
};
