import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import EmptyState from '../internals/components/EmptyState';
import { LiveState } from '../internals/useLiveJson';
import { useSeoJson } from './seoApi';
import { siteCaption } from './labels';
import { useDoorPage } from './expert-door';
import { pagerNext, pagerPrev, pagerStart, rangeText, refusalLine } from './expert-rows';
import { compareQuery, compareTable, crawlName, listTitles, scoreBreak } from './crawl-compare';
import { auditRunShown } from './room/screens/audit/run-shown';
import SeoAuditHeader from './SeoAuditHeader';
import SeoChangeAlerts from './SeoChangeAlerts';
import SeoPastCrawls from './SeoPastCrawls';
import SeoRunSummaries from './SeoRunSummaries';
import { runScoreText } from './score-view';
import TableScroll from '../components/TableScroll';
import { PIN_FIRST } from './phone-table';
import { RoomTable } from './room/kit';

/**
 * S23 — PAGES › CRAWL HISTORY: TWO CRAWLS OF THE SAME SITE, SIDE BY SIDE.
 *
 * Each crawl's own figures in its own column — the pages each finding was on,
 * the pages read, the score — and nothing computed between them. Open a
 * finding and the crawler lists, a page at a time, the pages it is no longer
 * detected on and the pages it is newly detected on, under S27's rule: both
 * crawls read the page, and the check answered on both. crawl-compare.js
 * says what may be said; seo-audit-compare.mjs is the door.
 *
 * R3 — THE WHOLE HISTORY OF THE SITE'S CRAWLS, in one view under the area
 * header: S27's change alerts for the newest crawl (the list lives here; the
 * Overview carries only a line), the side-by-side compare, and every past
 * crawl with its own score (moved here from Findings).
 */

/** One finding's pages that changed in one direction, a page of them at a time. */
export function ChangeList({ ws, run, against, issue, change, title }) {
  const [pager, setPager] = React.useState(pagerStart);
  const query = compareQuery({ ws, run, against, issue, change, after: pager.cursors[pager.index] }).toString();
  const read = useDoorPage('/seo/audit/compare', query);
  const rows = Array.isArray(read.page?.rows) ? read.page.rows : [];
  return (
    <Box component="section" aria-label={title}>
      <Typography variant="subtitle2" component="h4">{title}</Typography>
      {read.state === 'refused' ? (
        <Alert severity="warning" sx={{ mt: 1 }}>{refusalLine(read.status, read.body)}</Alert>
      ) : read.state === 'loading' ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>Asking the crawler.</Typography>
      ) : rows.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>No page, under the rule above.</Typography>
      ) : (
        <Box sx={{ mt: 1 }}><TableScroll label={title}>
          <Table size="small" aria-label={title} sx={PIN_FIRST}>
            <TableHead>
              <TableRow><TableCell>Address</TableCell><TableCell>What the crawler found where it was detected</TableCell></TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.rowSeq ?? r.url}>
                  <TableCell sx={{ overflowWrap: 'anywhere', maxWidth: 420 }}>{r.url}</TableCell>
                  <TableCell sx={{ overflowWrap: 'anywhere', maxWidth: 420 }}>{r.evidence ?? 'no value kept'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll></Box>
      )}
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', justifyContent: 'flex-end', mt: 1, flexWrap: 'wrap', rowGap: 1 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }} aria-live="polite">
          {read.state === 'ready' && rows.length > 0 ? rangeText(pager, rows.length, Number(read.page?.total)) : ''}
        </Typography>
        <Button size="small" variant="outlined" disabled={pager.index === 0} onClick={() => setPager(pagerPrev)} sx={{ minHeight: 44 }}>Previous</Button>
        <Button size="small" variant="outlined" disabled={read.state !== 'ready' || !read.page?.next} sx={{ minHeight: 44 }} onClick={() => setPager((p) => pagerNext(p, read.page?.next))}>
          Next
        </Button>
      </Stack>
    </Box>
  );
}
ChangeList.propTypes = {
  ws: PropTypes.string.isRequired,
  run: PropTypes.string.isRequired,
  against: PropTypes.string.isRequired,
  issue: PropTypes.string.isRequired,
  change: PropTypes.oneOf(['gone', 'new']).isRequired,
  title: PropTypes.string.isRequired,
};

