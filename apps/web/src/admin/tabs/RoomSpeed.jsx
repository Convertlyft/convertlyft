import * as React from 'react';
import Box from '@mui/material/Box';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { LoadFailed, Section, useAdminGet } from '../ReportParts';
import { toneColor } from '../lib/reporting';
import { KIND_COLUMNS, speedRows } from '../lib/roomSpeed';
import { updatedLabel } from '../lib/time';
import { useZone } from '../timezone';

/**
 * L1 (docs/design/SPEED-SCALE-BUILD.md): how fast rooms open for real people, last 7
 * days — p75 per room for a room switch and a page load, from the dashboard's own timings
 * (/api/admin/speed). The window and the source are said under the table.
 */
export default function RoomSpeed() {
  const { zone } = useZone();
  const { data, failed } = useAdminGet('/api/admin/speed?days=7');
  const rows = data ? speedRows(data) : [];
  return (
    <Section title="Room speed, real people">
      {failed ? <LoadFailed what="Room speed" /> : null}
      {data && !rows.length ? (
        <Typography variant="body2" color="text.secondary">No timings yet in the last {data.window.days} days.</Typography>
      ) : null}
      {rows.length ? (
        // The table scrolls inside this box and never widens the page: inline-size containment keeps
        // its 640 px out of the layout's own min-content (react-admin's content is a flex item).
        <Box sx={{ overflowX: 'auto', width: '100%', contain: 'inline-size' }}>
          <Table size="small" aria-label="Room speed, p75 per room" sx={{ minWidth: 640 }}>
            <TableHead>
              <TableRow>
                <TableCell>Room</TableCell>
                {KIND_COLUMNS.map((c) => <TableCell key={c.kind} align="right">{c.label}</TableCell>)}
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.room}>
                  <TableCell component="th" scope="row">{r.label}</TableCell>
                  {r.cells.map((cell, i) => (
                    <TableCell key={KIND_COLUMNS[i].kind} align="right">
                      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', color: toneColor(cell.tone) }}>{cell.text}</Typography>
                      <Typography variant="caption" sx={{ color: cell.tone === 'amber' ? toneColor('amber') : 'text.secondary' }}>{cell.note}</Typography>
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      ) : null}
      {data ? (
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
          {`p75, whole UTC days from ${data.window.from} (last ${data.window.days} days) · ${updatedLabel(data.at, zone)}. Budget: a switch ≤ ${data.budgets.warmMs} ms, a page load ≤ ${data.budgets.coldMs / 1000} s. Fewer than ${data.minSamples} samples shows “too few”; “> 10 s” means 10–15 s. Not counted, so the worst cases can be missing: rooms not drawn within 15 s, and page loads where the person clicked or typed first, the tab was hidden, or the browser cannot tell (Safari). Source: ${data.source}.`}
        </Typography>
      ) : null}
    </Section>
  );
}
