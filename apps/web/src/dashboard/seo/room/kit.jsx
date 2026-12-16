// SEO room rebuild (PRD 2026-10-07 §0) — THE ROOM'S KIT, ported from open-seo's
// client blocks (MIT, © 2026 Ben Senescu — data table + toolbar, sortable header,
// pagination, stat tile, empty state, page header) onto Convertlyft's MUI theme
// tokens, so both themes follow the app. One table, one tile, one header for
// every SEO screen. No banners, no prices, one sans family.
import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Checkbox from '@mui/material/Checkbox';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { visuallyHidden } from '@mui/utils';
import { deltaChip, fmtDate, fmtNum, pathOf } from './format';
import { SEO_BRIEFS } from '../../../../../../packages/db/src/owner-words';
import HelpTip from './HelpTip';
import { TAB_TIPS } from './tips';
import { showToast } from '../../internals/undoToasts';
import { RowMenu } from './action';
import TableScroll from '../../components/TableScroll';
import { SEO_ACTION as A } from '../../../../../../packages/db/src/owner-words';

/** The room root: as wide as the header row (owner rule 2026-10-07, page-width.test.ts). */
export const ROOM_ROOT_SX = {
  width: '100%', maxWidth: { sm: '100%', md: '1700px' },
  // AA in both themes: the theme's own ink-on-blue (dark: 5.6:1), never a forced white (3.4:1).
  '& .MuiButton-contained, & .MuiToggleButton-root.Mui-selected': { color: 'primary.contrastText' },
};

// Outlined, not filled: the text sits on the paper it was measured against (theme: error 4.8:1, success 7.4:1).
const TONE = {
  success: { color: 'success.main' },
  warning: { color: 'warning.main' },
  error: { color: 'error.main' },
  info: { color: 'info.main' },
  neutral: { color: 'text.secondary' },
};

/** A pill: text always carries the meaning; colour only repeats it. */
export function Pill({ tone = 'neutral', title = undefined, children }) {
  return (
    <Box component="span" title={title} sx={[
      { ...TONE[tone], border: '1px solid', borderColor: 'divider', display: 'inline-block', px: 0.75, py: 0.125, borderRadius: 1, fontSize: 12, lineHeight: '18px', whiteSpace: 'nowrap', mr: 0.5 },
      // Dark cards sit lighter than paper: error.main is 4.1:1 there, the lighter red clears AA.
      tone === 'error' ? (t) => t.applyStyles('dark', { color: t.vars ? t.vars.palette.error.light : t.palette.error.light }) : null,
    ]}>
      {children}
    </Box>
  );
}
Pill.propTypes = { tone: PropTypes.string, title: PropTypes.string, children: PropTypes.node };

export function DeltaChip({ delta, unit = '' }) {
  const d = deltaChip(delta, { unit });
  return <Pill tone={d.tone === 'up' ? 'success' : d.tone === 'down' ? 'error' : 'neutral'} title={d.label}><span aria-label={d.label}>{d.text}</span></Pill>;
}
DeltaChip.propTypes = { delta: PropTypes.number, unit: PropTypes.string };

/** ●●●○○ — priority as five dots, with the number for a screen reader. */
export function Dots({ n = 1 }) {
  return <span aria-label={`priority ${n} of 5`} title={`priority ${n} of 5`}>{'●'.repeat(n)}{'○'.repeat(5 - n)}</span>;
}
Dots.propTypes = { n: PropTypes.number };