/** The pair, once the door has said it may be compared. Exported for its tests. */
export function ComparedPair({ ws, pair }) {
  const [open, setOpen] = React.useState(null);
  const { earlier, later } = pair;
  const { rows, withheld } = compareTable(earlier, later);
  const scoresApart = scoreBreak(earlier, later);
  const titles = listTitles(earlier, later);
  const a = crawlName(earlier, later);
  const b = crawlName(later, earlier);
  const measured = (v) => (v == null ? 'not recorded' : Number(v).toLocaleString('en-US'));
  return (
    <Stack spacing={2}>
      {/* CVL-482 3.5: the room's table — on a phone each finding is a card with both crawls' figures, never a 226 px box
          scrolled sideways with two of its four columns showing. */}
      <RoomTable caption="Two crawls side by side" sort={null} rowKey="id"
        rows={[
          { id: 'documents', title: 'Pages read', earlier: measured(earlier.documents), later: measured(later.documents), finding: false },
          { id: 'score', title: 'Score', earlier: runScoreText(earlier.score) ?? 'not scored', later: runScoreText(later.score) ?? 'not scored', finding: false },
          ...rows.map((r) => ({ ...r, finding: true })),
        ]}
        columns={[
          { key: 'title', label: 'To-do' },
          { key: 'earlier', label: `Pages, ${a}`, phone: true },
          { key: 'later', label: `Pages, ${b}`, phone: true },
          { key: 'pages', label: 'Pages that changed', phone: true, render: (r) => { return r.finding ? (
            <Link component="button" type="button" aria-expanded={open === r.id} onClick={(e) => { e.stopPropagation(); setOpen(open === r.id ? null : r.id); }}>
              {open === r.id ? 'Hide pages' : 'Which pages'}
            </Link>
          ) : ''; } },
        ]}
      />
      {scoresApart.length > 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          {scoresApart.length === 1 && scoresApart[0] === 'scored with updated checks' && /\d{4}-\d{2}-\d{2}/.test(a)
            ? `Scored with updated checks; not comparable with your scan of ${a.match(/\d{4}-\d{2}-\d{2}/)[0]}.`
            : `The two scores were worked out differently, so each stands on its own: ${scoresApart.join('; ')}.`}
        </Typography>
      ) : null}
      {withheld > 0 ? (
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          {`${withheld} more issue type${withheld === 1 ? ' is' : 's are'} not compared: not proven on both crawls yet.`}
        </Typography>
      ) : null}
      {open ? (
        <Card variant="outlined">
          <CardContent>
            <Stack spacing={2}>
              <Typography variant="subtitle1" component="h3">{rows.find((r) => r.id === open)?.title}</Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                A page is listed only when both crawls read it and the check answered on both.
              </Typography>
              <ChangeList key={`${open}-gone`} ws={ws} run={later.id} against={earlier.id} issue={open} change="gone" title={titles.gone} />
              <ChangeList key={`${open}-new`} ws={ws} run={later.id} against={earlier.id} issue={open} change="new" title={titles.new} />
            </Stack>
          </CardContent>
        </Card>
      ) : null}
    </Stack>
  );
}
ComparedPair.propTypes = { ws: PropTypes.string.isRequired, pair: PropTypes.object.isRequired };

function PickAndCompare({ ws, runs }) {
  // CVL-388 S3 (pp972): by default two FULL crawls; a re-check of listed pages is a choice, marked as one.
  const fulls = runs.filter((r) => r.source !== 'list');
  const [later, setLater] = React.useState((fulls.length >= 2 ? fulls[0] : runs[0]).id);
  const [earlier, setEarlier] = React.useState((fulls.length >= 2 ? fulls[1] : runs[1]).id);
  const query = later !== earlier ? compareQuery({ ws, run: later, against: earlier }).toString() : null;
  const read = useDoorPage('/seo/audit/compare', query);
  const option = (r) => <MenuItem key={r.id} value={r.id}>{`${siteCaption(r.startedAt)}${runScoreText(r.score) ? ` · ${runScoreText(r.score)}` : ''}${r.source === 'list' ? ' · re-check of listed pages' : ''}`}</MenuItem>;
  return (
    <Card variant="outlined">
      <CardContent>
        <Stack spacing={2}>
          <Box>
            <Typography variant="h6" component="h2">Compare two crawls</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
              Each crawl’s own figures, side by side. Nothing is worked out between them.
            </Typography>
          </Box>
          <Stack direction="row" spacing={1.5} useFlexGap sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
            <TextField select size="small" label="One crawl" value={earlier} sx={{ minWidth: 240 }} onChange={(e) => setEarlier(e.target.value)}>
              {runs.map(option)}
            </TextField>
            <TextField select size="small" label="The other crawl" value={later} sx={{ minWidth: 240 }} onChange={(e) => setLater(e.target.value)}>
              {runs.map(option)}
            </TextField>
          </Stack>
          {query === null ? (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>Pick two different crawls.</Typography>
          ) : read.state === 'loading' ? (
            <Typography variant="body2" sx={{ color: 'text.secondary' }}>Asking the crawler whether these two can be compared.</Typography>
          ) : read.state === 'refused' ? (
            <Alert severity="warning">
              {refusalLine(read.status, read.body)}
              {typeof read.body?.crawler === 'string' ? (
                <Typography variant="caption" component="div" sx={{ mt: 0.5 }}>{`The crawler says: ${read.body.crawler}`}</Typography>
              ) : null}
            </Alert>
          ) : (
            <ComparedPair key={query} ws={ws} pair={read.page} />
          )}
        </Stack>
      </CardContent>
    </Card>
  );
}
PickAndCompare.propTypes = { ws: PropTypes.string.isRequired, runs: PropTypes.array.isRequired };

export default function SeoCrawlCompare({ ws, tick }) {
  const { data, error } = useSeoJson('audit', ws, tick);
  if (error || !data) return <LiveState error={error} loading={!data} what="the crawls to compare" shape="section" />;
  const { shown: run } = auditRunShown(data); // CVL-388 S3: the latest full crawl
  const done = (Array.isArray(data.runs) ? data.runs : []).filter((r) => r?.status === 'done');
  return (
    <Stack spacing={2}>
      <SeoAuditHeader ws={ws} run={run ?? null} latest={data.latest ?? null} siteUrl={data.siteUrl ?? null} />
      {/* S27 — what changed on the newest crawl, against the full crawl before it. */}
      <SeoChangeAlerts changes={data.changes ?? null} />
      {done.length < 2 ? (
        <EmptyState>
          {`Comparing needs two finished crawls of this site, and it has ${done.length === 0 ? 'none' : 'one'} so far.`}
        </EmptyState>
      ) : (
        <PickAndCompare ws={ws} runs={done} />
      )}
      <SeoPastCrawls runs={data.runs} />
      {/* CVL-461 S41: each scan's counts, kept past retention (seo_run_summaries; off, nothing). */}
      <SeoRunSummaries ws={ws} tick={tick} />
    </Stack>
  );
}
SeoCrawlCompare.propTypes = { ws: PropTypes.string.isRequired, tick: PropTypes.number };
