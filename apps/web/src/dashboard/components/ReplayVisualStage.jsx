import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import { buildVisualDocument } from '../internals/replay-visual-dom';
import { tinted } from '../internals/severity';

/**
 * The visual replay stage: the recorded page, drawn as it looked.
 *
 * The page renders in a FULLY sandboxed iframe (no allow-scripts, no
 * allow-same-origin) built from a srcdoc string `replay-visual-dom` generates
 * — nothing in a recording can execute, navigate, or read this dashboard, and
 * the iframe holds no credentials. Click and typing indicators are overlaid
 * OUTSIDE the iframe from the frame's coordinates, so an interaction tick
 * never rebuilds the document.
 *
 * RE-RENDER BOUND, stated because a naive player melts here: rebuilding the
 * srcdoc on every 100ms tick would re-serialize and re-parse the whole page
 * ten times a second. Instead the document is rebuilt only when something
 * that can change the PICTURE changes: a new baseline frame, a mutation
 * folded in (`patches_applied`), a scroll past a 120px bucket, or a field
 * fill changing. Cursor and typing movement ride the overlay and cost no
 * rebuild at all.
 *
 * SIZED TO THE WINDOW (Replays redesign, app audit 2026-09-30): the stage is
 * clamp(360px, 100vh − 430px, 660px) tall from sm up and 540px on a phone, so
 * Play, the clock, the speeds and the timeline stay on screen at 1440 × 900.
 * The picture is fitted inside it whole — a phone recording is phone-shaped,
 * never cropped to the card's width. The overlay is drawn at screen size, not
 * scaled with the page, so the ring and its label stay readable on a small
 * picture. A problem tap gets an amber ring with its label (amber = leak, and
 * the word travels with the colour); any other tap a neutral one. Never red:
 * red is for something broken.
 */

/** One scroll event per ~4 ticks is plenty — matches the recorder's own
 *  250ms scroll throttle, so finer buckets would render what was never sent. */
const SCROLL_BUCKET_PX = 120;
/** Room around the picture inside the stage. */
const PAD = 20;
/** Below this picture width the ring's label sits under it, not beside it. */
const NARROW_PX = 300;

const fillsSignature = (fills) => [...fills.entries()].map(([k, v]) => `${k}:${v}`).join(',');

const frameKey = (frame) =>
  `${frame.baseline_at}|${frame.patches_applied}|${Math.round(frame.scroll_y / SCROLL_BUCKET_PX)}|${fillsSignature(frame.fills)}`;

/** The stage's height for a window, as the CSS clamp would give it. */
const stageHeight = (winW, winH) => (winW < 600 ? 540 : Math.min(660, Math.max(360, winH - 430)));

export default function ReplayVisualStage({ frame, viewport, rings = [] }) {
  const box = React.useRef(null);
  const [size, setSize] = React.useState({ w: 0, h: 0 });

  // Re-measured on resize, so a window drag refits the picture rather than cropping it.
  React.useEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const measure = () => setSize({ w: el.clientWidth, h: stageHeight(window.innerWidth, window.innerHeight) });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, []);

  // Keyed on what can change the picture — see the header. The memo's input
  // is the key, not the frame object (frameAt returns a fresh one each tick).
  const key = frameKey(frame);
  const srcdoc = React.useMemo(() => buildVisualDocument(frame), [key]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!viewport) return null;
  const portrait = viewport.h >= viewport.w;
  const room = { w: Math.max(0, size.w - PAD), h: Math.max(0, size.h - PAD) };
  const scale = size.w ? Math.min(1, room.w / viewport.w, room.h / viewport.h) : 0;
  const pic = { w: Math.round(viewport.w * scale), h: Math.round(viewport.h * scale) };
  // A wide recording does not need the full stage height: the stage shrinks to the picture.
  const height = portrait ? size.h : Math.min(size.h, pic.h + PAD);
  const ringAt = new Set(rings.map((r) => `${r.x},${r.y}`));

  return (
    <Box
      ref={box}
      role="group"
      aria-label="The page as this visitor saw it"
      sx={{
        display: 'grid',
        placeItems: 'center',
        height: height || { xs: 540, sm: 'clamp(360px, calc(100vh - 430px), 660px)' },
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: '6px',
        bgcolor: 'background.default',
      }}
    >
      {scale > 0 && (
        <Box
          sx={{
            position: 'relative',
            width: pic.w,
            height: pic.h,
            overflow: 'hidden',
            border: '1px solid',
            borderColor: 'divider',
            borderRadius: '8px',
            bgcolor: 'common.white',
          }}
        >
          <Box
            sx={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: viewport.w,
              height: viewport.h,
              transform: `scale(${scale})`,
              transformOrigin: 'top left',
            }}
          >
            <iframe
              title="Recorded page"
              sandbox=""
              srcDoc={srcdoc}
              tabIndex={-1}
              style={{ width: '100%', height: '100%', border: 0, display: 'block', pointerEvents: 'none' }}
            />
          </Box>
          <Box aria-hidden={rings.length === 0} sx={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
            {frame.cursor && !ringAt.has(`${frame.cursor.x},${frame.cursor.y}`) && (
              <Box
                sx={{
                  position: 'absolute',
                  left: frame.cursor.x * scale,
                  top: frame.cursor.y * scale,
                  width: 16,
                  height: 16,
                  ml: '-8px',
                  mt: '-8px',
                  borderRadius: '50%',
                  border: '2px solid',
                  borderColor: 'text.primary',
                  // On the recorded page (the site's own colours), not on ours: a fixed halo.
                  boxShadow: '0 0 0 2px rgba(255,255,255,0.9)',
                }}
              />
            )}
            {frame.typing?.rect && (
              <Box
                sx={{
                  position: 'absolute',
                  left: frame.typing.rect[0] * scale,
                  top: frame.typing.rect[1] * scale,
                  width: frame.typing.rect[2] * scale,
                  height: frame.typing.rect[3] * scale,
                  border: '2px solid',
                  borderColor: 'primary.main',
                  borderRadius: 1,
                }}
              />
            )}
            {rings.map((r) => {
              const left = r.x * scale;
              const top = r.y * scale;
              const under = pic.w < NARROW_PX;
              return (
                <React.Fragment key={`${r.x},${r.y}`}>
                  <Box
                    sx={{
                      position: 'absolute',
                      left,
                      top,
                      width: 20,
                      height: 20,
                      ml: '-10px',
                      mt: '-10px',
                      borderRadius: '50%',
                      border: '3px solid',
                      borderColor: 'warning.main',
                      boxShadow: '0 0 0 1px rgba(0,0,0,0.55), inset 0 0 0 1px rgba(0,0,0,0.55)',
                    }}
                  />
                  <Chip
                    size="small"
                    label={r.label}
                    sx={{
                      position: 'absolute',
                      ...(under
                        ? { left: Math.max(4, Math.min(left - 10, pic.w - 130)), top: top + 14 }
                        : { left: left + 16, top, transform: 'translateY(-50%)' }),
                      ...tinted(r.tone ?? 'warn'),
                    }}
                  />
                </React.Fragment>
              );
            })}
          </Box>
        </Box>
      )}
    </Box>
  );
}

ReplayVisualStage.propTypes = { frame: PropTypes.object, rings: PropTypes.array, viewport: PropTypes.object };