/** Page header: back link · H1 · status pill · one meta line · actions right. */
export function RoomHeader({ back = null, title, tip = null, status = null, meta = null, note = null, actions = null }) {
  return (
    <Stack spacing={0.5} sx={{ mb: 2 }}>
      {/* CVL-482 3.6 (owner Q8): the way back is a tap target too — 36 px on a computer, 44 px on a phone. */}
      {back ? <Link component="button" type="button" onClick={back.onClick} underline="hover" sx={{ alignSelf: 'flex-start', fontSize: 13, display: 'inline-flex', alignItems: 'center', minHeight: { xs: 44, sm: 36 } }}>‹ {back.label}</Link> : null}
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <Typography component="h1" variant="h4" sx={{ mr: tip ? 0 : 1 }}>{title}</Typography>
        {tip ? <Box sx={{ mr: 1, display: 'inline-flex' }}><HelpTip text={tip} /></Box> : null}
        {status}
        <Box sx={{ flexGrow: 1 }} />
        {actions}
      </Stack>
      {meta ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{meta}</Typography> : null}
      {note /* CVL-872: under the meta line (Site audit: a crawl cut at its page limit) */}
    </Stack>
  );
}
RoomHeader.propTypes = { back: PropTypes.object, title: PropTypes.node.isRequired, tip: PropTypes.string, status: PropTypes.node, meta: PropTypes.node, note: PropTypes.node, actions: PropTypes.node };

/** Stat strip: 3–4 tiles in one card, divided by 1px lines; 2×2 on a phone. */
export function StatStrip({ tiles }) {
  return (
    // minmax(0, 1fr): a bare 1fr will not go below its widest figure, so on a phone the 2-up tiles ran past the card and were clipped.
    <Card variant="outlined" sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, minmax(0, 1fr))', md: `repeat(${tiles.length}, minmax(0, 1fr))` }, mb: 2 }}>
      {tiles.map((t, i) => (
        <Box
          key={t.label}
          component={t.onClick ? 'button' : 'div'}
          type={t.onClick ? 'button' : undefined}
          onClick={t.onClick}
          aria-pressed={t.onClick ? Boolean(t.active) : undefined}
          sx={{
            textAlign: 'left', p: { xs: 1.5, sm: 2 }, minWidth: 0, overflowWrap: 'anywhere', border: 0, bgcolor: t.active ? 'action.selected' : 'transparent', color: 'inherit', font: 'inherit',
            cursor: t.onClick ? 'pointer' : 'default', borderLeft: { md: i ? '1px solid' : 0 }, borderTop: { xs: i > 1 ? '1px solid' : 0, md: 0 },
            borderColor: { xs: 'divider', md: 'divider' }, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
          }}
        >
          <Typography variant="caption" component="div" sx={{ color: 'text.secondary', textTransform: 'uppercase', letterSpacing: 0.4, fontSize: 12 }}>{t.label}</Typography>
          <Stack direction="row" sx={{ alignItems: 'baseline', mt: 0.5, gap: 1, flexWrap: 'wrap' }}>
            <Typography component="div" sx={{ fontSize: 24, lineHeight: 1.2, fontVariantNumeric: 'tabular-nums' }}>{t.value ?? '—'}</Typography>
            {t.delta !== undefined ? <DeltaChip delta={t.delta} unit={t.unit} /> : null}
          </Stack>
          {t.caption ? <Typography variant="caption" component="div" sx={{ color: 'text.secondary', mt: 0.5 }}>{t.caption}</Typography> : null}
          {t.extra ?? null}
        </Box>
      ))}
    </Card>
  );
}
StatStrip.propTypes = { tiles: PropTypes.arrayOf(PropTypes.object).isRequired };

/** Content card: tabs left, actions right, then a toolbar row, then the body. */
export function ContentCard({ tabs = null, tab = null, onTab = null, right = null, toolbar = null, children, label = undefined }) {
  return (
    <Card variant="outlined" sx={{ mb: 2 }} aria-label={label}>
      {(tabs || right) ? (
        // wrap: on a phone the right-hand words (a date range) take their own line instead of squeezing the tabs to 'Search C'.
        <Stack direction="row" sx={{ alignItems: 'center', px: 1, borderBottom: '1px solid', borderColor: 'divider', minHeight: 44, flexWrap: 'wrap' }}>
          {tabs ? (
            <Tabs value={tab} onChange={(_, v) => onTab?.(v)} variant="scrollable" scrollButtons="auto" sx={{ minHeight: 44, flexGrow: 1 }}>
              {tabs.map((t) => {
                const tip = t.tip ?? TAB_TIPS[label]?.[t.value];
                return <Tab key={t.value} value={t.value} label={tip ? <>{t.label}<HelpTip text={tip} inButton /></> : t.label} sx={{ minHeight: 44, textTransform: 'none' }} />;
              })}
            </Tabs>
          ) : <Box sx={{ flexGrow: 1 }} />}
          {right}
        </Stack>
      ) : null}
      {toolbar ? <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1, flexWrap: 'wrap', rowGap: 1, borderBottom: '1px solid', borderColor: 'divider' }}>{toolbar}</Stack> : null}
      <Box>{children}</Box>
    </Card>
  );
}
ContentCard.propTypes = { tabs: PropTypes.array, tab: PropTypes.string, onTab: PropTypes.func, right: PropTypes.node, toolbar: PropTypes.node, children: PropTypes.node, label: PropTypes.string };

