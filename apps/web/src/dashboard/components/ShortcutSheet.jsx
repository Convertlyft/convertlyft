import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Dialog from '@mui/material/Dialog';
import DialogContent from '@mui/material/DialogContent';
import DialogTitle from '@mui/material/DialogTitle';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableRow from '@mui/material/TableRow';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { setShortcutsOn, sheetRows, shortcutsOn } from '../internals/keyboard';

/**
 * L9 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.9): the shortcut sheet `?` opens, built from
 * the same lists the key handler reads (internals/keyboard.js sheetRows). Loaded on demand by
 * KeyboardLayer, so the dashboard's first download does not carry it.
 */
const ROWS = sheetRows();

/** Keys pressed one after the other read "then"; a chord (held together) reads "+". */
function Keys({ keys, chord }) {
  return keys.map((k, i) => (
    <React.Fragment key={k}>
      {i > 0 ? (chord ? ' + ' : ' then ') : null}
      <Box component="kbd" sx={{ fontFamily: 'monospace', fontSize: 13, px: 0.75, py: 0.25, border: '1px solid', borderColor: 'divider', borderRadius: 0.75, bgcolor: 'background.default' }}>
        {k}
      </Box>
    </React.Fragment>
  ));
}

export default function ShortcutSheet({ open, onClose }) {
  const [on, setOn] = React.useState(shortcutsOn);
  const flip = (e) => {
    setShortcutsOn(e.target.checked);
    setOn(e.target.checked);
  };
  return (
    <Dialog open={open} onClose={onClose} aria-labelledby="kbd-sheet-title" maxWidth="xs" fullWidth>
      <DialogTitle id="kbd-sheet-title" sx={{ pr: 6 }}>Keyboard shortcuts</DialogTitle>
      <IconButton aria-label="Close" onClick={onClose} sx={{ position: 'absolute', right: 8, top: 8 }}>
        <CloseRoundedIcon fontSize="small" />
      </IconButton>
      <DialogContent>
        {/* WCAG 2.1.4: single-key shortcuts can be turned off; Ctrl/⌘+K → "Keyboard shortcuts" brings this back. */}
        <FormControlLabel control={<Switch checked={on} onChange={flip} />} label="Single-key shortcuts" />
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
          {on ? 'g, j, k and ? work anywhere except while you type or a dialog is open.' : 'Off in this browser. Ctrl/⌘+K, then “Keyboard shortcuts”, opens this to turn them back on.'}
        </Typography>
        <Table size="small" aria-label="Keyboard shortcuts">
          <TableBody>
            {ROWS.map((r) => (
              <TableRow key={r.keys.join('+')}>
                <TableCell sx={{ whiteSpace: 'nowrap', width: '1%', pr: 2, opacity: on ? 1 : 0.5 }}><Keys keys={r.keys} chord={Boolean(r.chord)} /></TableCell>
                <TableCell>{r.what}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </DialogContent>
    </Dialog>
  );
}

ShortcutSheet.propTypes = { open: PropTypes.bool.isRequired, onClose: PropTypes.func.isRequired };
