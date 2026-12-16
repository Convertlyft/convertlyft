import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TableSortLabel from '@mui/material/TableSortLabel';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import EmptyState from '../internals/components/EmptyState';
import { LiveState } from '../internals/useLiveJson';
import { useSeoJson } from './seoApi';
import { isNative, nativeFindings } from './audit-native';
import { auditRunShown } from './room/screens/audit/run-shown';
import { useDoorPage } from './expert-door';
import {
  COLUMN_GROUPS, MODEL_CHIP, cellText, findingValue, gridQuery, pageTypeOf, pageTypeText, pagerNext, pagerPrev, pagerStart, rangeText,
  refusalLine, visibleColumns,
} from './expert-rows';
import TypeChip from '../components/page-types/TypeChip';
import { CONNECT_BASE } from '../internals/channels-logic';
import { useLiveJson } from '../internals/useLiveJson';
import { setByLine } from '../internals/pageTypesPage';
import { underParent } from '../internals/pageTypesCopy';
import { cellShort, customResults } from './custom-results';
import SeoRowDetail from './SeoRowDetail';
import SeoAuditHeader from './SeoAuditHeader';
import useMediaQuery from '@mui/material/useMediaQuery';
import TableScroll from '../components/TableScroll';
import { BODY_12, HEAD_12, PIN_FIRST, PIN_FIRST_WIDE } from './phone-table';

/**
 * S23 — PAGES › ALL PAGES: THE EXPERT LAYER'S URL GRID, AND THE ISSUE → URL
 * TABLES IT BECOMES WHEN A FINDING IS PICKED.
 *
 * ONE PAGE OF ROWS AT A TIME, NEVER THE CRAWL. Every request is one page from
 * the room's one door (GET /seo/audit/rows, S50), filtered and sorted on the
 * [removed when published: a note that named a real site or a private business detail]
 * crawl costs the browser exactly what a 100-row one does. Sorting is the
 * crawler's sorts only — ordering the page on screen would be ordering 100
 * rows of the crawl and calling it the crawl.
 *
 * PICK A FINDING AND IT IS THE ISSUE → URL TABLE: the same grid narrowed on
 * the crawler to the pages that finding is on (its findings table, not a
 * guess from a sample), with the value the crawler kept on each page (S22's
 * `@evidence`, which rides each row; not /issue-pages's older `evidence`
 * text, which is the check's internal name and value). Only findings that
 * pass both gates on this crawl are offered.
 */

const STATUS_OPTIONS = [['', 'Any status'], ['2xx', '2xx'], ['3xx', '3xx'], ['4xx', '4xx'], ['5xx', '5xx'], ['none', 'No response']];
const KIND_OPTIONS = [['', 'Every row'], ['1', 'Pages read'], ['0', 'Not read as a page']];