/**
 * CVL-482 1.10 (owner Q4): a cell's words for why it has no figure (owner-words.ts SEO_EMPTY). Quieter than a figure,
 * and it wraps to a second line rather than being cut off in a narrow column.
 */
export function EmptyWord({ children, title = undefined }) {
  return <Box component="span" title={title} sx={{ display: 'inline-block', whiteSpace: 'normal', lineHeight: 1.25, fontSize: 12, color: 'text.secondary', verticalAlign: 'middle' }}>{children}</Box>;
}
EmptyWord.propTypes = { children: PropTypes.node, title: PropTypes.string };

// CVL-482 3.2: a column with `wrap` (a site's name as a header) wraps onto more lines rather than being cut off.
const WRAP_SX = { whiteSpace: 'normal', overflowWrap: 'break-word', textOverflow: 'clip', height: 'auto', maxHeight: 'none', py: 0.5 };
// CVL-482 3.5 (owner: "no truncation on text, no html spill over"): a cell never cuts its text off with "…". Text wraps
// (two lines at most, the whole of it in the tooltip), numbers stay on one line, and the table is as wide as its
// content needs (min-width: max-content): wider than the card, it scrolls inside its own box with the first column pinned.
const cellSx = { px: 1.5, py: 0.75, height: 36, fontSize: 13, borderBottom: '1px solid', borderColor: 'divider', verticalAlign: 'middle' };
const PIN_SX = { position: 'sticky', zIndex: 1, bgcolor: 'background.paper', boxShadow: (t) => `inset -1px 0 0 ${(t.vars || t).palette.divider}` };
// CVL-763 follow-up: the computer's "⋯" column (rowMenuDesktop) is the 44 px button and a little air, so it adds no
// sideways scroll to a table that fit before (Rankings at 1440 went 10 px over with the cell's usual padding).
const MENU_CELL = { width: 52, px: 0.5 };
/** How wide a text cell may grow before it wraps; `maxWidth` on a column changes it. */
const TEXT_MAX = 280;
const CHECK_W = 40;

/** A text cell: wraps to two lines at most, never one line cut off; the whole text is its tooltip. */
function CellText({ text, title = undefined, max = TEXT_MAX }) {
  return (
    <Box component="span" title={title ?? text}
      sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: max }}>
      {text}
    </Box>
  );
}
CellText.propTypes = { text: PropTypes.string.isRequired, title: PropTypes.string, max: PropTypes.number };

const valueOf = (c, r) => (c.render ? c.render(r) : (r[c.key] ?? '—'));
const isText = (v) => typeof v === 'string' || typeof v === 'number';

/** One phone card: the key column as its title (wrapping), then every other column as a labelled value, four in a
 *  2×2 grid and the rest under "More"; the row's actions in its "⋯" menu (44 px). No column is left out. */
