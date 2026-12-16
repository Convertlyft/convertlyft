import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../internals/severity';
import { RoomTable } from './room/kit';
import {
  BANDS, COLUMNS, DEVICES, SHOWS, WORST_FIRST, cellBand, cellText, fieldReasonText, filterRows, pageRows,
  sortRows, valueOf,
} from './speed-view';

/**
 * SITE AUDIT › SPEED — THE TABLE (SEO wave 4, unit E).
 *
 * Every tested page, one device at a time, lab and field under their own
 * headers. Sorting, the filters and "Worst first" work over the rows already
 * read: nothing here asks the server, let alone Google. The words, the bands
 * and the order are speed-view.js.
 */

const PAGE = 100;

function Cell({ row, device, column }) {
  const text = cellText(row, device, column.key);
  const band = cellBand(column.key, valueOf(row, device, column.key));
  const tone = band ? BANDS[band] : null;
  const missingField = column.group === 'field' && valueOf(row, device, column.key) === null;
  const reason = missingField ? fieldReasonText(row[device]?.field?.reason) : null;
  return (
    <Box component="span" title={reason ?? undefined} sx={{ display: 'inline-block' }}>
      <Typography component="span" variant="body2" sx={{ display: 'block', color: tone ? SEVERITIES[tone.tone].ink : (missingField ? 'text.secondary' : 'text.primary'), whiteSpace: 'nowrap' }}>
        {text}
      </Typography>
      {/* The band word beside the colour, always: colour alone is not a label. */}
      {tone ? <Typography component="span" variant="caption" sx={{ color: SEVERITIES[tone.tone].ink, display: 'block' }}>{tone.word}</Typography> : null}
    </Box>
  );
}
Cell.propTypes = { row: PropTypes.object.isRequired, device: PropTypes.string.isRequired, column: PropTypes.object.isRequired };

/** A column's label: its plain words, then the metric's name and whether it is a lab test or real visitors. */
const labelOf = (c) => (c.group ? `${c.label} (${c.name}, ${c.group === 'lab' ? 'lab' : 'field'})` : c.label);

export default function SeoSpeedTable({ results }) {
  const [device, setDevice] = React.useState('mobile');
  const [sort, setSort] = React.useState(WORST_FIRST);
  const [q, setQ] = React.useState('');
  const [show, setShow] = React.useState('all');
  const [limit, setLimit] = React.useState(PAGE);

  const all = React.useMemo(() => pageRows(results), [results]);
  const rows = React.useMemo(() => sortRows(filterRows(all, device, { q, show }), device, sort), [all, device, q, show, sort]);
  const withField = all.filter((r) => ['fieldLcp', 'fieldInp', 'fieldCls'].some((k) => valueOf(r, device, k) !== null)).length;
  const tested = all.filter((r) => r[device]).length;
  const onSort = (key) => setSort((s) => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }));
  const worst = sort.key === WORST_FIRST.key && sort.dir === WORST_FIRST.dir;

  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <ToggleButtonGroup size="small" exclusive value={device} aria-label="Device" onChange={(_, next) => { if (next) setDevice(next); }}>
          {DEVICES.map((d) => <ToggleButton key={d.key} value={d.key} sx={{ minHeight: 40, px: 1.5 }}>{d.label}</ToggleButton>)}
        </ToggleButtonGroup>
        <TextField size="small" label="Find a page" value={q} onChange={(e) => setQ(e.target.value)} sx={{ minWidth: 180, flex: '1 1 180px', maxWidth: 320 }} />
        <TextField size="small" select label="Show" value={show} onChange={(e) => setShow(e.target.value)} sx={{ minWidth: 180 }}>
          {SHOWS.map((s) => <MenuItem key={s.key} value={s.key}>{s.label}</MenuItem>)}
        </TextField>
        <Button size="small" variant={worst ? 'contained' : 'outlined'} onClick={() => setSort(WORST_FIRST)} sx={{ minHeight: 40 }}>
          Worst first
        </Button>
      </Stack>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        {`${tested} page${tested === 1 ? '' : 's'} tested on a ${device === 'mobile' ? 'phone' : 'computer'}; `
          + `${withField} with field data from Chrome. Showing ${Math.min(rows.length, limit)} of ${rows.length}.`}
      </Typography>
      {/* CVL-482 3.5: the room's table — on a phone each page is a card with every figure (four, then "More"),
          never a 226 px box scrolled sideways; on a computer it scrolls in its own box with the page pinned. */}
      <RoomTable caption="Speed of each tested page" rowKey="url" rows={rows.slice(0, limit)} sort={sort} onSort={onSort}
        columns={COLUMNS.map((c) => (c.key === 'page'
          ? { key: c.key, label: c.label, sortKey: c.key, title: (row) => row.url, render: (row) => row.path }
          : { key: c.key, label: labelOf(c), sortKey: c.key, align: 'right', phone: ['performance', 'lcp', 'fieldLcp', 'fieldInp'].includes(c.key), render: (row) => <Cell row={row} device={device} column={c} /> }))}
      />
      {rows.length > limit ? (
        <Button size="small" onClick={() => setLimit((n) => n + PAGE)} sx={{ alignSelf: 'flex-start' }}>
          {`Show ${Math.min(PAGE, rows.length - limit)} more`}
        </Button>
      ) : null}
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>
        Lab: one load of the page on Google’s machine, on a simulated phone or computer. It is one test, not what your
        visitors experienced. Field: what Chrome measured on this site’s real visitors (the 75th percentile, Google’s last
        28 days), published only for pages with enough visits. The bands are Google’s own limits.
      </Typography>
    </Stack>
  );
}

SeoSpeedTable.propTypes = {
  /** The door's `results`: one entry per page and device. */
  results: PropTypes.arrayOf(PropTypes.object).isRequired,
};
