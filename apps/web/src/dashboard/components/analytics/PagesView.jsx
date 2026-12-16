import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import FormControlLabel from '@mui/material/FormControlLabel';
import Switch from '@mui/material/Switch';
import TrendingDownRoundedIcon from '@mui/icons-material/TrendingDownRounded';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import PageDetail, { PathText } from './PageDetail';
import PathsByType from '../paths/PathsByType';
import { GROUP_BY_TYPE } from '../../internals/pageTypesCopy';
import { DETAIL_COLUMN_FROM } from '../roomTable';
import AnswerBanner from '../../blocks/AnswerBanner';
import EmptyState from '../../blocks/EmptyState';
import Section from '../../blocks/Section';
import TableScroll from '../TableScroll';
import TooSlowCard from '../TooSlowCard';
import { TABLE_SX } from '../AnalyticsCard';
import { C, LOOK_C } from '../../../shared-theme/lookC';
import { useLiveJson } from '../../internals/useLiveJson';
import { windowReady } from '../../internals/data/calendar';
import { span } from '../../internals/homeFormat';
import { tooSlowLine } from '../../internals/analyticsModel';
import { FIRST_PAGE, columnWords, firstPageLine, leaveVsLine, lostWords, pageRows, pagesAnswer, pagesEmpty, tooFewLine, tooFewRows } from '../../internals/pagesModel';

/** The page Page detail shows in the desktop column: the one picked, else the page losing most, else the busiest. */
export const shownPage = (data, picked) => picked || data?.losing?.[0]?.path || data?.pages?.[0]?.path || null;

/**
 * TRAFFIC › PAGES (CVL-388 S15b; approved image app-04). The answer, the five pages losing the most visits against
 * pages like them, and every page with its views, result rate and leave rate. One read, GET /pages
 * (apps/web/pages-sql.mjs); every sentence comes from internals/pagesModel.js. A page's name opens Page detail
 * (the shared panel, ?page=). On a wide screen (lg) Page detail is the third column, always open on `selected`
 * (approved app-04); narrower, it is the shared drawer / bottom sheet.
 */