function PhoneCard({ row, i, columns, rowKey, onRowClick, move, rowMenu, phoneTag }) {
  const [open, setOpen] = React.useState(false);
  const rest = columns.slice(1);
  const extras = [...rest.filter((c) => c.phone === true), ...rest.filter((c) => c.phone !== true)];
  const field = (c) => (
    <Box key={c.key} sx={{ minWidth: 0 }}>
      <Box sx={{ fontSize: 12, lineHeight: 1.3, color: 'text.secondary', overflowWrap: 'anywhere' }}>{c.label}</Box>
      {/* A tag ("Hidden until 9 Apr 2027") wraps in its half of the card rather than spilling past it. */}
      <Box sx={{ fontSize: 13, lineHeight: 1.4, overflowWrap: 'anywhere', minWidth: 0, fontVariantNumeric: c.align === 'right' ? 'tabular-nums' : undefined, '& span': { whiteSpace: 'normal', maxWidth: '100%' } }}>
        {c.phoneRender ? c.phoneRender(row) : valueOf(c, row)}
      </Box>
    </Box>
  );
  const grid = (list) => <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', columnGap: 1.5, rowGap: 1, mt: 1 }}>{list.map(field)}</Box>;
  const title = valueOf(columns[0], row);
  return (
    <Box data-row role="listitem" tabIndex={0} onKeyDown={(e) => move(e, i)} onClick={onRowClick ? () => onRowClick(row) : undefined}
      sx={{
        px: 2, py: 1.25, borderBottom: '1px solid', borderColor: 'divider', cursor: onRowClick ? 'pointer' : 'default', '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main' },
        // Every control on a card is a 44 px target.
        '& .MuiButton-root, & button': { minHeight: 44 },
        '& a': { minHeight: 44, display: 'inline-flex', alignItems: 'center' },
      }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', minWidth: 0 }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography component="div" title={columns[0].title ? columns[0].title(row) : undefined} sx={{ fontWeight: 600, fontSize: 14, minWidth: 0, overflowWrap: 'anywhere' }}>{title}</Typography>
          {extras.length ? grid(extras.slice(0, 4)) : null}
          {open ? grid(extras.slice(4)) : null}
          {extras.length > 4 ? (
            <Button size="small" data-card-more="" aria-expanded={open} onClick={(e) => { e.stopPropagation(); setOpen(!open); }} onKeyDown={(e) => e.stopPropagation()} sx={{ mt: 0.5, px: 1, ml: -1 }}>
              {open ? A.cardLess : A.cardMore.replace('{n}', String(extras.length - 4))}
            </Button>
          ) : null}
          {phoneTag ? <Box sx={{ mt: 0.5, '&:empty': { display: 'none' } }}>{phoneTag(row)}</Box> : null}
        </Box>
        {rowMenu ? <RowMenu items={rowMenu(row) ?? []} label={String(rowKey)} /> : null}
      </Stack>
    </Box>
  );
}
PhoneCard.propTypes = {
  row: PropTypes.object.isRequired, i: PropTypes.number.isRequired, columns: PropTypes.array.isRequired, rowKey: PropTypes.any.isRequired,
  onRowClick: PropTypes.func, move: PropTypes.func.isRequired, rowMenu: PropTypes.func, phoneTag: PropTypes.func,
};

/**
 * THE TABLE. Rows 36px, header 32px 12px caps (wrapping, the full label as its tooltip), numbers right-aligned in
 * tabular figures, ⓘ tooltip on metric columns, optional checkbox column with a bulk bar, keyboard rows (↑/↓, Enter
 * opens), server paging footer. On a phone every row becomes a card (PhoneCard): every column on it, none dropped.
 * CVL-482 1.11 (owner Q8): on a phone a row's actions sit in one "⋯" menu at the card's right (`rowMenu(row)` →
 * [{ label, onClick }]), so none is cut off, with the row's state tag beside it (`phoneTag(row)`).
 * Column options: `phone: true` puts it in the card's first four; `phoneRender(row)` is what a card shows instead of
 * `render` (an action column shows its state, the action being in "⋯"); `maxWidth` widens or narrows a text column.
 */
