import * as React from 'react';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import MenuItem from '@mui/material/MenuItem';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { adminFetch } from './lib/api';
import { DEFAULT_DAYS, WINDOW_OPTIONS, sourceCaption, tabQuery } from './lib/ops';
import { updatedLabel } from './lib/time';
import { useZone } from './timezone';

// Pieces the read-only tabs 7, 9 and 14 share (admin module A6b): the window
// picker, the "window · source" caption, a tile, a chip whose label carries its
// colour, a small table, and the fetch hook. Nothing here invents a number:
// a value the server did not send is drawn as "—" with the reason beside it.

/** GET a tab's endpoint for a window (+ filters); re-fetches when either changes. */
export function useTabData(path, days, filters = {}) {
  const [state, setState] = React.useState({ data: null, failed: false, loading: true });
  const query = tabQuery(days, filters);
  React.useEffect(() => {
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    adminFetch(`${path}?${query}`)
      .then((data) => live && setState({ data, failed: false, loading: false }))
      .catch(() => live && setState({ data: null, failed: true, loading: false }));
    return () => { live = false; };
  }, [path, query]);
  return state;
}

export function useDays() {
  return React.useState(DEFAULT_DAYS);
}

export function WindowPicker({ days, onChange }) {
  return (
    <TextField select size="small" label="Window" value={days} onChange={(e) => onChange(Number(e.target.value))} sx={{ minWidth: 180 }}>
      {WINDOW_OPTIONS.map((o) => (
        <MenuItem key={o.days} value={o.days}>{o.label}</MenuItem>
      ))}
    </TextField>
  );
}

/** "Last 7 UTC days, from … · source: …" under every block. */
export function SourceNote({ window, source }) {
  const { zone } = useZone();
  return (
    <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
      {sourceCaption(window, zone, source)}
    </Typography>
  );
}

export function UpdatedNote({ at }) {
  const { zone } = useZone();
  return at ? <Typography variant="caption" color="text.secondary">{updatedLabel(at, zone)}</Typography> : null;
}

export function LoadFailed({ what }) {
  return <Alert severity="error" sx={{ mb: 2 }}>{`${what} did not load. No number is shown.`}</Alert>;
}

export function Tile({ label, value, note }) {
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="body2" color="text.secondary">{label}</Typography>
        <Typography variant="h5" component="p" sx={{ fontVariantNumeric: 'tabular-nums' }}>
          {value === null || value === undefined ? '—' : value}
        </Typography>
        {note ? <Typography variant="caption" color="text.secondary">{note}</Typography> : null}
      </CardContent>
    </Card>
  );
}

export function Tiles({ children }) {
  return <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>{children}</Box>;
}

/** A chip whose words carry its meaning; the colour only repeats them. */
export function ToneChip({ label, tone }) {
  return <Chip size="small" label={label} color={tone === 'default' ? 'default' : tone} variant="outlined" />;
}

/** columns: [{ key, label, render?, mono?, align? }] */
export function SimpleTable({ columns, rows, empty = 'Nothing in this window.', rowKey }) {
  if (!rows || rows.length === 0) return <Typography variant="body2" color="text.secondary" sx={{ py: 1 }}>{empty}</Typography>;
  return (
    <Box sx={{ overflowX: 'auto', maxWidth: '100%' }}>
    <Table size="small">
      <TableHead>
        <TableRow>
          {columns.map((c) => <TableCell key={c.key} align={c.align}>{c.label}</TableCell>)}
        </TableRow>
      </TableHead>
      <TableBody>
        {rows.map((r, i) => (
          <TableRow key={rowKey ? rowKey(r) : i}>
            {columns.map((c) => (
              <TableCell key={c.key} align={c.align} sx={c.mono ? { fontFamily: 'monospace', fontSize: 12 } : undefined}>
                {c.render ? c.render(r) : (r[c.key] ?? '')}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
    </Box>
  );
}

export function Section({ title, children }) {
  return (
    <Box component="section" sx={{ mt: 3 }}>
      <Typography variant="h6" component="h2" sx={{ mb: 1 }}>{title}</Typography>
      {children}
    </Box>
  );
}
