import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TablePagination from '@mui/material/TablePagination';
import TableRow from '@mui/material/TableRow';
import TableSortLabel from '@mui/material/TableSortLabel';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import TableScroll from '../components/TableScroll';
import { toCsv } from './labels';
import { PIN_FIRST } from './phone-table';

/**
 * The sortable, filterable, paginated, exportable table the SEO tabs share.
 *
 * The behaviour is open-seo's (github.com/every-app/open-seo, MIT) — their
 * table kit is what a working SEO tool needs: sort with blanks pinned at the
 * bottom, a text filter, page size, and a CSV that carries the same columns you
 * are looking at. It is rendered with MUI's own TableSortLabel and
 * TablePagination rather than a port of their components, because theirs are
 * Tailwind + TanStack and this app is MUI: copying them would mean adding two
 * dependency trees to re-render what is already installed.
 *
 * A column is `{ key, label, align, render, value, sortable, pin }`. `value` is
 * what sorts and exports (a number or string); `render` is what the cell shows.
 * `pin: { left, width? }` keeps the column in place while the rest scroll
 * sideways inside the table's box (wave 3: the rank position at 390).
 *
 * ON A PHONE (wave 3, SEO-BENCHMARK gap 7), opt-in so every other caller is
 * unchanged: `phone="pin"` keeps the first column on screen while the rest
 * scroll (phone-table.js); `phone="rows"` turns each row into a stacked card
 * below `sm` — the first column as its heading, every other column as a
 * labelled line under it — in a list named `label`. Either way the table sits
 * in the app's shared TableScroll (a named region with edge shadows).
 * All three are optional; a caller that sets none renders as before.
 */

/** The sx that pins a column: sticky at `left`, opaque so the scrolled cells pass under it. */
function pinned(column, head = false) {
  if (!column.pin) return undefined;
  const { left, width } = column.pin;
  return {
    position: 'sticky',
    left,
    zIndex: head ? 3 : 1,
    bgcolor: 'background.paper',
    ...(width ? { width, minWidth: width, maxWidth: width, overflowWrap: 'anywhere' } : {}),
  };
}

const cellOf = (c, row) => (c.render ? c.render(row) : (c.value ? c.value(row) : row[c.key]) ?? '—');

/** TableScroll, named; hidden below `sm` when the rows are stacked there instead. */
function PhoneScroll({ label, stacked, children }) {
  return (
    <Box sx={stacked ? { display: { xs: 'none', sm: 'block' } } : undefined}>
      <TableScroll label={label}>{children}</TableScroll>
    </Box>
  );
}
PhoneScroll.propTypes = { children: PropTypes.node, label: PropTypes.string.isRequired, stacked: PropTypes.bool };

/** The rows as stacked cards, for below `sm`. Same rows, same order, same page. */
function PhoneRows({ rows, columns, rowKey, onRowClick, label }) {
  const [head, ...rest] = columns;
  return (
    <Box component="ul" aria-label={label} sx={{ display: { xs: 'block', sm: 'none' }, listStyle: 'none', m: 0, p: 0 }}>
      {rows.map((row, i) => (
        <Box
          component="li"
          key={rowKey ? rowKey(row) : i}
          onClick={onRowClick ? () => onRowClick(row) : undefined}
          sx={{ py: 1.25, borderTop: 1, borderColor: 'divider', minWidth: 0, ...(onRowClick ? { cursor: 'pointer' } : {}) }}
        >
          <Box sx={{ overflowWrap: 'anywhere', '& *': { minWidth: '0 !important', maxWidth: '100%' } }}>{cellOf(head, row)}</Box>
          <Box component="dl" sx={{ m: 0, mt: 0.5, display: 'grid', gridTemplateColumns: 'auto 1fr', columnGap: 1.5, rowGap: 0.25 }}>
            {rest.map((c) => (
              <React.Fragment key={c.key}>
                <Typography component="dt" variant="caption" sx={{ color: 'text.secondary' }}>{c.label}</Typography>
                <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, overflowWrap: 'anywhere' }}>{cellOf(c, row)}</Typography>
              </React.Fragment>
            ))}
          </Box>
        </Box>
      ))}
    </Box>
  );
}
PhoneRows.propTypes = {
  columns: PropTypes.array.isRequired,
  label: PropTypes.string.isRequired,
  onRowClick: PropTypes.func,
  rowKey: PropTypes.func,
  rows: PropTypes.array.isRequired,
};