/** The grid over one stored crawl. Exported for its tests. */
export function ExpertGrid({ ws, run, initialIssue = null, sharedOrder = false }) {
  const [groups, setGroups] = React.useState(() => COLUMN_GROUPS.filter((g) => g.on).map((g) => g.key));
  const [sort, setSort] = React.useState({ key: 'row', dir: 'asc' });
  // A deep link opens a finding's table only when the finding is one this
  // crawl may show; any other id opens the whole grid, never a table of pages
  // for a type that has not passed its gates.
  const [filters, setFilters] = React.useState(() => ({
    issue: nativeFindings(run.summary, { sharedOrder }).findings.some((f) => f.id === initialIssue && f.scope === 'page') ? initialIssue : '',
    status: '', documents: '', q: '', template: '',
  }));
  const [draftQ, setDraftQ] = React.useState('');
  const [pager, setPager] = React.useState(pagerStart);
  const [open, setOpen] = React.useState(null);
  // PT9: a type changed in the drawer, by URL, until the next read of the rows has it.
  const [typed, setTyped] = React.useState({});

  const { findings } = React.useMemo(() => nativeFindings(run.summary, { sharedOrder }), [run.summary, sharedOrder]);
  const templates = Array.isArray(run.summary?.templates?.list) ? run.summary.templates.list : [];
  const crawler = run.summary?.crawler ?? null;
  const finding = findings.find((f) => f.id === filters.issue) ?? null;

  const query = gridQuery({ ws, run: run.id, after: pager.cursors[pager.index], sort: sort.key, dir: sort.dir, filters }).toString();
  const read = useDoorPage('/seo/audit/rows', query);
  const page = read.page;
  const rows = (Array.isArray(page?.rows) ? page.rows : []).map((r) => (Object.hasOwn(typed, r.url) ? { ...r, pageType: typed[r.url] } : r));
  // PT9: who set a Confirmed type. "You" or a teammate's email needs the team list: read only when a
  // row on this page was set by a person (your rule and an app say who without it).
  const byPerson = rows.some((r) => r.pageType?.status === 'confirmed' && (r.pageType.setBy === 'you' || r.pageType.setBy === 'teammate'));
  const { data: team } = useLiveJson(byPerson ? `${CONNECT_BASE}/connect/team?ws=${ws}` : null);
  const retyped = (url, pageType) => {
    setTyped((t) => ({ ...t, [url]: pageType }));
    setOpen((o) => (o && o.url === url ? { ...o, pageType } : o));
  };
  // S25 — the owner's custom rules this crawl ran with: a column each, over
  // this page's rows only, in custom-results.js's own words.
  const custom = customResults(run.summary, rows);
  const offered = custom ? [...COLUMN_GROUPS, { key: 'custom', label: 'Your custom rules', on: false }] : COLUMN_GROUPS;
  const cellsByUrl = new Map((custom?.rows ?? []).map((r) => [r.url, r.cells]));
  const columns = [
    ...visibleColumns(groups),
    ...(custom && groups.includes('custom')
      ? custom.rules.map((rule) => ({
        key: `custom:${rule.key}`, group: 'custom', label: rule.name, wide: true,
        value: (r) => (cellsByUrl.has(r.url) ? cellShort(rule, cellsByUrl.get(r.url)[rule.key]) : 'the rules did not run here'),
      }))
      : []),
  ];

  const refilter = (patch) => { setFilters((f) => ({ ...f, ...patch })); setPager(pagerStart()); };
  const resort = (key) => {
    setSort((s) => ({ key, dir: s.key === key && s.dir === 'asc' ? 'desc' : 'asc' }));
    setPager(pagerStart());
  };

  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={2}>
          <Box>
            <Typography variant="h6" component="h2">All pages</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
              Every row this crawl stored, a page at a time, read from the crawler. A cell that says “not measured” is a
              check that could not look, never a pass.
            </Typography>
          </Box>

          <Stack direction="row" spacing={1.5} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
            <TextField
              select size="small" label="Issue" value={filters.issue} sx={{ minWidth: 240 }}
              onChange={(e) => refilter({ issue: e.target.value })}
            >
              <MenuItem value="">Every row</MenuItem>
              {findings.filter((f) => f.scope === 'page').map((f) => (
                <MenuItem key={f.id} value={f.id}>{`${f.title} (${f.pageCount.toLocaleString('en-US')})`}</MenuItem>
              ))}
            </TextField>
            <TextField select size="small" label="Status" value={filters.status} sx={{ minWidth: 140 }} onChange={(e) => refilter({ status: e.target.value })}>
              {STATUS_OPTIONS.map(([v, l]) => <MenuItem key={v} value={v}>{l}</MenuItem>)}
            </TextField>
            <TextField select size="small" label="Kind" value={filters.documents} sx={{ minWidth: 170 }} onChange={(e) => refilter({ documents: e.target.value })}>
              {KIND_OPTIONS.map(([v, l]) => <MenuItem key={v} value={v}>{l}</MenuItem>)}
            </TextField>
            {templates.length > 0 ? (
              <TextField select size="small" label="Layout" value={filters.template} sx={{ minWidth: 180 }} onChange={(e) => refilter({ template: e.target.value })}>
                <MenuItem value="">Every layout</MenuItem>
                {templates.map((t) => <MenuItem key={t.id} value={t.id}>{`${t.urlPattern || t.id} (${t.pages})`}</MenuItem>)}
              </TextField>
            ) : null}
            <Box component="form" onSubmit={(e) => { e.preventDefault(); refilter({ q: draftQ }); }} sx={{ display: 'flex', gap: 1 }}>
              <TextField size="small" label="Address contains" value={draftQ} onChange={(e) => setDraftQ(e.target.value)} sx={{ minWidth: 200 }} />
              <Button type="submit" size="small" variant="outlined" sx={{ minHeight: 40 }}>Apply</Button>
            </Box>
          </Stack>

          <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 1, alignItems: 'center' }}>
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>Columns:</Typography>
            {offered.map((g) => {
              const on = groups.includes(g.key);
              return (
                <Chip
                  key={g.key} label={g.label} size="small" clickable variant={on ? 'filled' : 'outlined'}
                  aria-pressed={on}
                  onClick={() => setGroups((list) => (on ? list.filter((k) => k !== g.key) : [...list, g.key]))}
                />
              );
            })}
          </Stack>

          {finding ? (
            <Alert severity="info" icon={false}>
              <Typography variant="subtitle2" component="h3">{finding.title}</Typography>
              <Typography variant="body2">{finding.explanation}</Typography>
              <Typography variant="body2" sx={{ mt: 0.5 }}><strong>How to fix:</strong> {finding.howToFix}</Typography>
            </Alert>
          ) : null}

          {read.state === 'refused' ? (
            <Alert severity="warning">{refusalLine(read.status, read.body)}</Alert>
          ) : read.state === 'loading' ? (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>Reading this page of rows from the crawler.</Typography>
          ) : rows.length === 0 ? (
            <EmptyState>No row of this crawl matches these filters.</EmptyState>
          ) : (
            <GridTable
              rows={rows} columns={columns} issue={finding ? filters.issue : null} sort={sort} onSort={resort}
              onOpen={setOpen} ctx={{ crawler, team }}
            />
          )}

          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', rowGap: 1 }}>
            <Typography variant="body2" sx={{ color: 'text.secondary' }} aria-live="polite">
              {read.state === 'ready' ? rangeText(pager, rows.length, Number(page?.total)) : ''}
            </Typography>
            <Button size="small" variant="outlined" disabled={pager.index === 0} onClick={() => setPager(pagerPrev)} sx={{ minHeight: 44 }}>
              Previous
            </Button>
            <Button
              size="small" variant="outlined" disabled={read.state !== 'ready' || !page?.next} sx={{ minHeight: 44 }}
              onClick={() => setPager((p) => pagerNext(p, page?.next))}
            >
              Next
            </Button>
          </Stack>
        </Stack>
      </CardContent>
      {/* P9 — the row drawer can run Google's speed test on this page, on a press. */}
      <SeoRowDetail row={open} crawler={crawler} onClose={() => setOpen(null)} ws={ws} runId={run.id} onPageType={retyped} />
    </Card>
  );
}
ExpertGrid.propTypes = {
  ws: PropTypes.string.isRequired,
  run: PropTypes.object.isRequired,
  initialIssue: PropTypes.string,
};

