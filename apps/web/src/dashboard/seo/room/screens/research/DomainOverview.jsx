import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import { LineChart } from '@mui/x-charts/LineChart';
import { ContentCard, Pill, RoomHeader, RoomSkeleton, StatStrip, StateCard } from '../../kit';
import { VIEW_TIPS } from '../../tips';
import { INTENT_WORDS, difficultyTone, fmtDate, fmtNum, fmtVol, pathOf } from '../../format';
import { useRoomRead } from '../../api';
import { DEFAULT_LOCATION_CODE, getLanguageCode, getLocationLabel } from '../../../locations';
import { CountrySelect, LocalTable, PressButton, ResearchWaiting, SpendNote, press, refuse, useWaiting } from './shared';
import { SEO_RESEARCH as RW, SEO_ROOM as W } from '../../../../../../../../packages/db/src/owner-words';
import { comparisonRows, monthsOfHistory, trendChartProps, trendMonths } from './domainTrend';


// CVL-482 3.6: the "Competitors" tab is gone: a lookup carries no competitors, so it only ever said so (DEAD).
export const DOMAIN_TABS = [
  { value: 'keywords', label: 'Top keywords' },
  { value: 'pages', label: 'Top pages' },
];

/** The header figures out of a stored lookup's `metrics` block (null, never 0, when absent). */
export function domainFigures(lookup) {
  const o = lookup?.metrics?.organic ?? null;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const top3 = o && (n(o.pos_1) != null || n(o.pos_2_3) != null) ? (n(o.pos_1) ?? 0) + (n(o.pos_2_3) ?? 0) : null;
  return { keywords: n(o?.count) ?? n(lookup?.totalCount), traffic: n(o?.etv), top3 };
}

/** Top pages: the stored rows grouped by page, with their estimated traffic summed. */
export function topPages(keywords) {
  const by = new Map();
  for (const k of keywords ?? []) {
    if (!k?.url) continue;
    const p = by.get(k.url) ?? { url: k.url, keywords: 0, traffic: 0, anyTraffic: false };
    p.keywords += 1;
    if (typeof k.traffic === 'number') { p.traffic += k.traffic; p.anyTraffic = true; }
    by.set(k.url, p);
  }
  return [...by.values()].sort((a, b) => b.traffic - a.traffic || b.keywords - a.keywords);
}

