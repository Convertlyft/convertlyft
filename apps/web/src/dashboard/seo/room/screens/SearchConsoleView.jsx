import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { LineChart } from '@mui/x-charts/LineChart';
import { RoomHeader, RoomSkeleton, RoomTable, StateCard } from '../kit';
import { useRoomRead } from '../api';
import { fmtDate } from '../format';
import { GSC_WAITING, GSC_WORDS, gscState } from '../gsc-state';
import { gscWaitingLine } from '../first-run';
import { SEARCH, SEO_OVERVIEW as OV } from '../../../../../../../packages/db/src/owner-words';

/**
 * CVL-388 S25 (owner no-loss rule): the Overview's old "Search Console" tab, one press from the Overview's Google
 * tile — clicks and impressions by day against the 28 days before (with the table alternative) and the top
 * Search Console queries with CTR and Search Console's own 28-day average position. As master had it.
 */
export default function SearchConsoleView({ ws, tick, refresh, onBack }) {
  const dash = useRoomRead('dashboard', ws, {}, tick);
  const conn = useRoomRead('connections', ws, {}, tick);
  const flow = useRoomRead('flow', ws, {}, tick); // CVL-532: when Search Console is next read
  const queries = useRoomRead('keywords', ws, { room: 1, source: 'gsc', sort: 'gsc' }, tick);
  const d = dash.data;
  const cur = d?.gscSeries?.current ?? [];
  const prev = d?.gscSeries?.previous ?? [];
  const gsc = gscState(conn.data?.connections, d?.tiles?.gscClicks != null, Boolean(conn.error));
  const words = GSC_WORDS[gsc] ?? {};
  const connect = words.button ? <Button variant="contained" href={`#/channels?ws=${encodeURIComponent(ws)}&connect=google_search_console`}>{words.button}</Button> : null;
  const header = <RoomHeader back={{ label: OV.backToOverview, onClick: onBack }} title="Search Console" />;
  if (!d && dash.loading) return <>{header}<RoomSkeleton /></>;
  if (cur.length === 0) {
    if (gsc === 'unknown') return <>{header}<RoomSkeleton /></>;
    const card = {
      failed: { kind: 'failed', title: 'Search Console’s connection status did not load.', action: <Button variant="contained" onClick={refresh}>Retry</Button> },
      waiting: { kind: 'waiting', title: `${GSC_WAITING}.`, text: ['Clicks and queries appear here once Google sends its first day.', gscWaitingLine(flow.data?.gscNextCheckAt)].filter(Boolean).join(' ') },
      'no-property': { kind: 'waiting', title: 'Search Console is connected, but no property is chosen.', text: 'Nothing is read from Google until one is.', action: connect },
      reconnect: { kind: 'waiting', title: 'Search Console needs reconnecting.', text: 'Clicks and queries appear here again once it is.', action: connect },
    }[gsc] ?? { kind: 'waiting', title: 'Search Console is not connected.', text: 'Clicks and queries appear here once it is.', action: connect };
    return <>{header}<StateCard {...card} /></>;
  }
  return (
    <>
      {header}
      <Box data-seo="search-console">
        {/* CVL-580 L4 review: on a phone the chart's date labels spill below its 240px; 40px under it keeps them off the fold. */}
        <Box sx={{ height: 240, mb: { xs: 5, sm: 0 } }} role="img" aria-label={`Search Console clicks, ${fmtDate(cur[0]?.day)} to ${fmtDate(cur.at(-1)?.day)}`}>
          <LineChart height={240} xAxis={[{ scaleType: 'point', data: cur.map((r) => fmtDate(r.day)) }]}
            series={[
              { data: cur.map((r) => r.clicks), label: 'Clicks', showMark: false },
              { data: prev.slice(-cur.length).map((r) => r.clicks), label: 'Clicks, previous 28 days', showMark: false },
              { data: cur.map((r) => r.impressions), label: SEARCH.impressions, showMark: false, yAxisId: 'imp' },
            ]}
            yAxis={[{ id: 'left' }, { id: 'imp', position: 'right' }]} />
        </Box>
        <Box component="details" sx={{ my: 1, '& summary': { cursor: 'pointer', minHeight: 24 } }}>
          <summary>Show these figures as a table</summary>
          <RoomTable caption="Search Console by day" rowKey="day" rows={cur}
            columns={[{ key: 'day', label: 'Day', render: (r) => fmtDate(r.day) }, { key: 'clicks', label: 'Clicks', align: 'right' }, { key: 'impressions', label: SEARCH.impressions, align: 'right' }]} />
        </Box>
        <Typography component="h2" sx={{ fontWeight: 600, mt: 2, mb: 1 }}>Top queries</Typography>
        {!queries.loading && (queries.data?.rows ?? []).length === 0 ? (
          <StateCard kind="waiting" title="No Search Console queries stored yet" text="The searches people used arrive with the daily Search Console capture, and then show here and on Keywords." />
        ) : <RoomTable caption="Top Search Console queries" rowKey="keyword" rows={queries.data?.rows ?? []} loading={queries.loading}
          columns={[
            { key: 'keyword', label: 'Query' },
            { key: 'gscClicks', label: 'Clicks', align: 'right', phone: true },
            { key: 'gscImpressions', label: SEARCH.impressions, align: 'right', phone: true },
            { key: 'ctr', label: SEARCH.ctr, align: 'right', render: (r) => (r.gscImpressions ? `${Math.round((r.gscClicks / r.gscImpressions) * 1000) / 10}%` : '—') },
            { key: 'gscAvgPosition', label: 'Avg. position (Search Console, 28d)', align: 'right', phone: true, tip: 'Search Console’s average across every search and device over 28 days — not a tracked rank.' },
          ]} />}
      </Box>
    </>
  );
}
SearchConsoleView.propTypes = { ws: PropTypes.string.isRequired, tick: PropTypes.number, refresh: PropTypes.func, onBack: PropTypes.func.isRequired };