export function RoomTable({ columns, rows, rowKey, onRowClick = null, sort = null, onSort = null, selected = null, onSelect = null, bulk = null, footer = null, loading = false, caption, rowMenu = null, rowMenuDesktop = false, phoneTag = null }) {
  // The theme in context (or MUI's default one where none is provided, as in a server render).
  const phone = useMediaQuery(useTheme().breakpoints.down('sm'));
  const bodyRef = React.useRef(null);
  if (loading && !rows?.length) return <TableSkeleton />;
  const keyOf = (r) => (typeof rowKey === 'function' ? rowKey(r) : r[rowKey]);
  const allSel = selected && rows.length > 0 && rows.every((r) => selected.has(keyOf(r)));
  const move = (e, i) => {
    if (e.key === 'Enter' && onRowClick) { onRowClick(rows[i]); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const next = bodyRef.current?.querySelectorAll('[data-row]')[i + (e.key === 'ArrowDown' ? 1 : -1)];
    next?.focus();
  };
  const bar = selected && selected.size > 0 && bulk ? (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1, bgcolor: 'action.selected', flexWrap: 'wrap', '& .MuiButton-root': { minHeight: { xs: 44, sm: 'auto' } } }} role="region" aria-label="Bulk actions">
      <Typography variant="body2">{selected.size} selected</Typography>
      {bulk}
      <Button color="inherit" size="small" onClick={() => onSelect(new Set())}>Clear</Button>
    </Stack>
  ) : null;

  if (phone) {
    return (
      <Box data-room-table="">
        {bar}
        <Box ref={bodyRef} role="list" aria-label={caption}>
          {rows.map((r, i) => (
            <PhoneCard key={keyOf(r)} row={r} i={i} columns={columns} rowKey={keyOf(r)} onRowClick={onRowClick} move={move} rowMenu={rowMenu} phoneTag={phoneTag} />
          ))}
        </Box>
        {footer ? <Footer {...footer} /> : null}
      </Box>
    );
  }
  // The pinned first column: the checkbox column, then the key column beside it.
  const pinAt = (left) => ({ ...PIN_SX, left });
  const keyPin = pinAt(selected ? CHECK_W : 0);
  const checkSx = { ...cellSx, ...pinAt(0), width: CHECK_W, minWidth: CHECK_W, maxWidth: CHECK_W, px: 0, boxSizing: 'border-box', textAlign: 'center' };
  return (
    <Box data-room-table="">
      {bar}
      {/* The scroll box is named apart from its table (one name, one element). */}
      <TableScroll label={`${caption} (table)`}>
        <Box component="table" sx={{ width: '100%', minWidth: 'max-content', borderCollapse: 'separate', borderSpacing: 0 }} aria-label={caption}>
          <Box component="thead">
            <Box component="tr">
              {selected ? (
                <Box component="th" sx={{ ...checkSx, zIndex: 2, height: 32 }}>
                  <Checkbox size="small" checked={Boolean(allSel)} slotProps={{ input: { 'aria-label': 'Select all rows' } }}
                    onChange={(e) => onSelect(e.target.checked ? new Set(rows.map(keyOf)) : new Set())} />
                </Box>
              ) : null}
              {columns.map((c, ci) => {
                const active = Boolean(c.sortKey) && sort?.key === c.sortKey;
                return (
                  <Box component="th" key={c.key} scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                    sx={{ ...cellSx, ...(ci === 0 ? { ...keyPin, zIndex: 2 } : null), height: 32, textAlign: c.align ?? 'left', fontSize: 12, lineHeight: 1.25, textTransform: 'uppercase', letterSpacing: 0.4, color: 'text.secondary', fontWeight: 600, verticalAlign: 'bottom' }}>
                    {/* Wraps at word breaks (a site's name at its dots and hyphens), never inside a word; the full label is its tooltip. */}
                    <Box component="span" title={typeof c.label === 'string' ? c.label : c.headTitle} sx={{ display: 'inline-block', maxWidth: '16em', minWidth: 'min-content', whiteSpace: 'normal', overflowWrap: 'normal' }}>
                      {c.sortKey && onSort ? (
                        <Link component="button" type="button" underline="none" color="inherit" onClick={() => onSort(c.sortKey)} sx={{ font: 'inherit', textTransform: 'inherit', textAlign: 'inherit', display: 'inline-flex', alignItems: 'flex-end', minHeight: { xs: 44, sm: 36 } }}>
                          {c.label}{active ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}
                        </Link>
                      ) : c.label}
                      {c.tip ? <Tooltip title={c.tip}><Box component="span" tabIndex={0} aria-label={c.tip} sx={{ ml: 0.5, cursor: 'help' }}>ⓘ</Box></Tooltip> : null}
                    </Box>
                  </Box>
                );
              })}
              {/* CVL-763 follow-up: an opt-in "⋯" column on a computer (a screen whose row actions would otherwise be a button
                  on every row). */}
              {rowMenu && rowMenuDesktop ? <Box component="th" scope="col" sx={{ ...cellSx, ...MENU_CELL, height: 32 }}><Box component="span" sx={visuallyHidden}>{A.more}</Box></Box> : null}
            </Box>
          </Box>
          <Box component="tbody" ref={bodyRef}>
            {rows.map((r, i) => {
              const k = keyOf(r);
              return (
                <Box component="tr" key={k} data-row tabIndex={0} onKeyDown={(e) => move(e, i)} onClick={onRowClick ? () => onRowClick(r) : undefined}
                  sx={{ cursor: onRowClick ? 'pointer' : 'default', color: r.dim ? 'text.secondary' : 'inherit', '&:hover': { bgcolor: 'action.hover' }, '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 } }}>
                  {selected ? (
                    <Box component="td" sx={checkSx} onClick={(e) => e.stopPropagation()}>
                      <Checkbox size="small" checked={selected.has(k)} slotProps={{ input: { 'aria-label': `Select ${k}` } }}
                        onChange={(e) => { const n = new Set(selected); if (e.target.checked) n.add(k); else n.delete(k); onSelect(n); }} />
                    </Box>
                  ) : null}
                  {columns.map((c, ci) => {
                    const v = valueOf(c, r);
                    const title = c.title ? c.title(r) : undefined;
                    const number = c.align === 'right';
                    return (
                      <Box component="td" key={c.key} title={isText(v) && !number ? undefined : title}
                        sx={{ ...cellSx, ...(ci === 0 ? keyPin : null), textAlign: c.align ?? 'left', whiteSpace: number ? 'nowrap' : 'normal', fontVariantNumeric: number ? 'tabular-nums' : undefined, ...(c.wrap ? WRAP_SX : null) }}>
                        {number ? v : isText(v) ? <CellText text={String(v)} title={title} max={c.maxWidth} />
                          : <Box sx={{ maxWidth: c.maxWidth ?? TEXT_MAX, overflowWrap: 'anywhere' }}>{v}</Box>}
                      </Box>
                    );
                  })}
                  {rowMenu && rowMenuDesktop ? (
                    <Box component="td" sx={{ ...cellSx, ...MENU_CELL, py: 0 }} onClick={(e) => e.stopPropagation()}>
                      <RowMenu items={rowMenu(r) ?? []} label={String(k)} />
                    </Box>
                  ) : null}
                </Box>
              );
            })}
          </Box>
        </Box>
      </TableScroll>
      {footer ? <Footer {...footer} /> : null}
    </Box>
  );
}
RoomTable.propTypes = {
  columns: PropTypes.array.isRequired, rows: PropTypes.array.isRequired, rowKey: PropTypes.oneOfType([PropTypes.string, PropTypes.func]).isRequired,
  onRowClick: PropTypes.func, sort: PropTypes.object, onSort: PropTypes.func, selected: PropTypes.object, onSelect: PropTypes.func,
  bulk: PropTypes.node, footer: PropTypes.object, loading: PropTypes.bool, caption: PropTypes.string.isRequired,
  rowMenu: PropTypes.func, rowMenuDesktop: PropTypes.bool, phoneTag: PropTypes.func,
};

/** "Showing 1–50 of n" · ‹ › (cursor paging; the first page has no ‹). */
function Footer({ offset = 0, shown, total = null, hasPrev, hasNext, onPrev, onNext }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1 }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', flexGrow: 1 }}>
        {shown === 0 ? 'Nothing to show' : `Showing ${fmtNum(offset + 1)}–${fmtNum(offset + shown)}${total != null ? ` of ${fmtNum(total)}` : ''}`}
      </Typography>
      <Button size="small" disabled={!hasPrev} onClick={onPrev} aria-label="Previous page" sx={{ minWidth: 44, minHeight: 44 }}>‹</Button>
      <Button size="small" disabled={!hasNext} onClick={onNext} aria-label="Next page" sx={{ minWidth: 44, minHeight: 44 }}>›</Button>
    </Stack>
  );
}
Footer.propTypes = { offset: PropTypes.number, shown: PropTypes.number, total: PropTypes.number, hasPrev: PropTypes.bool, hasNext: PropTypes.bool, onPrev: PropTypes.func, onNext: PropTypes.func };

