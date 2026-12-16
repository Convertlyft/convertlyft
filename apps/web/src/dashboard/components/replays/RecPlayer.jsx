import * as React from 'react';
import PropTypes from 'prop-types';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import FormControlLabel from '@mui/material/FormControlLabel';
import Slider from '@mui/material/Slider';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { REC_SPEEDS, errorRows, keyAction, markerTone, railRows, recClock, shareLink, startAt } from '../../internals/rec-player-view';

/**
 * E6 (SPEED-SCALE-BUILD): the player for recordings made by /rec.js.
 *
 * THE RECORDING NEVER RUNS. It is replayed by /app/rec-player.html (our page, under its
 * own CSP that allows only the player's one script) into a frame inside it sandboxed with
 * `allow-same-origin` and no `allow-scripts`: nothing a recording carries — script tag,
 * handler, link — executes. The player itself is not sandboxed: sandbox flags carry into
 * child frames, and a sandboxed player could not reach its own stage (measured on prod
 * 2c75b91b, 2026-10-13: every recording failed). This component talks to it by
 * postMessage only, and only listens to that frame.
 *
 * Old-format recordings keep the old player (ReplayRoom branches on the format).
 */
const tone = { error: 'error.main', warning: 'warning.main', neutral: 'text.secondary' };