/** Domain overview (PRD §11): one lookup per press; stored lookups re-read free. */
export default function DomainOverview({ ws, tab, room, tick, refresh, setParams, toast }) {
  const list = useRoomRead('domain', ws, {}, tick);
  const lookups = list.data?.lookups ?? [];
  // CVL-482 3.6: Past lookups — any stored lookup, re-read free (they were unreachable but the newest).
  const [picked, setPicked] = React.useState(null);
  const latestId = (picked && lookups.some((l) => l.id === picked) ? picked : null) ?? lookups[0]?.id ?? null;
  const one = useRoomRead(latestId ? 'domain' : null, ws, { id: latestId }, tick);
  const lookup = one.data?.lookup ?? null;
  const primary = room?.markets?.find((m) => m.primary) ?? room?.markets?.[0];
  const [domain, setDomain] = React.useState('');
  const [country, setCountry] = React.useState(Number(primary?.locationCode) || DEFAULT_LOCATION_CODE);
  const [waiting, wrap] = useWaiting();
  const active = DOMAIN_TABS.some((t) => t.value === tab) ? tab : 'keywords';

  const lookUp = () => {
    const d = domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    if (!d) return false;
    return wrap(fill(RW.waitLookup, { domain: d }), async () => {
      const r = await press('domain-overview', ws, { domain: d, location_code: country, language_code: getLanguageCode(country), trend: true });
      // Looked up a moment ago: nothing was bought again, and the stored one is shown.
      if (r.body?.status === 'already_looked_up' && r.body.id) { setPicked(r.body.id); refresh(); }
      if (!r.ok) return refuse(`look up ${d}`, r);
      setPicked(null);
      toast(`${d} looked up.`);
      refresh();
      return true;
    })();
  };

  const f = domainFigures(lookup);
  const market = lookup ? getLocationLabel(lookup.locationCode) ?? String(lookup.locationCode) : '';
  const history = lookup?.metrics?.history ?? [];
  const measured = one.data?.measured ?? null;
  const kwColumns = [
    { key: 'keyword', label: 'Keyword', width: '32%', render: (r) => r.keyword, title: (r) => r.keyword },
    { key: 'position', label: 'Pos', align: 'right', phone: true, tip: 'Where the domain ranks for it.', render: (r) => r.position ?? '—' },
    { key: 'volume', label: 'Volume', align: 'right', phone: true, tip: 'Average searches a month.', render: (r) => fmtVol(r.volume) },
    { key: 'traffic', label: 'Traffic (estimated)', align: 'right', tip: 'Monthly visits the source estimates from this position. An estimate, not a count.', render: (r) => (r.traffic == null ? '—' : fmtNum(Math.round(r.traffic))) },
    { key: 'kd', label: W.howHard, align: 'right', tip: 'How hard the top results are to outrank, 0 to 100 (estimated).', render: (r) => (r.kd == null ? '—' : <Pill tone={difficultyTone(r.kd)}>{Math.round(r.kd)}</Pill>) },
    { key: 'intent', label: 'Intent', render: (r) => (r.intent ? <Pill>{INTENT_WORDS[r.intent] ?? r.intent}</Pill> : '—') },
    { key: 'url', label: 'Page', render: (r) => pathOf(r.url), title: (r) => r.url ?? '' },
  ];
  const pageColumns = [
    { key: 'url', label: 'Page', width: '55%', render: (r) => pathOf(r.url), title: (r) => r.url },
    { key: 'keywords', label: 'Keywords', align: 'right', phone: true, render: (r) => fmtNum(r.keywords) },
    { key: 'traffic', label: 'Traffic (estimated)', align: 'right', phone: true, tip: 'Summed from the stored keywords’ estimates.', render: (r) => (r.anyTraffic ? fmtNum(Math.round(r.traffic)) : '—') },
  ];

  return (
    <>
      <RoomHeader title="Domain overview" tip={VIEW_TIPS.domain} meta={lookup ? `${lookup.target} · ${getLocationLabel(lookup.locationCode) ?? lookup.locationCode} · looked up ${fmtDate(lookup.takenOn)}` : 'Look up any domain: what it ranks for and where its traffic comes from.'} />
      <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
        <Stack direction={{ xs: 'column', md: 'row' }} spacing={1.5} component="form" onSubmit={(e) => { e.preventDefault(); lookUp(); }}>
          <TextField size="small" label="Domain" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} sx={{ flexGrow: 1 }} />
          <CountrySelect value={country} onChange={setCountry} />
          <PressButton ws={ws} label="Look up" busyLabel="Looking up…" variant="contained" disabled={!domain.trim()} run={lookUp} />
        </Stack>
        <Box sx={{ mt: 1 }}><SpendNote ws={ws} /></Box>
        {lookups.length > 1 ? (
          <TextField select size="small" label={RW.pastLookups} value={latestId ?? ''} onChange={(e) => setPicked(e.target.value)} sx={{ mt: 1.5, minWidth: { xs: '100%', sm: 320 }, '& .MuiInputBase-root': { minHeight: { xs: 44, sm: 40 } } }}>
            {lookups.map((l) => <MenuItem key={l.id} value={l.id}>{`${l.target ?? l.domain} · ${getLocationLabel(l.locationCode) ?? l.locationCode ?? ''} · ${fmtDate(l.takenOn)}`}</MenuItem>)}
          </TextField>
        ) : null}
      </Card>
      <ResearchWaiting waiting={waiting} />
      {(list.loading && !list.data) || (latestId && one.loading && !one.data) ? <RoomSkeleton /> : null}
      {list.error || one.error ? <StateCard kind="failed" title={list.error ?? one.error} action={<Button variant="contained" size="small" onClick={refresh}>Retry</Button>} /> : null}
      {!list.loading && !latestId ? <StateCard kind="waiting" title="Enter a domain to get started" text="A lookup reads the searches the domain ranks for in the country you pick." /> : null}
      {lookup ? (
        <>
          <StatStrip tiles={[
            { label: 'Organic keywords', value: f.keywords == null ? '—' : fmtNum(f.keywords), caption: f.keywords == null ? 'Not in this lookup' : 'searches it ranks for' },
            { label: `Traffic (estimated, ${market})`, value: f.traffic == null ? '—' : fmtNum(Math.round(f.traffic)), caption: f.traffic == null ? 'Not in this lookup' : 'monthly visits, estimated by the source' },
            { label: 'Top 3', value: f.top3 == null ? '—' : fmtNum(f.top3), caption: f.top3 == null ? 'Not in this lookup' : 'searches in positions 1–3' },
          ]} />
          {history.length > 1 ? (
            <Card variant="outlined" sx={{ p: 2, mb: 2 }} role="img" aria-label={`Organic keywords per month, ${trendMonths(history).map((m) => `${m.label}: ${m.keywords ?? 'no data'}`).join(', ')}`}>
              <Typography sx={{ fontWeight: 600 }}>Trend (organic keywords, traffic estimated)</Typography>
              <LineChart height={220} {...trendChartProps(history)} />
              {monthsOfHistory(history) < 12 ? (
                <Typography variant="caption" sx={{ color: 'text.secondary' }}>The source has {monthsOfHistory(history)} {monthsOfHistory(history) === 1 ? 'month' : 'months'} of history. A gap in a line is a month with no figure, not zero.</Typography>
              ) : null}
            </Card>
          ) : <StateCard kind="nothing" title="No 12-month trend in this lookup" text="Lookups made from now on carry it; look the domain up again to see it." />}
          <MeasuredBeside rows={comparisonRows(history, measured)} own={measured?.own === true} error={measured?.error === true} market={market} />
          <ContentCard tabs={DOMAIN_TABS} tab={active} onTab={(t) => setParams({ tab: t })} label="Domain overview">
            {active === 'keywords' ? (
              (lookup.keywords ?? []).length ? <LocalTable caption="Top keywords" columns={kwColumns} rows={lookup.keywords} rowKey={(r) => `${r.keyword}|${r.url}`} />
                : <StateCard kind="nothing" title="No ranked searches came back for this domain" text="It may be new, or not ranking in this country." />
            ) : null}
            {active === 'pages' ? (
              topPages(lookup.keywords).length ? <LocalTable caption="Top pages" columns={pageColumns} rows={topPages(lookup.keywords)} rowKey="url" />
                : <StateCard kind="nothing" title="No pages in this lookup" text="The stored searches carry no page addresses." />
            ) : null}
          </ContentCard>
        </>
      ) : null}
    </>
  );
}
DomainOverview.propTypes = {
  ws: PropTypes.string.isRequired, tab: PropTypes.string, room: PropTypes.object, tick: PropTypes.number,
  refresh: PropTypes.func, setParams: PropTypes.func, toast: PropTypes.func,
};