export function PagesView({ data, error, onRetry, from, to, rangeKey, onRangeChange, siteType = null, onOpen, everSessions = null, onNavigate, selected = null, detail = null, grouped = false, onGroup, byType = null }) {
  if (data?.refused) return <TooSlowCard line={tooSlowLine(from, to)} read={data} rangeKey={rangeKey} onRangeChange={onRangeChange} />;
  if (!data && error) {
    return (
      <Card variant="outlined" role="alert" sx={{ display: 'flex', flexDirection: 'column', gap: 1.75, p: { xs: 2, sm: 2.5 } }}>
        <Typography variant="body2" sx={{ maxWidth: '72ch' }}>
          We couldn’t load your pages for {span(from, to)} just now. Nothing is lost and nothing you did caused it.
        </Typography>
        <Button size="small" variant="outlined" onClick={onRetry} sx={{ alignSelf: 'flex-start', minHeight: { xs: 44, sm: 0 } }}>
          Try again
        </Button>
      </Card>
    );
  }
  if (!data) return <Box sx={{ display: 'grid', gap: 1 }}>{[0, 1, 2, 3].map((i) => <Skeleton key={i} variant="rounded" height={48} />)}</Box>;
  if (!(data.pages ?? []).length) {
    // A site that never had a visit gets the way to the install (as Journeys' empty state did).
    const e = pagesEmpty(everSessions, span(from, to));
    return <EmptyState title={e.title} action={e.install && onNavigate ? { label: 'Check the install', onClick: () => onNavigate('install') } : undefined}>{e.body}</EmptyState>;
  }
  const answer = pagesAnswer(data);
  const few = tooFewLine(data.tooFew);
  const grey = tooFewRows(data);
  const words = columnWords(siteType);
  // A phone gets a 44 px tap target on each page name (the rows sit close together; WCAG 2.5.8, page-health taps).
  const name = (path, sx) => (
    <Link component="button" onClick={() => onOpen(path)} underline="hover" title={path} aria-current={path === selected ? 'true' : undefined}
      sx={{ textAlign: 'left', overflowWrap: 'break-word', color: 'text.primary', fontSize: LOOK_C.type.body, minHeight: { xs: 44, sm: 0 }, minWidth: { xs: 44, sm: 0 } /* a page named "/" is one character: still 44 px to tap */, ...sx }}>
      <PathText path={path} />
    </Link>
  );
  return (
    <Box data-view="pages" sx={{ display: 'grid', gap: 2 }}>
      {/* The page named in the answer opens its Page detail. None when only first-page rows lose (#1971 review). */}
      {answer.text === null ? null : (
        <AnswerBanner>
          {answer.lead ? (
            <Box component="strong">
              <Link component="button" onClick={() => onOpen(answer.lead)} underline="hover" sx={{ color: 'inherit', font: 'inherit', verticalAlign: 'baseline' }}><PathText path={answer.lead} /></Link>
            </Box>
          ) : null}
          {answer.text}
        </AnswerBanner>
      )}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: detail ? 'minmax(0, 3fr) minmax(0, 5fr) minmax(0, 3fr)' : grouped ? 'minmax(0, 3fr) minmax(0, 8fr)' : 'minmax(0, 2fr) minmax(0, 3fr)' }, gap: 2, alignItems: 'start' }}>
        <Section title="Pages losing visits" aside={<Box component="span" sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>top 5</Box>}>
          {(data.losing ?? []).length === 0 && grey.length === 0 ? (
            <Box sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>No page loses more visits than pages like it.</Box>
          ) : (
            <Box component="ol" aria-label="Pages losing visits" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
              {(data.losing ?? []).map((r) => (
                // CVL-395: a page losing as a FIRST page (kind 'entry') says so, with its result rate; no visits-lost stake.
                <Box component="li" key={`${r.kind ?? 'leave'}:${r.path}`} data-row={r.kind === 'entry' ? 'first-page' : undefined} sx={{ p: 1.5, bgcolor: C.fixWash, border: `${LOOK_C.line} solid`, borderColor: C.fixLine, borderRadius: LOOK_C.radius.control }}>
                  <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                    <TrendingDownRoundedIcon aria-hidden fontSize="small" sx={{ color: C.fixTag, flexShrink: 0 }} />
                    <Box sx={{ minWidth: 0, flex: 1 }}>{name(r.path, { fontWeight: 600 })}{r.kind === 'entry' ? <Box component="span" sx={{ fontWeight: 600 }}> {FIRST_PAGE}</Box> : null}</Box>
                    {r.kind === 'entry' ? null : <Box component="span" sx={{ fontSize: LOOK_C.type.small, fontWeight: 600, color: C.fixTag, whiteSpace: 'nowrap' }}>{lostWords(r)}</Box>}
                  </Box>
                  <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary', pl: 3.5 }}>{r.kind === 'entry' ? firstPageLine(r, siteType) : leaveVsLine(r)}</Box>
                </Box>
              ))}
              {grey.map((path) => (
                <Box component="li" key={`few:${path}`} data-row="too-few" sx={{ p: 1.5, bgcolor: 'action.hover', border: `${LOOK_C.line} solid`, borderColor: 'divider', borderRadius: LOOK_C.radius.control }}>
                  <Box sx={{ pl: 3.5 }}>{name(path, { color: 'text.secondary' })}</Box>
                  <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary', pl: 3.5 }}>too few visits to judge yet</Box>
                </Box>
              ))}
            </Box>
          )}
          {few ? <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{few}</Box> : null}
        </Section>
        {/* Journeys' "Group by page type" (an-journeys-02/-09) kept: the same by-type table, over the same dates. Its
            table is wide, so grouped, All pages takes Page detail's width too (PagesTab draws no column). */}
        <Box sx={{ minWidth: 0, '& th': { fontFamily: 'inherit' } }}>
        <Section title="All pages" aside={onGroup ? (
          <FormControlLabel
            control={<Switch size="small" checked={grouped} onChange={(e) => onGroup(e.target.checked)} slotProps={{ input: { role: 'switch' } }} />}
            label={GROUP_BY_TYPE}
            sx={{ m: 0, minHeight: 44, gap: 1, '& .MuiFormControlLabel-label': { fontSize: LOOK_C.type.small } }}
          />
        ) : null}>
          {grouped ? byType : (<>
          {/* Headers in the body face, as app-04 (the theme's table heads are mono). */}
          <Box sx={{ ...TABLE_SX, mx: { xs: -2, md: -2.5 }, '& th': { fontFamily: 'inherit' } }}>
            <TableScroll label="All pages">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>Page</TableCell>
                    <TableCell align="right" aria-sort="descending" sx={{ width: { xs: 64, sm: 76 } }}>Views ↓</TableCell>
                    <TableCell align="right" title={words.resultTip} sx={{ width: { xs: 76, sm: 96 } }}>{words.result}</TableCell>
                    <TableCell align="right" title={words.leaveTip} sx={{ width: { xs: 64, sm: 84 } }}>Leave rate</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {pageRows(data.pages).map((r) => (
                    <TableRow key={r.path} hover selected={r.path === selected}>
                      <TableCell>{name(r.path)}</TableCell>
                      <TableCell align="right">{r.views}</TableCell>
                      <TableCell align="right">{r.result}</TableCell>
                      <TableCell align="right">{r.leave}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableScroll>
          </Box>
          <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{`${words.result}: ${words.resultTip} Leave rate: ${words.leaveTip}`}</Box>
          </>)}
        </Section>
        </Box>
        {detail}
      </Box>
    </Box>
  );
}

PagesView.propTypes = {
  data: PropTypes.object,
  error: PropTypes.bool,
  everSessions: PropTypes.number,
  from: PropTypes.string,
  onNavigate: PropTypes.func,
  onOpen: PropTypes.func.isRequired,
  onRangeChange: PropTypes.func,
  onRetry: PropTypes.func,
  rangeKey: PropTypes.string,
  selected: PropTypes.string,
  detail: PropTypes.node,
  byType: PropTypes.node,
  grouped: PropTypes.bool,
  onGroup: PropTypes.func,
  siteType: PropTypes.string,
  to: PropTypes.string,
};

/** The tab: reads /pages for the chosen days once the window is the site's own, as Paths did. */
export default function PagesTab({ ws, cal, rangeKey, custom, rosterStatus, onRangeChange, siteType, onOpen, everSessions, onNavigate, picked = null, grouped = false, onGroup }) {
  const wide = useMediaQuery(useTheme().breakpoints.up(DETAIL_COLUMN_FROM), { noSsr: true });
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const { data, error, retry } = useLiveJson(windowReady(cal, rosterStatus) ? `/pages?ws=${ws}&from=${from}&to=${to}` : null);
  const selected = wide ? shownPage(data, picked) : null;
  // The by-type table reads /page-types-report only once it is asked for.
  const typed = useLiveJson(grouped && windowReady(cal, rosterStatus) ? `/page-types-report?ws=${ws}&from=${from}&to=${to}` : null);
  // Grouped, the by-type table needs the width: no Page detail column until the switch is off.
  const detail = selected && !grouped ? (
    <PageDetail inline ws={ws} cal={cal} rangeKey={rangeKey} custom={custom} rosterStatus={rosterStatus} path={selected}
      onNavigate={onNavigate} onRangeChange={onRangeChange} onOpen={onOpen} />
  ) : null;
  return (
    <PagesView data={data ?? null} error={Boolean(error)} onRetry={retry} from={from} to={to} rangeKey={rangeKey}
      onRangeChange={onRangeChange} siteType={siteType} onOpen={onOpen} everSessions={everSessions} onNavigate={onNavigate}
      selected={selected} detail={detail} grouped={grouped} onGroup={onGroup}
      byType={grouped ? <PathsByType report={{ data: typed.data ?? null, error: Boolean(typed.error), retry: typed.retry }} onNavigate={onNavigate} /> : null} />
  );
}

PagesTab.propTypes = {
  cal: PropTypes.object.isRequired,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  everSessions: PropTypes.number,
  onNavigate: PropTypes.func,
  onOpen: PropTypes.func.isRequired,
  onRangeChange: PropTypes.func,
  grouped: PropTypes.bool,
  onGroup: PropTypes.func,
  picked: PropTypes.string,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  siteType: PropTypes.string,
  ws: PropTypes.string,
};
