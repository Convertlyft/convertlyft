import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { drawCloud, requestOutcome } from '../../internals/heatmap-cloud';
import {
  STEP_ALPHA, VISIT_FLOOR, bandAlpha, biggestDrop, cloudSteps, count, hasPhoto, legendLine, lineY,
  moveCaption, noPhotoLines, reachCaption, reachRows, share,
} from '../../internals/heatmapPage';

/**
 * The map (Heatmaps redesign): the newest photo of the page, drawn at its own
 * shape and never wider than it was taken — a 390-px phone photo stays 390 px
 * wide at 1440, with the depth labels in the space beside it. No inner scroll
 * box: the page itself scrolls (the old 72vh frame was a touch trap at 390).
 *
 * Two readings of one photo. "How far visits got": a line where the bottom of
 * the screen was at each depth, each band below a line dimmed by the share of
 * visits that never got there, and the biggest drop bracketed. The movement
 * view: the cloud in 16-px rows, one hue in four rank steps, with its legend.
 * Without a working photo nothing is drawn on a blank page; the photo's place
 * says why and offers "Photograph this page".
 */
const GUTTER = 240;
const VIEW_BTN = { flex: { xs: '1 1 0', sm: 'none' }, textTransform: 'none', whiteSpace: 'nowrap', py: 0.5, px: 1.5, fontSize: 12.5 };
const LINE = { position: 'absolute', left: 0, right: 0, height: '1px', bgcolor: '#fff', boxShadow: '0 1px 0 rgba(0,0,0,0.45)', pointerEvents: 'none', scrollMarginTop: '120px' };
const PILL = { position: 'absolute', right: 6, px: 1, border: 1, borderColor: 'divider', borderRadius: 99, bgcolor: 'background.paper', color: 'text.primary', fontSize: 12, lineHeight: 1.5, whiteSpace: 'nowrap', pointerEvents: 'none' };