const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);

const cell = (v) => (v == null ? '—' : fmtNum(Math.round(v)));

/** The site's own measured organic visits, beside the estimate, each with its evidence class and scope. */
function MeasuredBeside({ rows, own, market, error }) {
  if (error) {
    return <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>We couldn’t read your measured visits right now. The estimate above is unaffected.</Typography>;
  }
  if (!own) {
    return <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>Measured visits are shown for your own site only; this is another domain.</Typography>;
  }
  if (rows.length === 0 || rows.every((r) => r.gsc == null && r.sessions == null)) {
    return <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>No measured organic visits for these months yet. Search Console and our tracker are the two sources; neither has a figure here.</Typography>;
  }
  return (
    <Card variant="outlined" sx={{ p: 2, mb: 2, overflowX: 'auto' }}>
      <Typography sx={{ fontWeight: 600 }}>Your own organic visits, measured</Typography>
      <Table size="small" aria-label="Estimated and measured organic traffic by month">
        <TableHead>
          <TableRow>
            <TableCell>Month</TableCell>
            <TableCell align="right">Traffic (estimated, {market})</TableCell>
            <TableCell align="right">Search Console clicks (measured, all countries)</TableCell>
            <TableCell align="right">Organic visits, our tracker (measured, all countries)</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.key}>
              <TableCell>{r.label}</TableCell>
              <TableCell align="right">{cell(r.estimate)}</TableCell>
              <TableCell align="right">{cell(r.gsc)}</TableCell>
              <TableCell align="right">{cell(r.sessions)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
        They differ because the estimate is a model of one country’s searches, a click is not a visit, and the measured columns count every country. A dash means no figure for that month.
      </Typography>
    </Card>
  );
}
MeasuredBeside.propTypes = { rows: PropTypes.array.isRequired, own: PropTypes.bool, error: PropTypes.bool, market: PropTypes.string };
