import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Slider from '@mui/material/Slider';
import Tooltip from '@mui/material/Tooltip';
import { SEVERITIES, WARN_GRAPHIC_FILL } from '../../internals/severity';
import { CSS_VAR_PREFIX } from '../../../shared-theme/themePrimitives';

/**
 * The scrubber as a timeline (Replays redesign, brief change 6): a tick at each
 * page load, a small grey dot at each tap, and a problem in its colour — amber
 * for a tap that did nothing or repeated clicks, red only for an error the
 * Errors page counts. Each says what happened on hover and seeks when pressed.
 * The played part is the slider's own track, so the keyboard and a press on the
 * track still scrub as before.
 */
// The paper ring keeps a mark readable where it sits on the played (primary) part.
const HALO = `0 0 0 2px var(--${CSS_VAR_PREFIX}-palette-background-paper)`;

const dotSx = (m, on) => {
  if (m.kind === 'page') return { width: 2, height: 10, borderRadius: '1px', bgcolor: 'text.secondary', boxShadow: HALO };
  if (m.tone === 'warn') {
    const d = on ? 12 : 10;
    return { width: d, height: d, borderRadius: '50%', bgcolor: WARN_GRAPHIC_FILL, boxShadow: `${HALO}, 0 0 0 3px ${SEVERITIES.warn.ink}` };
  }
  if (m.tone === 'broken') return { width: 10, height: 10, borderRadius: '50%', bgcolor: 'error.main', boxShadow: HALO };
  const d = on ? 10 : m.problem ? 8 : 6;
  return { width: d, height: d, borderRadius: '50%', bgcolor: on ? 'text.primary' : 'text.secondary', boxShadow: HALO };
};

export default function ReplayTimeline({ marks, duration, t, selected, onSeek }) {
  const max = Math.max(duration, 1);
  return (
    <Box sx={{ position: 'relative', mx: 0.75 }}>
      <Slider
        size="small"
        min={0}
        max={max}
        value={Math.min(t, max)}
        step={50}
        aria-label="Scrub the recording"
        onChange={(e, v) => onSeek(Number(v))}
        sx={{
          display: 'block',
          py: '12px',
          '& .MuiSlider-rail': { height: 4, opacity: 1, bgcolor: 'divider' },
          '& .MuiSlider-track': { height: 4, border: 0 },
          '& .MuiSlider-thumb': { width: 12, height: 12, zIndex: 2 },
        }}
      />
      <Box role="group" aria-label="Timeline" sx={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 0, pointerEvents: 'none' }}>
        {marks.map((m, i) => (
          <Tooltip key={`${m.kind}-${m.t_ms}-${i}`} title={m.label} placement="top" disableInteractive>
            <ButtonBase
              aria-label={m.label}
              onClick={() => onSeek(m.t_ms, m.row)}
              sx={{
                position: 'absolute',
                left: `${(m.t_ms / max) * 100}%`,
                top: 0,
                width: 20,
                height: 20,
                ml: '-10px',
                mt: '-10px',
                borderRadius: '50%',
                pointerEvents: 'auto',
                zIndex: m.problem ? 3 : 1,
                '&.Mui-focusVisible': { outline: '2px solid', outlineColor: 'primary.light' },
              }}
            >
              <Box component="span" sx={dotSx(m, selected === m.row && m.kind !== 'page')} />
            </ButtonBase>
          </Tooltip>
        ))}
      </Box>
    </Box>
  );
}

ReplayTimeline.propTypes = {
  duration: PropTypes.number.isRequired,
  marks: PropTypes.array.isRequired,
  onSeek: PropTypes.func.isRequired,
  selected: PropTypes.number,
  t: PropTypes.number.isRequired,
};