/** Loading: a skeleton of the real layout (strip + 8 rows), never a spinner page. */
export function TableSkeleton({ rows = 8 }) {
  return (
    <Box role="status" sx={{ p: 2 }} aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => <Skeleton key={i} height={36} />)}
    </Box>
  );
}
TableSkeleton.propTypes = { rows: PropTypes.number };

export function RoomSkeleton() {
  return (
    <Box role="status" aria-busy="true" aria-label="Loading">
      <Skeleton width={260} height={44} />
      <Skeleton width={360} height={20} sx={{ mb: 2 }} />
      <Skeleton variant="rounded" height={96} sx={{ mb: 2 }} />
      {/* The rows of TableSkeleton without its own status: one status for the page (CVL-521). */}
      <Box sx={{ p: 2 }}>{Array.from({ length: 8 }, (_, i) => <Skeleton key={i} height={36} />)}</Box>
    </Box>
  );
}

/**
 * The states every screen shows instead of a blank: waiting for a flow step,
 * waiting for the daily limit, failed (with Retry; earlier data stays below),
 * nothing found (and why).
 */
export function StateCard({ kind, title, text = null, action = null }) {
  const edge = kind === 'failed' ? 'error.main' : kind === 'cap' ? 'warning.main' : 'divider';
  return (
    <Card variant="outlined" role={kind === 'failed' ? 'alert' : 'status'} sx={{ p: 2, mb: 2, borderLeft: '4px solid', borderLeftColor: edge, bgcolor: kind === 'nothing' ? 'action.hover' : 'background.paper' }}>
      <Stack sx={{ alignItems: { sm: 'center' } }} direction={{ xs: 'column', sm: 'row' }} spacing={1.5}>
        <Box sx={{ flexGrow: 1 }}>
          <Typography sx={{ fontWeight: 600 }}>{title}</Typography>
          {text ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{text}</Typography> : null}
        </Box>
        {action}
      </Stack>
    </Card>
  );
}
StateCard.propTypes = { kind: PropTypes.oneOf(['waiting', 'cap', 'failed', 'nothing']).isRequired, title: PropTypes.string.isRequired, text: PropTypes.string, action: PropTypes.node };