function useWidth(ref) {
  const [w, setW] = React.useState(0);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const set = () => setW(el.clientWidth);
    set();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function Legend({ steps, d, sx }) {
  const swatch = (a) => (theme) => {
    const p = (theme.vars || theme).palette;
    const tint = `color-mix(in srgb, ${p.primary.main} ${a * 100}%, transparent)`;
    return { width: 16, height: 16, flex: 'none', borderRadius: '50%', boxShadow: `0 0 0 1px ${p.divider}`, background: `linear-gradient(${tint}, ${tint}), #fff` };
  };
  return (
    <Box sx={{ px: 1.5, py: 1.25, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper', ...sx }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mb: 0.75 }}>
        {STEP_ALPHA.map((a) => <Box key={a} aria-hidden="true" sx={swatch(a)} />)}
        <Typography variant="caption" sx={{ ml: 0.5 }}>{`Less → more ${d.mover} movement`}</Typography>
      </Box>
      <Typography variant="caption" component="p" sx={{ m: 0, color: 'text.secondary' }}>{legendLine(steps)}</Typography>
    </Box>
  );
}
Legend.propTypes = { d: PropTypes.object.isRequired, steps: PropTypes.object.isRequired, sx: PropTypes.object };

function NoPhoto({ ws, path, d, data, failed }) {
  const shot = failed ? { ...data.screenshot, status: 'captured' } : data.screenshot;
  const lines = noPhotoLines({ shot, path, d, n: data.n, fixedN: data.fixedN });
  const [asking, setAsking] = React.useState(false);
  const [asked, setAsked] = React.useState('');
  React.useEffect(() => setAsked(''), [ws, path]);
  const ask = async () => {
    setAsking(true);
    const res = await connectCall('/connect/heatmap/request', { method: 'POST', body: { ws, path } });
    setAsking(false);
    setAsked(requestOutcome(res));
  };
  return (
    <Stack spacing={1.5} sx={{ alignItems: 'flex-start', minHeight: 280, p: 3, border: '1px dashed', borderColor: 'divider', borderRadius: 1, bgcolor: 'background.default' }}>
      <Typography variant="body2" sx={{ maxWidth: '64ch' }}>{lines.why}</Typography>
      {lines.ask && (
        <Button size="small" variant="outlined" onClick={ask} disabled={asking}>
          {asking ? 'Asking…' : 'Photograph this page'}
        </Button>
      )}
      {asked && <Typography variant="body2" sx={{ maxWidth: '64ch', color: 'text.secondary' }}>{asked}</Typography>}
      {lines.when && <Typography variant="caption" component="p">{lines.when}</Typography>}
      {lines.dots && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', maxWidth: '64ch' }}>{lines.dots}</Typography>}
    </Stack>
  );
}
NoPhoto.propTypes = { d: PropTypes.object, data: PropTypes.object, failed: PropTypes.bool, path: PropTypes.string, ws: PropTypes.string };

/** F9: "Refresh" on a page that already has a photo — queued for the next run; this one stays until then. */
function RefreshPhoto({ ws, path }) {
  const [asking, setAsking] = React.useState(false);
  const [asked, setAsked] = React.useState('');
  React.useEffect(() => setAsked(''), [ws, path]);
  const ask = async () => {
    setAsking(true);
    const res = await connectCall('/connect/heatmap/request', { method: 'POST', body: { ws, path } });
    setAsking(false);
    const line = requestOutcome(res);
    setAsked(res?.status === 200 ? `${line} Until then this photo stays.` : line);
  };
  return (
    <Stack direction="row" spacing={1.5} sx={{ mt: 1, alignItems: 'center', flexWrap: 'wrap' }}>
      <Button size="small" variant="text" onClick={ask} disabled={asking}>{asking ? 'Asking…' : 'Refresh this photo'}</Button>
      {asked ? <Typography variant="caption" sx={{ color: 'text.secondary', maxWidth: '80ch' }}>{asked}</Typography> : null}
    </Stack>
  );
}
RefreshPhoto.propTypes = { ws: PropTypes.string, path: PropTypes.string };

function Photo({ ws, path, device, d, data, reach, view, focus, onFail }) {
  const shot = data.screenshot;
  const natW = Number(shot.viewport_w);
  const pageH = Number(shot.page_h);
  const areaRef = React.useRef(null);
  const frameRef = React.useRef(null);
  const canvasRef = React.useRef(null);
  const probeRef = React.useRef(null);
  const lineRefs = React.useRef([]);
  const areaW = useWidth(areaRef);
  const gutter = areaW >= natW + GUTTER;
  const rows = reach ? reachRows(reach) : [];
  const opened = rows[0]?.visits ?? 0;
  const above = opened >= VISIT_FLOOR;
  const drop = above ? biggestDrop(rows) : null;
  const ys = rows.map((r) => lineY(r.depth, shot));
  const pct = (y) => `${(y / pageH) * 100}%`;
  const steps = React.useMemo(() => cloudSteps(data.pageCells?.cells ?? []), [data]);
  const amount = (r, i) => `${count(r.visits)}${i === 0 ? ` ${r.visits === 1 ? 'visit' : 'visits'}` : above ? ` (${share(r.visits, opened)})` : ''}`;

  const paint = React.useCallback(() => {
    const cv = canvasRef.current;
    const fr = frameRef.current;
    if (!cv || !fr || view !== 'move') return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.width = Math.round(fr.clientWidth * dpr);
    cv.height = Math.round(fr.clientHeight * dpr);
    const m = /(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(getComputedStyle(probeRef.current).color);
    drawCloud(cv, steps.cells, { pageH, natW, rgb: m ? `${m[1]},${m[2]},${m[3]}` : '2,106,212' });
  }, [view, steps, pageH, natW]);

  React.useEffect(() => {
    paint();
    const fr = frameRef.current;
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(paint);
    if (fr && ro) ro.observe(fr);
    // The light/dark switch changes the primary colour under the canvas.
    const mo = new MutationObserver(paint);
    mo.observe(document.documentElement, { attributes: true });
    return () => {
      ro?.disconnect();
      mo.disconnect();
    };
  }, [paint]);

  React.useEffect(() => {
    if (focus >= 0) lineRefs.current[focus]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [focus]);

  const reachView = view === 'reach' && rows.length > 0;
  const mid = drop ? pct((ys[drop.at - 1] + ys[drop.at]) / 2) : null;
  return (
    <Box ref={areaRef} sx={{ p: { xs: 0, sm: 3 }, borderRadius: 1, bgcolor: { sm: 'background.default' } }}>
      <Box ref={probeRef} component="span" aria-hidden="true" sx={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden', color: 'primary.main' }} />
      {view === 'move' && !gutter && <Legend steps={steps} d={d} sx={{ mb: 1.5 }} />}
      <Box sx={{ display: 'flex', alignItems: 'stretch' }}>
        <Box ref={frameRef} sx={{ position: 'relative', flex: 'none', width: gutter ? natW : '100%', maxWidth: natW, aspectRatio: `${natW} / ${pageH}`, boxShadow: { sm: 1 }, outline: { sm: '1px solid' }, outlineColor: { sm: 'divider' } }}>
          <Box
            component="img"
            src={`/screenshot?ws=${ws}&path=${encodeURIComponent(path)}&device=${device}${data?.screenshot?.captured_at ? `&v=${encodeURIComponent(data.screenshot.captured_at)}` : ''}`}
            alt={`Photo of ${path} ${d.on}, taken ${String(shot.captured_at ?? '').slice(0, 10)}`}
            width={natW}
            height={pageH}
            onLoad={paint}
            onError={onFail}
            sx={{ display: 'block', width: '100%', height: '100%' }}
          />
          {reachView && rows.slice(0, -1).map((r, i) => (
            <Box key={`band-${r.name}`} aria-hidden="true" sx={{ position: 'absolute', left: 0, right: 0, top: pct(ys[i]), height: pct(ys[i + 1] - ys[i]), bgcolor: `rgba(0,0,0,${bandAlpha(rows, i).toFixed(3)})`, pointerEvents: 'none' }} />
          ))}
          {view === 'move' && <Box component="canvas" ref={canvasRef} aria-hidden="true" sx={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />}
          {rows.map((r, i) => (
            <Box key={`line-${r.name}`} ref={(el) => { lineRefs.current[i] = el; }} aria-hidden="true" sx={{ ...LINE, top: pct(ys[i]), display: reachView ? 'block' : 'none' }} />
          ))}
          {reachView && !gutter && rows.map((r, i) => (
            <Box key={`pill-${r.name}`} component="span" sx={{ ...PILL, top: pct(ys[i]), transform: 'translateY(calc(-100% - 4px))', fontWeight: focus === i ? 600 : 400 }}>
              {`${i === 0 ? 'First screen' : r.depth === 100 ? 'Bottom' : `${r.depth}%`} · ${amount(r, i)}`}
            </Box>
          ))}
          {reachView && !gutter && drop && (
            <Box component="span" sx={{ ...PILL, top: mid, transform: 'translateY(-50%)', fontWeight: 600 }}>
              {`Biggest drop: ${count(drop.n)} stopped here`}
            </Box>
          )}
        </Box>
        {gutter && (
          <Box sx={{ position: 'relative', flex: 1, minWidth: 0 }}>
            {view === 'move' && <Legend steps={steps} d={d} sx={{ position: 'sticky', top: 16, ml: 3.25, maxWidth: 250 }} />}
            {reachView && rows.map((r, i) => (
              <React.Fragment key={`g-${r.name}`}>
                <Box aria-hidden="true" sx={{ position: 'absolute', left: 0, right: 0, top: pct(ys[i]), borderTop: '1px dashed', borderColor: 'divider' }} />
                <Typography
                  variant="caption"
                  sx={{ position: 'absolute', left: 26, right: 4, top: pct(ys[i]), transform: 'translateY(calc(-100% - 3px))', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', color: 'text.secondary' }}
                >
                  <Box component="span" sx={{ color: focus === i ? 'text.primary' : 'inherit' }}>{`${r.name} · `}</Box>
                  <Box component="span" sx={{ color: 'text.primary', fontWeight: 600 }}>{count(r.visits)}</Box>
                  {i === 0 ? ` ${r.visits === 1 ? 'visit' : 'visits'}` : above ? ` (${share(r.visits, opened)})` : ''}
                </Typography>
              </React.Fragment>
            ))}
            {reachView && drop && (
              <>
                <Box aria-hidden="true" sx={{ position: 'absolute', left: 10, width: 9, top: pct(ys[drop.at - 1]), height: pct(ys[drop.at] - ys[drop.at - 1]), border: '1.5px solid', borderRight: 0, borderColor: 'text.secondary', borderRadius: '3px 0 0 3px' }} />
                <Box sx={{ position: 'absolute', left: 26, right: 4, top: mid, transform: 'translateY(-50%)' }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{`${count(drop.n)} visits stopped here`}</Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary' }}>The biggest drop</Typography>
                </Box>
              </>
            )}
          </Box>
        )}
      </Box>
    </Box>
  );
}
Photo.propTypes = {
  d: PropTypes.object.isRequired, data: PropTypes.object.isRequired, device: PropTypes.string, focus: PropTypes.number,
  onFail: PropTypes.func, path: PropTypes.string, reach: PropTypes.object, view: PropTypes.string, ws: PropTypes.string,
};

export default function HeatmapMap({ ws, path, device, d, data, error, onRetry, reach, view, onView, focus, failed, onFail }) {
  const photo = Boolean(data) && hasPhoto(data.screenshot) && !failed;
  return (
    <Card variant="outlined" component="section" aria-label={photo || !data ? 'Map' : 'Photo'} sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between', gap: 1.25, mb: 1.5 }}>
        <Typography component="h3" variant="subtitle2" title={`${path} ${d.on}`} sx={{ fontWeight: 600, minWidth: 0, overflow: { sm: 'hidden' }, textOverflow: 'ellipsis', whiteSpace: { sm: 'nowrap' }, overflowWrap: 'anywhere' }}>
          {`${path} ${d.on}`}
        </Typography>
        {photo && (
          <ToggleButtonGroup size="small" exclusive value={view} onChange={(e, v) => v && onView(v)} aria-label="View" sx={{ display: 'flex', flex: 'none' }}>
            <ToggleButton value="reach" sx={VIEW_BTN}>How far visits got</ToggleButton>
            {device === 'desktop' ? <ToggleButton value="move" sx={VIEW_BTN}>{d.moved}</ToggleButton> : null}
          </ToggleButtonGroup>
        )}
      </Box>
      {!data && error ? (
        <Box>
          <Typography variant="body2">We couldn’t load this page’s photo just now. Nothing you did caused it.</Typography>
          <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>Try again</Button>
        </Box>
      ) : !data ? (
        <Skeleton variant="rounded" aria-label="Loading the photo" sx={{ width: '100%', maxWidth: 390, height: 600 }} />
      ) : photo ? (
        <>
          <Photo ws={ws} path={path} device={device} d={d} data={data} reach={reach} view={view} focus={focus} onFail={onFail} />
          <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1.5, maxWidth: '90ch' }}>
            {view === 'move' ? moveCaption(data, d) : reach ? reachCaption(reach) : ''}
          </Typography>
          <RefreshPhoto ws={ws} path={path} />
        </>
      ) : (
        <NoPhoto ws={ws} path={path} d={d} data={data} failed={failed} />
      )}
    </Card>
  );
}

HeatmapMap.propTypes = {
  d: PropTypes.object.isRequired,
  data: PropTypes.object,
  device: PropTypes.string,
  error: PropTypes.bool,
  failed: PropTypes.bool,
  focus: PropTypes.number,
  onFail: PropTypes.func,
  onRetry: PropTypes.func,
  onView: PropTypes.func.isRequired,
  path: PropTypes.string.isRequired,
  reach: PropTypes.object,
  view: PropTypes.oneOf(['reach', 'move']).isRequired,
  ws: PropTypes.string,
};