export default function RecPlayer({ ws, sessionId, uploads, at, assetToken, missingStylesheets = 0 }) {
  const frame = React.useRef(null);
  const [timeline, setTimeline] = React.useState(null);
  const [t, setT] = React.useState(0);
  const [playing, setPlaying] = React.useState(true);
  const [speed, setSpeed] = React.useState(1);
  const [skip, setSkip] = React.useState(true);
  const [failed, setFailed] = React.useState(null);
  const [copied, setCopied] = React.useState(false);

  const send = React.useCallback((msg) => frame.current?.contentWindow?.postMessage(msg, window.location.origin), []);

  React.useEffect(() => {
    const onMessage = (event) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const msg = event.data ?? {};
      // E12: the recording's images and stylesheets come through our proxy with this token.
      if (msg.type === 'alive') send({ type: 'load', uploads, at: 0, ws, assetToken: assetToken ?? null, assetOrigin: window.location.origin });
      else if (msg.type === 'ready' && msg.timeline) {
        setTimeline(msg.timeline);
        const start = startAt(msg.timeline, at);
        if (start > 0) send({ type: 'seek', t: start });
      } else if (msg.type === 'time') {
        setT(Number(msg.t) || 0);
        setPlaying(msg.playing === true);
      } else if (msg.type === 'failed') setFailed(String(msg.error ?? 'unknown'));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [uploads, at, send, ws, assetToken]);

  const seek = (to) => {
    const clamped = Math.max(0, Math.min(to, timeline?.duration ?? 0));
    setT(clamped);
    send({ type: 'seek', t: clamped });
  };
  const toggle = () => {
    send({ type: playing ? 'pause' : 'play' });
    setPlaying(!playing);
  };
  const pickSpeed = (s) => {
    setSpeed(s);
    send({ type: 'speed', speed: s });
  };
  const flipSkip = () => {
    send({ type: 'skip', on: !skip });
    setSkip(!skip);
  };
  const onKeyDown = (e) => {
    const a = keyAction(e.key);
    if (!a) return;
    e.preventDefault();
    if (a.type === 'toggle') toggle();
    else if (a.type === 'nudge') seek(t + a.by);
    else if (a.type === 'speed') pickSpeed(a.speed);
    else if (a.type === 'skip') flipSkip();
  };
  const share = async () => {
    try {
      await navigator.clipboard.writeText(shareLink(window.location.origin, ws, sessionId, t));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const rail = railRows(timeline);
  const errors = errorRows(timeline);
  const duration = timeline?.duration ?? 0;

  return (
    <Card variant="outlined" sx={{ p: { xs: 1.5, md: 2 } }} tabIndex={0} onKeyDown={onKeyDown} aria-label="Recording player">
      <Stack spacing={1.5}>
        <Box sx={{ position: 'relative', width: '100%', height: { xs: 420, md: 560 }, bgcolor: 'action.hover', borderRadius: 1, overflow: 'hidden' }}>
          <iframe
            ref={frame}
            title="The recorded visit"
            src="/app/rec-player.html"
            referrerPolicy="no-referrer"
            style={{ border: 0, width: '100%', height: '100%' }}
          />
        </Box>
        {failed ? (
          <Typography variant="body2" sx={{ color: 'error.main' }}>
            This recording could not be played. The reason, for support: {failed}
          </Typography>
        ) : null}
        {missingStylesheets > 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            Some of this page&apos;s styles could not be loaded, so the replay may look different from what the visitor saw.
          </Typography>
        ) : null}
        <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
          <Button variant="contained" size="small" onClick={toggle} disabled={!timeline}>
            {playing ? 'Pause' : 'Play'}
          </Button>
          <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums' }}>
            {recClock(t)} / {recClock(duration)}
          </Typography>
          <ToggleButtonGroup size="small" exclusive value={speed} onChange={(_, v) => v && pickSpeed(v)} aria-label="Speed">
            {REC_SPEEDS.map((s) => (
              <ToggleButton key={s} value={s} aria-label={`${s} times speed`}>
                {s}×
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
          <FormControlLabel control={<Switch size="small" checked={skip} onChange={flipSkip} />} label="Skip quiet stretches" />
          <Button size="small" variant="outlined" onClick={share} disabled={!timeline}>
            {copied ? 'Link copied' : 'Copy link to this moment'}
          </Button>
        </Stack>
        <Box sx={{ position: 'relative', px: 1 }}>
          <Slider size="small" min={0} max={Math.max(duration, 1)} value={Math.min(t, duration)} onChange={(_, v) => setT(v)} onChangeCommitted={(_, v) => seek(v)} aria-label="Where in the recording" />
          {(timeline?.markers ?? []).filter((m) => m.kind !== 'input' && m.kind !== 'click').map((m) => (
            <Box
              key={`${m.kind}-${m.t}`}
              component="button"
              type="button"
              title={`${recClock(m.t)} ${m.label}`}
              aria-label={`${recClock(m.t)} ${m.label}`}
              onClick={() => seek(m.t)}
              sx={{ position: 'absolute', top: 0, left: `${duration ? (m.t / duration) * 100 : 0}%`, width: 6, height: 10, p: 0, border: 0, borderRadius: 0.5, cursor: 'pointer', bgcolor: tone[markerTone(m.kind)] }}
            />
          ))}
        </Box>
        <Typography variant="caption" sx={{ color: 'text.secondary' }}>
          Keys: Space plays or pauses, ← → move 5 seconds, 1–4 pick a speed, S turns skipping on or off. Typed text is never recorded; the list only says a field was used.
        </Typography>
        <Box component="ol" sx={{ m: 0, pl: 0, listStyle: 'none', maxHeight: 260, overflow: 'auto' }} aria-label="What happened">
          {rail.map((r) => (
            <Box component="li" key={`${r.kind}-${r.t}`}>
              <Button size="small" onClick={() => seek(r.t)} sx={{ justifyContent: 'flex-start', textAlign: 'left', width: '100%', color: tone[r.tone] }}>
                <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums', mr: 1.5, color: 'text.secondary' }}>{r.clock}</Box>
                {r.label}
              </Button>
            </Box>
          ))}
        </Box>
        <Accordion disableGutters variant="outlined" disabled={errors.length === 0}>
          <AccordionSummary expandIcon={<ExpandMoreRoundedIcon />}>
            <Typography variant="body2">
              {errors.length === 0 ? 'No errors on this visit' : `Errors on this visit (${errors.length})`}
            </Typography>
          </AccordionSummary>
          <AccordionDetails>
            {errors.map((r) => (
              <Button key={r.t} size="small" onClick={() => seek(r.t)} sx={{ display: 'block', textAlign: 'left', color: 'error.main' }}>
                {r.clock} {r.label}
              </Button>
            ))}
          </AccordionDetails>
        </Accordion>
      </Stack>
    </Card>
  );
}

RecPlayer.propTypes = {
  ws: PropTypes.string,
  missingStylesheets: PropTypes.number,
  sessionId: PropTypes.string.isRequired,
  uploads: PropTypes.array.isRequired,
  at: PropTypes.string,
  assetToken: PropTypes.string,
};