/** A long value wraps inside a readable width; a short one never wraps (the table scrolls in its own box). */
const WIDE = { minWidth: 220, maxWidth: 420, overflowWrap: 'anywhere' };
const NARROW = { whiteSpace: 'nowrap' };
/** Hidden on a phone, where the page type rides under the address instead. */
const PHONE_HIDDEN = { display: { xs: 'none', sm: 'table-cell' } };

/**
 * ONE PAGE OF ROWS, drawn. Exported for its tests: whatever it is handed, it
 * [removed when published: a note that named a real site or a private business detail]
 */
export function GridTable({ rows, columns: catalogue, issue = null, sort, onSort, onOpen, ctx = {} }) {
  // On a phone the address leads, and stays pinned while the rest scroll: a
  // pinned "Crawl order" number says nothing about which page a row is.
  // A plain query (`down('sm')`), so the grid also draws with no theme around it.
  const phone = useMediaQuery('(max-width:599.95px)');
  const columns = phone ? [...catalogue.filter((c) => c.key === 'url'), ...catalogue.filter((c) => c.key !== 'url')] : catalogue;
  // PT5: on a phone the page type rides under the address, in the pinned cell, and its own column
  // is hidden (CSS, header and cells), so it shows without scrolling and is never read twice.
  const typed = catalogue.some((c) => c.key === 'pageType');
  return (
    <TableScroll label={issue ? 'Pages with this issue' : 'Rows of this crawl'}>
      <Table size="small" aria-label={issue ? 'Pages with this issue' : 'Rows of this crawl'} sx={PIN_FIRST}>
        <TableHead sx={[HEAD_12, PIN_FIRST_WIDE]}>
          <TableRow>
            {columns.map((c) => (
              <React.Fragment key={c.key}>
                <TableCell
                  align={c.align ?? 'left'} sortDirection={sort?.key === c.sort ? sort.dir : false}
                  sx={c.key === 'pageType' ? { ...NARROW, ...PHONE_HIDDEN } : NARROW}
                  data-phone-hidden={c.key === 'pageType' ? '' : undefined}
                >
                  {c.sort ? (
                    <TableSortLabel active={sort?.key === c.sort} direction={sort?.key === c.sort ? sort.dir : 'asc'} onClick={() => onSort?.(c.sort)}>
                      {c.label}
                    </TableSortLabel>
                  ) : c.label}
                  {c.modelled ? (
                    <Chip size="small" variant="outlined" label={MODEL_CHIP} sx={{ ml: 0.5, height: 20 }} />
                  ) : null}
                </TableCell>
                {c.key === 'url' && issue ? <TableCell sx={{ whiteSpace: 'nowrap' }}>What the crawler found</TableCell> : null}
              </React.Fragment>
            ))}
          </TableRow>
        </TableHead>
        <TableBody sx={[BODY_12, PIN_FIRST_WIDE]}>
          {rows.map((row) => (
            <TableRow key={row.rowSeq ?? row.url}>
              {columns.map((c) => (
                <React.Fragment key={c.key}>
                  <TableCell
                    align={c.align ?? 'left'} sx={c.wide ? WIDE : c.key === 'pageType' ? { ...NARROW, ...PHONE_HIDDEN } : NARROW}
                    data-phone-hidden={c.key === 'pageType' ? '' : undefined}
                  >
                    {c.key === 'url' ? (
                      <>
                        <Link component="button" type="button" onClick={() => onOpen?.(row)} sx={{ textAlign: 'left', overflowWrap: 'anywhere' }}>
                          {row.url}
                        </Link>
                        {typed ? <PhoneType row={row} team={ctx.team} /> : null}
                      </>
                    ) : (
                      <>
                        {cellText(c, row, ctx)}
                        {c.key === 'pageType' ? <TypeChip status={pageTypeOf(row).status} sx={{ ml: 0.5 }} /> : null}
                        {c.key === 'pageType' ? <SetBy row={row} team={ctx.team} /> : null}
                        {c.key === 'pageType' ? <UnderParent row={row} /> : null}
                      </>
                    )}
                  </TableCell>
                  {c.key === 'url' && issue ? (
                    <TableCell sx={WIDE}>{findingValue(row, issue)}</TableCell>
                  ) : null}
                </React.Fragment>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableScroll>
  );
}

/** The pinned cell is 140 px: a tighter label, and a wrap rather than an ellipsis if it still does not fit. */
const PHONE_CHIP = { height: 'auto', minHeight: 20, maxWidth: '100%', '& .MuiChip-label': { px: 0.75, whiteSpace: 'normal' } };

/** PT9: under a Confirmed type, who set it ("set by you", "set by your rule"): never a bare Confirmed. */
function SetBy({ row, team }) {
  const who = setByLine(pageTypeOf(row), team);
  // The column never wraps (NARROW); the attribution does, so a teammate's email never widens it.
  return who ? (
    <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary', whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 200 }}>
      {who}
    </Typography>
  ) : null;
}
SetBy.propTypes = { row: PropTypes.object.isRequired, team: PropTypes.object };

/** PT24: one of the site's own types says which built-in type it sits under ("Under Product pages"). */
function UnderParent({ row }) {
  const t = pageTypeOf(row);
  return t.customType && t.type ? (
    <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary', whiteSpace: 'normal', maxWidth: 200 }}>
      {underParent(t.type)}
    </Typography>
  ) : null;
}
UnderParent.propTypes = { row: PropTypes.object.isRequired };

/** The page type under the address, phone only: the same words and chip as the column. */
function PhoneType({ row, team }) {
  const t = pageTypeOf(row);
  return (
    <Box data-phone-type="" sx={{ display: { xs: 'flex', sm: 'none' }, flexWrap: 'wrap', alignItems: 'center', gap: 0.5, mt: 0.5 }}>
      {/* A nameless reading is the chip alone (its "—" says nothing a narrow cell has room for). */}
      {t.label || !t.status ? <Typography component="span" variant="body2">{pageTypeText(t)}</Typography> : null}
      <TypeChip status={t.status} sx={PHONE_CHIP} />
      <SetBy row={row} team={team} />
      <UnderParent row={row} />
    </Box>
  );
}
PhoneType.propTypes = { row: PropTypes.object.isRequired, team: PropTypes.object };

GridTable.propTypes = {
  rows: PropTypes.array.isRequired,
  columns: PropTypes.array.isRequired,
  issue: PropTypes.string,
  sort: PropTypes.object,
  onSort: PropTypes.func,
  onOpen: PropTypes.func,
  ctx: PropTypes.object,
};

/** Why the grid cannot open this crawl, or null when it can. */
function closedBecause(run) {
  if (!run) return 'No crawl has run yet. Start one with Run crawl now on SEO › Site audit and its rows land here.';
  if (!isNative(run.summary)) {
    return 'This crawl was stored in the words of the crawler this room used before, so its rows are shown under Issues '
      + 'only. The next crawl is read here.';
  }
  if (run.status !== 'done') return 'This crawl has not finished. Its rows are read here once it does.';
  return null;
}

/** The view: the crawl in view, as the Findings view reads it (S34), under the area header (R3). */
export default function SeoExpertPages({ ws, tick, focus = null }) {
  const { data, error } = useSeoJson('audit', ws, tick);
  if (error || !data) return <LiveState error={error} loading={!data} what="the crawl’s rows" shape="section" />;
  const { shown: run } = auditRunShown(data); // CVL-388 S3: the latest full crawl
  const closed = closedBecause(run);
  return (
    <Stack spacing={2}>
      <SeoAuditHeader ws={ws} run={run ?? null} latest={data.latest ?? null} siteUrl={data.siteUrl ?? null} />
      {closed ? <EmptyState>{closed}</EmptyState> : <ExpertGrid key={run.id} ws={ws} run={run} initialIssue={focus} sharedOrder={data.sharedOrder === true} />}
    </Stack>
  );
}
SeoExpertPages.propTypes = {
  ws: PropTypes.string.isRequired,
  tick: PropTypes.number,
  /** A finding id to open the grid on — the issue → URL table for it. */
  focus: PropTypes.string,
};