/** The room's toast(message, undo): the dashboard's one toast stack (L8, components/UndoToasts.jsx),
 *  so there is no node of the room's own to draw; the [node, show] shape stays for SeoRoom. */
// CVL-482 3.6 (owner Q8): a toast with Undo stays 10 s (long), as roomEdit's do.
const roomToast = (message, undo = null) => { showToast({ message, undo, long: Boolean(undo), scope: 'seo' }); };
export function useUndoToast() {
  return [null, roomToast];
}

/**
 * CVL-480 D32: what went live, apart from the work still to do: one look for Content briefs and Drafts. `total` is
 * every item (the list shows the newest); each item names itself (`label`), its address (or "A new page") and its day.
 */
export function CompletedList({ total, items }) {
  if (!items?.length) return null;
  return (
    <Box component="section" aria-label={SEO_BRIEFS.completed}>
      <Typography variant="subtitle2" component="h3">{`${SEO_BRIEFS.completed} (${fmtNum(total ?? items.length)})`}</Typography>
      <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {items.map((i) => (
          <Box component="li" key={i.key} sx={{ minWidth: 0 }}>
            {i.label}
            <Typography variant="body2" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
              {i.address ? pathOf(i.address) : SEO_BRIEFS.newPage}{i.at ? ` · ${fmtDate(i.at)}` : ''}
            </Typography>
          </Box>
        ))}
      </Stack>
    </Box>
  );
}
CompletedList.propTypes = { total: PropTypes.number, items: PropTypes.arrayOf(PropTypes.shape({ key: PropTypes.string.isRequired, label: PropTypes.node, address: PropTypes.string, at: PropTypes.string })) };
