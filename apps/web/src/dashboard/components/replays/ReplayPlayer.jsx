import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES, tinted } from '../../internals/severity';
import { frameAt } from '../../internals/replay-frames';
import { clickRings, clock, deviceWords, happened, marksOf, openAt, pageAt, pagesOf, stageCaption, visitTitle } from '../../internals/replay-view';
import ReplayVisualStage from '../ReplayVisualStage';
import ReplayOutline from './ReplayOutline';
import ReplayTimeline from './ReplayTimeline';
import { PageErrors, ThisVisit, WhatHappened } from './ReplaySide';

/**
 * One recording, played (Replays redesign, app audit 2026-09-30). The stage,
 * Play / the clock / the speeds, the timeline and one caption on the left; This
 * visit, any page error and What happened on the right. `timeline` is the
 * recording, already read; `steps` is /session ({ data, error, retry }).
 */
const TICK_MS = 100;
const SPEEDS = [1, 2, 4];
const full = (n) => Number(n).toLocaleString('en-US');

export default function ReplayPlayer({ sessionId, timeline, meta, chunksRead, steps, at, onNavigate }) {
  const [t, setT] = React.useState(0);
  // Auto-play on open: the player only mounts because the owner asked to watch this recording.
  const [playing, setPlaying] = React.useState(true);
  const [speed, setSpeed] = React.useState(1);
  const [selected, setSelected] = React.useState(null);
  const [missed, setMissed] = React.useState(false);
  const timer = React.useRef(null);

  const session = steps.data?.session ?? null;
  const stepsSettled = steps.data != null || steps.error;
  const touch = session ? deviceWords(session).touch : false;
  const rows = React.useMemo(() => happened({ timeline, events: steps.data?.events ?? null, touch }), [timeline, steps.data, touch]);
  const marks = React.useMemo(() => marksOf(rows), [rows]);
  const pages = React.useMemo(() => pagesOf(timeline), [timeline]);
  const frame = React.useMemo(() => frameAt(timeline, t), [timeline, t]);
  const duration = timeline.duration_ms;

  /*
   * THE LINK CARRIES A REASON, NOT A MILLISECOND (2026-09-01, kept).
   *
   * A finding says "dead click on /pricing" and opens `?session=…&at=dead_click`.
   * The player picks the FIRST marker of that kind out of the moments it already
   * computes, and starts 3 s before it (redesign, brief change 1) so the owner
   * sees the tap coming. It waits for /session: the markers come from it, and the
   * recording often lands first (fix batch m3–4). It degrades by construction: a
   * recording that never saw the moment opens at 0:00 and the caption says so.
   */
  const jumped = React.useRef(false);
  React.useEffect(() => {
    if (jumped.current || !stepsSettled) return;
    const to = openAt(rows, at, true);
    jumped.current = true;
    // Without a moment to open on, playback has already started from 0:00: leave it running.
    if (at) setT(to.t);
    setSelected(to.row);
    // Steps that failed to load cannot say the moment was missed; the What happened card says they failed.
    setMissed(to.missed && !steps.error);
  }, [at, rows, stepsSettled, steps.error]);

  React.useEffect(() => {
    if (!playing || duration === 0) return undefined;
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      const advanced = (now - last) * speed;
      last = now;
      setT((prev) => {
        const next = prev + advanced;
        if (next >= duration) {
          setPlaying(false);
          return duration;
        }
        return next;
      });
      timer.current = window.setTimeout(step, TICK_MS);
    };
    timer.current = window.setTimeout(step, TICK_MS);
    return () => window.clearTimeout(timer.current);
  }, [playing, speed, duration]);

  const seek = (ms) => {
    setPlaying(false);
    setT(ms);
  };
  const jumpRow = (i) => {
    setSelected(i);
    seek(rows[i].t_ms);
  };

  // Visual recordings play as the page looked; structure-only ones as an outline.
  const visual = timeline.visual && frame.css != null;
  const page = pageAt(pages, t);
  const title = visitTitle(session?.started_at ?? meta?.started_at, [pages[0]?.url, pages[pages.length - 1]?.url]);
  const cut = Number(meta?.chunk_count) > chunksRead;
  const caption = stageCaption({ visual, durationMs: duration, truncated: Boolean(meta?.truncated), cut, missed });

  return (
    <Grid container spacing={2} columns={12}>
      <Grid size={{ xs: 12, md: 8 }}>
        <Card variant="outlined" component="section" aria-label="Recording" sx={{ p: { xs: 2, sm: 2.5 } }}>
          <Typography component="h3" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
          {!timeline.visual && <OutlineNote />}
          <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1.5, mt: 1, minWidth: 0 }}>
            {page?.url ? (
              <Chip size="small" label={page.url} title={page.url} sx={{ minWidth: 0, maxWidth: '100%', fontFamily: 'fontFamilyMono', fontSize: 12 }} />
            ) : <span />}
            {page?.w && page?.h && (
              <Typography variant="caption" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
                Screen {full(page.w)} × {full(page.h)}
              </Typography>
            )}
          </Stack>
          <Box sx={{ mt: 1.5 }}>
            {visual ? (
              <ReplayVisualStage frame={frame} viewport={timeline.viewport} rings={clickRings(rows, t)} />
            ) : (
              <ReplayOutline frame={frame} />
            )}
          </Box>
          <Box role="group" aria-label="Playback" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px', mt: 1.5 }}>
            <Button
              size="small"
              variant="outlined"
              onClick={() => {
                // Re-play from the top when the recording already ran to the end.
                if (!playing && duration > 0 && t >= duration) setT(0);
                setPlaying(!playing);
              }}
            >
              {playing ? 'Pause' : 'Play'}
            </Button>
            <Typography component="span" sx={{ fontWeight: 600, fontSize: 14 }}>
              {clock(t)}
              <Typography component="span" variant="caption" sx={{ color: 'text.secondary', fontWeight: 400 }}> / {clock(duration)}</Typography>
            </Typography>
            <Box role="group" aria-label="Playback speed" sx={{ display: 'flex', gap: 0.75, ml: 'auto' }}>
              {SPEEDS.map((s) => (
                <Button
                  key={s}
                  size="small"
                  variant="outlined"
                  aria-pressed={speed === s}
                  onClick={() => setSpeed(s)}
                  sx={{ minWidth: 44, ...(speed === s ? { ...tinted(SEVERITIES.info.color), pointerEvents: 'none' } : {}) }}
                >
                  {s}×
                </Button>
              ))}
            </Box>
          </Box>
          <ReplayTimeline
            marks={marks}
            duration={duration}
            t={t}
            selected={selected}
            onSeek={(ms, row) => {
              if (row != null) setSelected(row);
              seek(ms);
            }}
          />
          {caption && (
            <Typography variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>{caption}</Typography>
          )}
        </Card>
      </Grid>
      <Grid size={{ xs: 12, md: 4 }}>
        {/* Below md, What happened comes first: on a phone it is what the owner came for. */}
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <Box sx={{ order: { xs: 3, md: 1 } }}>
            <ThisVisit
              sessionId={sessionId}
              session={session}
              meta={meta}
              viewport={timeline.viewport}
              duration={duration}
              pages={pages.length}
              onNavigate={onNavigate}
            />
          </Box>
          {rows.some((r) => r.event_key === 'exception') && (
            <Box sx={{ order: 2 }}>
              <PageErrors rows={rows} onNavigate={onNavigate} />
            </Box>
          )}
          <Box sx={{ order: { xs: 1, md: 3 } }}>
            <WhatHappened rows={rows} selected={selected} onJump={jumpRow} stepsFailed={Boolean(steps.error)} onRetrySteps={steps.retry} />
          </Box>
        </Box>
      </Grid>
    </Grid>
  );
}

ReplayPlayer.propTypes = {
  at: PropTypes.string,
  chunksRead: PropTypes.number,
  meta: PropTypes.object,
  onNavigate: PropTypes.func,
  sessionId: PropTypes.string.isRequired,
  steps: PropTypes.object.isRequired,
  timeline: PropTypes.object.isRequired,
};

/** Structure-only recordings: one neutral note, never amber (brief change 9).
 *  E2: the visual switch is retired, so an outline recording is simply an older one. */
function OutlineNote() {
  return (
    <Box role="note" sx={{ mt: 1.5, px: 2, py: 1.5, border: '1px solid', borderColor: SEVERITIES.info.line, borderRadius: '6px', bgcolor: SEVERITIES.info.wash }}>
      <Typography variant="subtitle2">Outline only.</Typography>
      <Typography variant="body2" sx={{ mt: 0.25 }}>
        This recording holds the layout of each page and where people clicked, not the words or how it looked. Newer recordings show how pages looked. It cannot be added to this one.
      </Typography>
    </Box>
  );
}