/**
 * Blank values sit at the bottom in BOTH directions. A descending sort that
 * floats twelve "we could not measure this" rows above every real number is
 * ranking our own ignorance first.
 */
function compare(a, b) {
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function sortRows(rows, columns, orderBy, direction) {
  const column = columns.find((c) => c.key === orderBy);
  if (!column) return rows;
  const read = (row) => (column.value ? column.value(row) : row[column.key]);
  // The nulls-last rule is applied AFTER the direction flip, not before it.
  return [...rows].sort((x, y) => {
    const a = read(x);
    const b = read(y);
    if (a == null || b == null) return compare(a, b);
    return direction === 'asc' ? compare(a, b) : compare(b, a);
  });
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function SeoTable({
  rows,
  columns,
  exportName,
  filterPlaceholder,
  defaultSort,
  defaultDirection = 'desc',
  rowKey,
  toolbar,
  empty,
  selectionKey,
  selected,
  onSelected,
  onRowClick,
  phone,
  label,
}) {
  const [orderBy, setOrderBy] = React.useState(defaultSort ?? columns[0]?.key);
  const [direction, setDirection] = React.useState(defaultDirection);
  const [query, setQuery] = React.useState('');
  const [page, setPage] = React.useState(0);
  const [perPage, setPerPage] = React.useState(25);

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) =>
      columns.some((c) => String(c.value ? c.value(row) : row[c.key] ?? '').toLowerCase().includes(q)),
    );
  }, [rows, columns, query]);

  const sorted = React.useMemo(
    () => sortRows(filtered, columns, orderBy, direction),
    [filtered, columns, orderBy, direction],
  );
  const pageRows = sorted.slice(page * perPage, page * perPage + perPage);

  const sortBy = (key) => {
    if (key === orderBy) setDirection((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setOrderBy(key);
      setDirection('desc');
    }
    setPage(0);
  };

  // Selection, when the caller wants it. The select-all box covers everything
  // the FILTER currently matches, not just the visible page — a checkbox that
  // silently means "these twenty-five" when four hundred rows are listed is how
  // an owner ends up tracking a quarter of what they thought they picked. The
  // count next to it says which number it is.
  const picking = typeof selectionKey === 'function';
  const chosen = selected ?? new Set();
  const filteredKeys = picking ? sorted.map((row) => selectionKey(row)) : [];
  const allPicked = picking && filteredKeys.length > 0 && filteredKeys.every((k) => chosen.has(k));
  const somePicked = picking && filteredKeys.some((k) => chosen.has(k));

  const toggleAll = () => {
    const next = new Set(chosen);
    if (allPicked) for (const key of filteredKeys) next.delete(key);
    else for (const key of filteredKeys) next.add(key);
    onSelected?.(next);
  };

  const toggleOne = (key) => {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    onSelected?.(next);
  };

  // Unset `phone`: the bare container every caller had before.
  const Scroll = phone ? PhoneScroll : TableContainer;
  const scrollProps = phone
    ? { label: label ?? exportName, stacked: phone === 'rows' }
    : { sx: { overflowX: 'auto', width: '100%' } };

  return (
    <Stack spacing={1.5}>
      <Stack
        direction="row"
        spacing={1.5}
        sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}
      >
        <TextField
          size="small"
          label={filterPlaceholder ?? 'Filter'}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
          sx={{ minWidth: 240 }}
        />
        {toolbar}
        <Box sx={{ flexGrow: 1 }} />
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {filtered.length === rows.length
            ? `${rows.length} rows`
            : `${filtered.length} of ${rows.length} rows`}
        </Typography>
        <Button size="small" onClick={() => download(exportName, toCsv(sorted, columns))}>
          Export CSV
        </Button>
      </Stack>

      {sorted.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {empty ?? 'Nothing matches that filter.'}
        </Typography>
      ) : (
        <>
          {/* The table scrolls sideways INSIDE this box. Without it a wide grid
              — the crawl table is eleven columns with min-widths on three of
              them — makes the whole dashboard page scroll, which hides the
              columns off the right edge with nothing to say they are there. */}
          {phone === 'rows' ? (
            <PhoneRows rows={pageRows} columns={columns} rowKey={rowKey} onRowClick={onRowClick} label={label ?? exportName} />
          ) : null}
          <Scroll {...scrollProps}>
            <Table size="small" sx={phone === 'pin' ? PIN_FIRST : undefined}>
              <TableHead>
                <TableRow>
                  {picking ? (
                    <TableCell padding="checkbox">
                      <Checkbox
                        size="small"
                        checked={allPicked}
                        indeterminate={!allPicked && somePicked}
                        onChange={toggleAll}
                        slotProps={{ input: { 'aria-label': `Select all ${filteredKeys.length} rows` } }}
                      />
                    </TableCell>
                  ) : null}
                  {columns.map((c) => (
                    <TableCell key={c.key} align={c.align ?? 'left'} sx={pinned(c, true)}>
                      {c.sortable === false ? (
                        c.label
                      ) : (
                        <TableSortLabel
                          active={orderBy === c.key}
                          direction={orderBy === c.key ? direction : 'desc'}
                          onClick={() => sortBy(c.key)}
                        >
                          {c.label}
                        </TableSortLabel>
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              </TableHead>
              <TableBody>
                {pageRows.map((row, i) => (
                  <TableRow
                    key={rowKey ? rowKey(row) : i}
                    hover={Boolean(onRowClick)}
                    onClick={onRowClick ? () => onRowClick(row) : undefined}
                    sx={onRowClick ? { cursor: 'pointer' } : undefined}
                  >
                    {picking ? (
                      // A tick is not an open: the row's own click must not fire.
                      <TableCell padding="checkbox" onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          size="small"
                          checked={chosen.has(selectionKey(row))}
                          onChange={() => toggleOne(selectionKey(row))}
                        />
                      </TableCell>
                    ) : null}
                    {columns.map((c) => (
                      <TableCell key={c.key} align={c.align ?? 'left'} sx={pinned(c)}>
                        {cellOf(c, row)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Scroll>
          {sorted.length > 10 ? (
            <TablePagination
              component="div"
              count={sorted.length}
              page={page}
              onPageChange={(_, next) => setPage(next)}
              rowsPerPage={perPage}
              onRowsPerPageChange={(e) => {
                setPerPage(Number(e.target.value));
                setPage(0);
              }}
              rowsPerPageOptions={[10, 25, 50, 100]}
              // At 390 the toolbar ("Rows per page", the range, the arrows) was
              // 370 px in a 300 px card and scrolled sideways; it wraps instead.
              sx={{ '& .MuiTablePagination-toolbar': { flexWrap: 'wrap', pl: 0 }, '& .MuiTablePagination-spacer': { display: { xs: 'none', sm: 'block' } } }}
            />
          ) : null}
        </>
      )}
    </Stack>
  );
}

SeoTable.propTypes = {
  rows: PropTypes.array.isRequired,
  columns: PropTypes.arrayOf(
    PropTypes.shape({
      key: PropTypes.string.isRequired,
      label: PropTypes.string.isRequired,
      align: PropTypes.string,
      render: PropTypes.func,
      value: PropTypes.func,
      sortable: PropTypes.bool,
      pin: PropTypes.shape({ left: PropTypes.oneOfType([PropTypes.number, PropTypes.object]), width: PropTypes.oneOfType([PropTypes.number, PropTypes.object]) }),
    }),
  ).isRequired,
  exportName: PropTypes.string.isRequired,
  /** Opens a row. Given one, rows become clickable and take the hover state. */
  onRowClick: PropTypes.func,
  filterPlaceholder: PropTypes.string,
  defaultSort: PropTypes.string,
  defaultDirection: PropTypes.oneOf(['asc', 'desc']),
  rowKey: PropTypes.func,
  toolbar: PropTypes.node,
  empty: PropTypes.string,
  /** Provide to turn on row selection: row → the string that identifies it. */
  selectionKey: PropTypes.func,
  selected: PropTypes.instanceOf(Set),
  onSelected: PropTypes.func,
  /** Below `sm`: 'pin' keeps the first column on screen; 'rows' stacks each row as a card. Unset: as before. */
  phone: PropTypes.oneOf(['pin', 'rows']),
  /** What the table is, for a screen reader: names its scroll region and, with `phone="rows"`, its list. */
  label: PropTypes.string,
};
