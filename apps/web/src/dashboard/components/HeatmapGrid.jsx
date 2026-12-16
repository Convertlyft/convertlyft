import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Grid from '@mui/material/Grid';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import EmptyState from '../internals/components/EmptyState';
import { useLiveJson } from '../internals/useLiveJson';
import { windowReady } from '../internals/data/calendar';
import { formatRoute } from '../internals/route';
import { DEVICE, deviceFor, evidenceTooSlowLine, footLine, hasPhoto, headLine, listTooSlowLine, mapTooSlowLine, photoLine, reachLine, sinceTapLine, tapLine, viewOf } from '../internals/heatmapPage';
import HeatmapStart from './heatmap/HeatmapStart';
import HeatmapControls from './heatmap/HeatmapControls';
import HeatmapMap from './heatmap/HeatmapMap';
import HeatmapReach from './heatmap/HeatmapReach';
import HeatmapElements from './heatmap/HeatmapElements';
import ClickMap, { ClickMapHold } from './heatmap/ClickMap';
import TooSlowCard from './TooSlowCard';
import HeatCompare from './heatmap/HeatCompare';

/**
 * HEATMAPS, REDESIGNED (app audit 2026-09-30, 04-understand/heatmaps). One job:
 * for one page on one device, how far down visits got, what was tapped or
 * clicked, and where the finger or mouse moved, drawn over a dated photo, so a
 * finding about that page can be checked against numbers found again here.
 *
 * Three reads, each once per date window (made once the site's first day is
 * known, calendar.js windowReady): GET /heatmap-list (the busiest pages by
 * visits), /heatmap-evidence (one page's reach and taps, both devices) and
 * /heatmap (the photo row and the movement cloud). When the range changes,
 * what is on screen stays until the new answer lands. The page, device and
 * view live in the URL (?path=&device=&view=), so Reload, Back and a shared
 * link reopen the same map. Arriving with no page shows the busiest pages.
 */

/** One read, keeping the last answer for the same `keep` key on screen while a new one loads. */
function useKeptJson(url, keep) {
  const { data, error, retry } = useLiveJson(url);
  const [kept, setKept] = React.useState(null);
  React.useEffect(() => {
    if (data) setKept({ keep, data });
  }, [data, keep]);
  return { data: data ?? (kept?.keep === keep ? kept.data : null), fresh: data, error, retry };
}

function Failed({ onRetry }) {
  return (
    <Card variant="outlined" sx={{ mt: 2, p: 2 }}>
      <Typography variant="body2">We couldn’t load this page’s numbers just now. Nothing you did caused it, and nothing was changed.</Typography>
      <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>
        Try again
      </Button>
    </Card>
  );
}
Failed.propTypes = { onRetry: PropTypes.func };

function SummaryLoading() {
  return (
    <Box role="status" aria-busy="true" aria-label="Loading the page’s numbers" sx={{ mt: 2 }}>
      <Skeleton variant="rounded" width="70%" height={22} />
      <Skeleton variant="rounded" width="50%" height={16} sx={{ mt: 1 }} />
    </Box>
  );
}

