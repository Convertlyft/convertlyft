import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Grid from '@mui/material/Grid';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { useLiveJson } from '../../internals/useLiveJson';
import { MAP_MODES, actionRow, actionsLine, clickFrameKey, clickStatus, fewTapsLine, heatClickUrl, hoverLine, isCurrentReady, listRows, mapHeading, missingLine, readyStep, scrollStatus, snapshotOutcome, summarize } from '../../internals/heat-click';
import { DEVICE } from '../../internals/heatmapPage';
import { visitsHref } from '../../internals/replay-inbox';

/**
 * F3 (SPEED-SCALE-BUILD): the click map. The page is rebuilt from a kept recording of it on this
 * device (inside the same player as replays: its own strict CSP, the page in a frame that runs no script), and
 * each click is drawn on the element it landed on, at its place on that element. Counts come from
 * the click rollup (F2). With no recording of the page yet, nothing shows here and the photo map
 * below stays the view.
 *
 * `actions` (CVL-388, cro.cold-cta's Show me): the to-do is that nothing people follow is a way to act, so the
 * page's ways to act are outlined and the map shows even when nothing on the page was clicked.
 */
export default function ClickMap({ ws, path, device, from, to, reach, segment, compact, onSince, actions = false }) {
  // F4: the map type; Scroll reads the same snapshots (from the clicks read) and draws the reach.
  const [mode, setMode] = React.useState('click');
  const { data, error } = useLiveJson(heatClickUrl({ ws, path, device, from, to, kind: mode === 'scroll' ? 'click' : mode, segment }));
  // CVL-517: whether this page's read has landed once (the map's space is held until then).
  const landed = React.useRef(false);
  if (data) landed.current = true;
  const [hover, setHover] = React.useState(null);
  // Owner bug 10-19: the room's tap sentence counts the same window as this map (its first stored click day).
  const since = data?.since ?? null;
  React.useEffect(() => { onSince?.(since); }, [since, onSince]);
  // F8: the other device's read, for the summary across devices (one map only, not in compare).
  const otherDevice = device === 'mobile' ? 'desktop' : 'mobile';
  const { data: other } = useLiveJson(compact ? null : heatClickUrl({ ws, path, device: otherDevice, from, to }));
  // F5: the element words the player found on this snapshot, and a hidden element being looked for.
  const [labels, setLabels] = React.useState({});
  const [seek, setSeek] = React.useState(null);
  // The element last found that way: the snapshot stays stopped where it is visible (a menu open).
  const [shown, setShown] = React.useState(null);
  const stopAt = seek ?? shown;
  const snapshots = data?.snapshots ?? [];
  const [pick, setPick] = React.useState(0);
  // Owner bug 10-19, part 2: a snapshot whose page no longer holds most clicked elements draws a list, not a map. While
  // `auto`, each snapshot the player reports on is scored (elements found / clicked) and the map settles on the best;
  // a person choosing a snapshot (or looking for one element) takes over.
  const auto = React.useRef(true);
  const scores = React.useRef(new Map());
  // CVL-388: the auto search shows as a line, so a map that switches snapshot under the reader is explained.
  const [finding, setFinding] = React.useState(true);
  // CVL-517: each snapshot's /replay body, read once per page (the search draws the best one again from here).
  const bodies = React.useRef(new Map());
  // CVL-517: the snapshot the map shows; until the one picked has been drawn, the frame stays hidden (no flicker).
  const [drawn, setDrawn] = React.useState(null);
  React.useEffect(() => {
    setPick(0);
    setShown(null);
    setSeek(null);
    auto.current = true;
    setFinding(true);
    scores.current = new Map();
    bodies.current = new Map();
    setDrawn(null);
    setFound(null);
    setLabels({});
    setActionList(null);
  }, [ws, path, device]);
  const snap = snapshots[pick] ?? null;
  const [rec, setRec] = React.useState(null);
  const [found, setFound] = React.useState(null);
  const [actionList, setActionList] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const frame = React.useRef(null);
  // CVL-517: the frame that said it is alive; a snapshot is sent to it in place of mounting a new frame.
  const alive = React.useRef(null);
  // CVL-517 review: each draw sent to the frame is numbered; a report for an earlier one is ignored.
  const draws = React.useRef(0);

  React.useEffect(() => {
    let live = true;
    setFailed(false);
    if (!snap) { setRec(null); return undefined; }
    // CVL-473: a recording whose visit left before the page was recorded has nothing to draw on: try the next one.
    const take = (body) => {
      const out = snapshotOutcome(body, scores.current, pick, snapshots.length);
      // A new object each time, so drawing a snapshot again (the search's best) sends it again.
      if (out.none) { auto.current = false; setFinding(false); setFailed(true); } else if (out.next != null) setPick(out.next);
      else setRec(out.rec ? { ...out.rec } : null);
    };
    const kept = bodies.current.get(snap.session);
    if (kept !== undefined) take(kept);
    else {
      fetch(`/replay?ws=${ws}&id=${encodeURIComponent(snap.session)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((body) => {
          if (!live) return;
          bodies.current.set(snap.session, body);
          take(body);
        })
        .catch(() => live && setFailed(true));
    }
    return () => {
      live = false;
    };
  }, [ws, snap]);

  // The latest values the frame is sent, read when it says it is alive or a new snapshot is to be drawn.
  const send = React.useRef(null);
  send.current = () => {
    const win = frame.current?.contentWindow;
    if (!rec || !win || win !== alive.current) return;
    draws.current += 1;
    win.postMessage({
      type: 'heatmap', seq: draws.current, uploads: rec.uploads, path, elements: data?.elements ?? [],
      mode: mode === 'scroll' ? 'scroll' : 'clicks', reach: mode === 'scroll' ? reach ?? null : null,
      stopAt, actions: actions && mode === 'click',
      ws, assetToken: rec.assetToken ?? null, assetOrigin: window.location.origin,
    }, window.location.origin);
  };
  React.useEffect(() => { send.current(); }, [rec]);

  React.useEffect(() => {
    if (!rec) return undefined;
    const onMessage = (event) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const msg = event.data ?? {};
      if (msg.type === 'alive') {
        alive.current = event.source;
        send.current();
      } else if (msg.type === 'heatmap-ready') {
        if (!isCurrentReady(msg, draws.current)) return;
        const score = { found: Number(msg.found) || 0, total: Number(msg.total) || 0, taps: Number(msg.taps) || 0, tapsTotal: Number(msg.tapsTotal) || 0 };
        const got = msg.labels && typeof msg.labels === 'object' ? msg.labels : {};
        // CVL-517: draw the next snapshot in this same frame, or show this one. Looking for a hidden element: not on
        // this snapshot, so try the next one; found, stop.
        const next = readyStep({ auto: auto.current && !seek, seek, pick, count: snapshots.length, scores: scores.current, score, labels: got });
        if (next.done) { auto.current = false; setFinding(false); }
        if (next.pick != null) setPick(next.pick);
        else {
          // Only the snapshot shown sets the lines and labels, so nothing under the map changes while it searches.
          setFound(score);
          setLabels(got);
          if (Array.isArray(msg.actions)) setActionList(msg.actions);
          setDrawn(pick);
          if (next.found) setShown(seek);
          if (seek) setSeek(null);
        }
      }
      else if (msg.type === 'scroll-hover') setHover(msg.share == null ? null : Number(msg.share));
      else if (msg.type === 'failed') setFailed(true);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [rec, seek, pick, snapshots.length]);

  const d = DEVICE[device] ?? DEVICE.mobile;
  const status = mode === 'scroll' ? scrollStatus(reach) : clickStatus(data, snap?.at, from, d);
  // CVL-517: until the first read lands, the map's space is held, so the photo map below never jumps down a whole
  // map's height when it arrives (prod: most of the open's layout shift).
  if (!data && !error && !landed.current && !compact) {
    return <ClickMapHold />;
  }
  // The to-do's absence can only be shown on a recorded copy of the page: say so rather than show nothing.
  if (actions && data && !snap) {
    return (
      <Card variant="outlined" component="section" aria-label="Ways to act on this page" data-actions="none" sx={{ mt: 2, p: { xs: 1.5, md: 2 } }}>
        <Typography variant="body2">No recording of this page {d.on} in the last 30 days, so we can’t outline its buttons yet. The photo below shows where people went.</Typography>
      </Card>
    );
  }
  // Nothing to draw on, or nothing ever clicked here: the photo map below stays the view.
  if (!snap || failed || (!data?.clicks && mode === 'click' && !compact && !actions)) return null;
  const searching = finding && mode === 'click' && snapshots.length > 1;
  // CVL-517: the frame is drawn into hidden (it lays out and hit-tests as shown) until the snapshot picked is ready.
  const hidden = searching || seek != null || drawn !== pick;
  const missing = found && !searching ? missingLine(found.found, found.total) : null;
  // QA-118: a snapshot that shows under half the clicks says so, beside the missing line.
  const few = found && !searching && mode === 'click' ? fewTapsLine(found, snapshots.length, d, scores.current.size) : null;
  const summary = !compact && mode === 'click' ? summarize(device === 'mobile' ? data : other, device === 'mobile' ? other : data) : null;
  return (
    <Card variant="outlined" component="section" aria-label={mapHeading(mode, d)} data-heat="map" sx={{ mt: 2, p: { xs: 1.5, md: 2 } }}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
        <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>{mapHeading(mode, d)}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>{status ?? 'None of this kind in these dates.'}</Typography>
        {snapshots.length > 1 ? (
          <Button size="small" variant="text" onClick={() => { auto.current = false; setFinding(false); draws.current += 1; setPick((pick + 1) % snapshots.length); }}>Change snapshot</Button>
        ) : null}
      </Stack>
      {actions && mode === 'click' ? (
        <Box component="section" aria-label="Ways to act on this page" data-actions={actionList ? actionList.length : 'pending'} sx={{ mt: 1 }}>
          <Typography variant="body2" role="status" sx={{ fontWeight: 600 }}>
            {actionList ? actionsLine(actionList, d, data, from) : searching ? null : 'Looking for the buttons on this page…'}
          </Typography>
          {actionList?.length ? (
            <Box component="ul" sx={{ mt: 0.5, mb: 0, pl: 2.5 }}>
              {actionList.map((a, i) => <Typography key={`${i}-${a.label}`} component="li" variant="body2">{actionRow(a, d)}</Typography>)}
            </Box>
          ) : null}
          {actionList?.length ? <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>Outlined in orange on the page below.</Typography> : null}
        </Box>
      ) : null}
      {summary ? (
        <Box component="ul" aria-label="Summary across devices" sx={{ mt: 1, mb: 0, pl: 2.5 }}>
          {summary.lines.map((line) => <Typography key={line} component="li" variant="body2">{line}</Typography>)}
        </Box>
      ) : null}
      <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v) => v && setMode(v)} aria-label="Map type" sx={{ mt: 1, flexWrap: 'wrap' }}>
        {MAP_MODES.map((m) => <ToggleButton key={m.key} value={m.key}>{m.label}</ToggleButton>)}
      </ToggleButtonGroup>
      {mode === 'scroll' && hoverLine(hover) ? <Typography variant="body2" role="status" sx={{ mt: 1 }}>{hoverLine(hover)}</Typography> : null}
      <Grid container spacing={2} columns={12} sx={{ mt: 0.5 }}>
      <Grid size={{ xs: 12, md: mode === 'click' && !compact ? 8 : 12 }}>
      <Box sx={{ position: 'relative', width: '100%', height: { xs: 520, md: 680 }, mt: 1.5, bgcolor: 'action.hover', borderRadius: 1, overflow: 'hidden' }}>
        {/* Pane 5 (#1058 nit): one line while both searches run, not two stacked "Looking for…" lines. CVL-517: inside the
            map's box, so the line coming and going never moves the page. */}
        {searching ? <Typography variant="body2" role="status" sx={{ position: 'absolute', top: 12, left: 12, right: 12, color: 'text.secondary' }}>{actions && mode === 'click' && !actionList ? 'Looking for the best snapshot and its buttons…' : 'Looking for the best snapshot…'}</Typography> : null}
        {rec ? (
          <iframe
            key={clickFrameKey({ mode, stopAt })}
            ref={frame}
            title="Clicks drawn on a recorded copy of the page"
            src="/app/rec-player.html"
            referrerPolicy="no-referrer"
            style={{ border: 0, width: '100%', height: '100%', opacity: hidden ? 0 : 1 }}
          />
        ) : null}
      </Box>
      {few ? <Typography variant="body2" role="status" sx={{ mt: 1 }}>{few}</Typography> : null}
      {missing ? <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>{missing}</Typography> : null}
      </Grid>
      {mode === 'click' && !compact ? (
        <Grid size={{ xs: 12, md: 4 }}>
          <Typography variant="subtitle2" sx={{ mt: 1.5, fontWeight: 600 }}>Most clicked</Typography>
          <Stack component="ol" spacing={1.25} sx={{ pl: 2.5, mt: 1, mb: 0 }}>
            {listRows(data?.list, labels, Number(data?.clicks) || 0, d).map((row) => (
              <li key={row.el}>
                <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
                  {row.hidden ? 'Not on this snapshot' : row.label ?? '…'}
                </Typography>
                <Typography variant="caption" component="p" sx={{ m: 0 }}>{row.clicksLine}</Typography>
                <Typography variant="caption" component="p" sx={{ m: 0, color: 'text.secondary' }}>{row.convLine}</Typography>
                <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap' }}>
                  {row.hidden && snapshots.length > 0 ? (
                    <Link component="button" type="button" variant="caption" onClick={() => { auto.current = false; setFinding(false); setShown(null); setSeek(row.hash); setPick(0); }}>Show it on a snapshot where it is visible</Link>
                  ) : null}
                  {row.sessions > 0 ? <Link variant="caption" href={visitsHref(ws, { el: row.el })} sx={{ display: 'inline-flex', alignItems: 'center', minHeight: 24 }}>{row.watchLine}</Link> : null}
                </Stack>
              </li>
            ))}
          </Stack>
        </Grid>
      ) : null}
      </Grid>
    </Card>
  );
}
/** CVL-517: the click map's space while its reads load (about its height, so the page below never jumps far). */
export function ClickMapHold() {
  return <Card variant="outlined" aria-hidden="true" data-click-map="loading" sx={{ mt: 2, p: { xs: 1.5, md: 2 }, height: { xs: 640, md: 800 } }} />;
}
ClickMap.propTypes = {
  ws: PropTypes.string, path: PropTypes.string, device: PropTypes.string, from: PropTypes.string, to: PropTypes.string,
  onSince: PropTypes.func,
  reach: PropTypes.object, segment: PropTypes.object, compact: PropTypes.bool, actions: PropTypes.bool,
};