export default function HeatmapGrid({ ws, wsName, cal, rangeKey, custom, params, onNavigate, onRangeChange, rosterStatus, workspaces }) {
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const ready = windowReady(cal, rosterStatus);
  const path = params?.path || null;
  const view = viewOf(params?.view);
  // CVL-388: a to-do that nothing people follow is a way to act opens here with the ways to act outlined.
  const actions = params?.show === 'actions';
  const asked = DEVICE[params?.device] ? params.device : null;
  const [focus, setFocus] = React.useState(-1);
  React.useEffect(() => setFocus(-1), [path, asked]);

  // Search runs on the server, over every page with visits (debounced).
  const [typed, setTyped] = React.useState('');
  const [q, setQ] = React.useState('');
  React.useEffect(() => {
    const t = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const list = useKeptJson(ready ? `/heatmap-list?ws=${ws}&from=${from}&to=${to}${q ? `&q=${encodeURIComponent(q)}` : ''}` : null, ws);
  const enc = path ? encodeURIComponent(path) : '';
  const ev = useKeptJson(ready && path ? `/heatmap-evidence?ws=${ws}&path=${enc}&from=${from}&to=${to}` : null, `${ws}|${path}`);
  // Owner bug 10-19: when the click map's clicks start after the range (since), the tap sentence is read over the
  // same days, so the summary and the map on one screen never count different windows.
  const [clickSince, setClickSince] = React.useState(null);
  React.useEffect(() => setClickSince(null), [ws, path]);
  const tapsFrom = clickSince && clickSince > from ? clickSince : null;
  const evTaps = useKeptJson(ready && path && tapsFrom ? `/heatmap-evidence?ws=${ws}&path=${enc}&from=${tapsFrom}&to=${to}` : null, `${ws}|${path}|${tapsFrom}`);
  // The device: the one asked for when it has visits, else the busier one.
  const evRow = ev.data ? { phone: ev.data.phone?.reach?.opened ?? 0, computer: ev.data.computer?.reach?.opened ?? 0 } : null;
  const device = evRow ? deviceFor(evRow, asked) : asked;
  const d = DEVICE[device] ?? DEVICE.mobile;
  const map = useKeptJson(ready && path && device ? `/heatmap?ws=${ws}&path=${enc}&device=${device}&from=${from}&to=${to}` : null, `${ws}|${path}|${device}`);
  // CVL-473: a read refused for time ({refused}) is said by a TooSlowCard, never handed on as an answer with no pages or points.
  const listData = list.data?.refused ? null : list.data;
  const mapData = map.data?.refused ? null : map.data;
  // The photo's image failing to load (GET /screenshot) is known here, not only in the map:
  // the line above the map and the reach rows must not point at a photo that is not there.
  const [shotFailed, setShotFailed] = React.useState(false);
  // F7: two maps side by side instead of one.
  const [compare, setCompare] = React.useState(false);
  React.useEffect(() => setShotFailed(false), [map.data]);

  // A row's link keeps the range on screen; a plain click navigates in place.
  const hrefFor = (p, dev) => formatRoute({ page: 'heatmaps', ws, rangeKey, fromIso: from, toIso: to, params: { path: p, device: dev } }, {});
  const go = (next) => onNavigate?.('heatmaps', {
    path: next.path ?? path ?? undefined,
    device: next.device ?? undefined,
    view: next.view && next.view !== 'reach' ? next.view : undefined,
    // The outlines stay while the same page is open on another device or view.
    show: actions && (next.path ?? path) === path ? 'actions' : undefined,
  });

  const site = (workspaces ?? []).find((w) => w.id === ws);
  let body;
  if (!path) {
    if (listData && Number(listData.pagesTotal) === 0 && !q) {
      const never = site && Number(site.sessions) === 0;
      body = (
        <Box sx={{ my: 4 }}>
          <EmptyState
            align="start"
            action={never && onNavigate ? <Button size="small" variant="outlined" onClick={() => onNavigate('install')}>Open Install</Button> : null}
          >
            <Typography variant="body2">
              {never
                ? 'No visits recorded yet, so there is no page to show. Install shows whether the snippet is on your site.'
                : 'No visits in these dates, so there is no page to show. A longer range may have some.'}
            </Typography>
          </EmptyState>
        </Box>
      );
    } else if (!list.data && list.error) {
      body = <Failed onRetry={list.retry} />;
    } else if (list.data?.refused) {
      body = <TooSlowCard line={listTooSlowLine(from, to)} read={list.data} rangeKey={rangeKey} onRangeChange={onRangeChange} sx={{ mt: 2 }} />;
    } else {
      body = <HeatmapStart list={listData} from={from} to={to} typed={typed} onType={setTyped} hrefFor={hrefFor} onOpen={(p, dev) => go({ path: p, device: dev })} />;
    }
  } else if (!ev.data && ev.error) {
    body = <Failed onRetry={ev.retry} />;
  } else if (ev.data?.refused) {
    // QA-097: an honest refusal for time, never "couldn't load"; its way out is yesterday, as the other rooms', page kept.
    body = <TooSlowCard line={evidenceTooSlowLine(from, to)} read={ev.data} rangeKey={rangeKey} onRangeChange={onRangeChange} sx={{ mt: 2 }} />;
  } else {
    const reach = ev.data?.[d.key]?.reach ?? { opened: 0, noDepth: 0, reached: [] };
    const taps = ev.data?.[d.key]?.taps ?? { totals: {}, elements: [] };
    const shot = mapData?.screenshot ?? null;
    // F4: the movement map is a desktop view — a finger only touches down, so phone "movement" is taps.
    body = (
      <>
        <HeatmapControls
          list={listData}
          path={path}
          device={ev.data ? device : null}
          counts={evRow}
          typed={typed}
          onType={setTyped}
          onChoose={(next) => go({ path: next.path, device: deviceFor(next.row, device), view })}
          onDevice={(dev) => go({ device: dev, view })}
        />
        {ev.data ? (
          <Box sx={{ mt: 2 }}>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{reachLine(reach, d)}</Typography>
            <Typography variant="body2" sx={{ mt: 0.5 }}>
              {tapsFrom
                ? (evTaps.data && !evTaps.data.refused
                  ? sinceTapLine(tapLine(evTaps.data[d.key]?.reach, evTaps.data[d.key]?.taps, d), tapsFrom)
                  // Pane 5 (#1056): a refused read of the map's days says so, and a failed one offers a retry, never a blank line.
                  : evTaps.data?.refused ? (evTaps.data.line ?? evidenceTooSlowLine(tapsFrom, to))
                    : evTaps.error ? (
                      <>
                        We couldn’t load the {d.noun} numbers for these days just now.{' '}
                        <Button size="small" variant="text" onClick={evTaps.retry} sx={{ p: 0, minWidth: 0, verticalAlign: 'baseline' }}>Try again</Button>
                      </>
                    // CVL-517: while the map's days load, the range's sentence stays (a blank line jumped the page).
                    ) : tapLine(reach, taps, d))
                : tapLine(reach, taps, d)}
            </Typography>
            {mapData && (
              <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.75 }}>
                {photoLine(shot, d, shotFailed)}
              </Typography>
            )}
          </Box>
        ) : (
          <SummaryLoading />
        )}
        {/* F3: clicks drawn on a kept recording of the page; the photo map below is the fallback. */}
        {ev.data ? (
          <Box sx={{ mt: 2 }}>
            <Button size="small" variant={compare ? 'contained' : 'outlined'} onClick={() => setCompare(!compare)}>
              {compare ? 'Back to one map' : 'Compare side by side'}
            </Button>
          </Box>
        ) : null}
        {/* CVL-517: the map's space is held while the evidence loads, so the photo map below does not jump down. */}
        {!ev.data ? <ClickMapHold /> : null}
        {ev.data && !compare ? <ClickMap ws={ws} path={path} device={device} from={from} to={to} reach={reach} onSince={setClickSince} actions={actions} /> : null}
        {ev.data && compare ? <HeatCompare ws={ws} path={path} device={device} from={from} to={to} /> : null}
        {/* OBS-21, kept: the numbers sit beside the map from `md` (900px). Below
            it they come first, before the long photo. */}
        <Grid container spacing={2} columns={12} sx={{ mt: 2 }}>
          <Grid size={{ xs: 12, md: 8 }} sx={{ order: { xs: 2, md: 1 } }}>
            {map.data?.refused ? (
              <TooSlowCard line={mapTooSlowLine(from, to)} read={map.data} rangeKey={rangeKey} onRangeChange={onRangeChange} />
            ) : (
              <HeatmapMap
                ws={ws}
                path={path}
                device={device}
                d={d}
                data={mapData}
                error={!map.data && map.error}
                onRetry={map.retry}
                reach={ev.data ? reach : null}
                view={view === 'move' && device === 'desktop' ? 'move' : 'reach'}
                onView={(v) => go({ device, view: v })}
                focus={focus}
                failed={shotFailed}
                onFail={() => setShotFailed(true)}
              />
            )}
          </Grid>
          <Grid size={{ xs: 12, md: 4 }} sx={{ order: { xs: 1, md: 2 } }}>
            <HeatmapReach reach={ev.data ? reach : null} d={d} photo={hasPhoto(shot) && !shotFailed} focus={focus} onRow={(i) => {
              setFocus(i);
              if (view === 'move') go({ device, view: 'reach' });
            }} />
            <HeatmapElements
              d={d}
              reach={reach}
              taps={ev.data ? taps : null}
              data={mapData}
              tab={view === 'move' && device === 'desktop' ? 'move' : 'taps'}
              onTab={(t) => go({ device, view: t })}
              onFriction={onNavigate ? () => onNavigate('friction') : null}
            />
          </Grid>
        </Grid>
      </>
    );
  }

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.25, overflowWrap: 'anywhere' }}>
        Heatmaps — {wsName}
      </Typography>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>
        {headLine(from, to)}
      </Typography>
      {body}
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', maxWidth: 760, mt: 3 }}>
        {footLine(!path)}
      </Typography>
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

HeatmapGrid.propTypes = {
  cal: PropTypes.object,
  custom: PropTypes.object,
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  onRangeChange: PropTypes.func,
  rosterStatus: PropTypes.string,
  workspaces: PropTypes.array,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
