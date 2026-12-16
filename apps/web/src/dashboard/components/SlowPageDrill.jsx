import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { pageDrill } from '../internals/healthPage';
import { TaskControl } from './WhatToFixPanel';

/**
 * One page with poor loads, opened (Site health → "Pages with poor loads").
 *
 * EVERY COUNT IS THAT PAGE'S OWN (fix batch modules 3-4, PR #360, kept). They
 * used to be rebuilt here from the 200 most recent very slow loads site-wide,
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * each line is the server's count over ALL of this page's poor loads in the
 * range (ANALYTICS_SQL `slowPages`), so it adds up to the row, and the loads
 * listed are this page's own most recent, each opening its visit.
 *
 * Redesigned (app audit 2026-09-30): what crossed the line and who hit it side
 * by side, phones and tablets counted together while iPhones were stored as
 * tablets, countries spelled out, and recent loads in plain words with only
 * the measures that crossed the line (healthPage.pageDrill). The footer offers
 * the same "Add a to-do" as the panel above when this is the page to start with.
 */
const H4 = { fontWeight: 600, m: 0 };
const LIST = { listStyle: 'none', m: '6px 0 0', p: 0 };

export default function SlowPageDrill({ page, from = null, to = null, onNavigate = null, task = null, id = undefined }) {
  const d = pageDrill(page, { from, to });
  return (
    <Box id={id} sx={{ px: { xs: 2, sm: 2.5 }, py: { xs: 1.75, sm: 2 }, bgcolor: 'action.hover', fontVariantNumeric: 'normal' }}>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) minmax(0, 1fr)' }, gap: { xs: 2, sm: 3 } }}>
        <Box>
          <Typography component="h4" variant="subtitle2" sx={H4}>What crossed the line</Typography>
          <Box component="ul" sx={LIST}>
            {d.crossed.map((line) => <Typography component="li" variant="body2" key={line} sx={{ lineHeight: 1.6 }}>{line}</Typography>)}
          </Box>
          {d.crossedNote && <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary' }}>{d.crossedNote}</Typography>}
        </Box>
        <Box>
          <Typography component="h4" variant="subtitle2" sx={H4}>Who hit them</Typography>
          <Box component="ul" sx={LIST}>
            {[d.visits, d.devices, d.countries, d.channels].filter(Boolean).map((line) => (
              <Typography component="li" variant="body2" key={line} sx={{ lineHeight: 1.6 }}>{line}</Typography>
            ))}
          </Box>
          <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary' }}>{d.note}</Typography>
        </Box>
      </Box>
      {d.recent.length > 0 && (
        <Box sx={{ mt: 2 }}>
          <Typography component="h4" variant="subtitle2" sx={H4}>Most recent poor loads</Typography>
          <Box component="ul" sx={{ ...LIST, mt: 0.5 }}>
            {d.recent.map((l) => (
              <Box
                component="li"
                key={`${l.sessionId}-${l.text}`}
                sx={{
                  display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'baseline' },
                  justifyContent: 'space-between', gap: { xs: 0, sm: 1.5 }, py: 0.75,
                  '& + li': { borderTop: 1, borderColor: 'divider' },
                }}
              >
                <Typography variant="body2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{l.text}</Typography>
                {l.sessionId && onNavigate && (
                  <Button
                    size="small"
                    onClick={() => onNavigate('sessions', { session: l.sessionId })}
                    sx={{ alignSelf: { xs: 'flex-start', sm: 'auto' }, ml: { xs: -1, sm: 0 }, minHeight: { xs: 44, sm: 0 }, whiteSpace: 'nowrap', color: 'text.primary', flexShrink: 0 }}
                  >
                    Open the visit
                  </Button>
                )}
              </Box>
            ))}
          </Box>
        </Box>
      )}
      {task && (
        <Box sx={{ display: 'flex', justifyContent: { xs: 'stretch', sm: 'flex-end' }, mt: 1, '& > *': { width: { xs: '100%', sm: 'auto' } } }}>
          <TaskControl item={task.item} tracked={task.tracked} ws={task.ws} onAdd={task.onAdd} />
        </Box>
      )}
    </Box>
  );
}

SlowPageDrill.propTypes = {
  from: PropTypes.string,
  id: PropTypes.string,
  onNavigate: PropTypes.func,
  page: PropTypes.shape({
    channels: PropTypes.object,
    countries: PropTypes.object,
    devices: PropTypes.object,
    overLine: PropTypes.object,
    poor: PropTypes.number,
    recent: PropTypes.array,
    visits: PropTypes.number,
  }).isRequired,
  task: PropTypes.shape({
    item: PropTypes.object.isRequired,
    onAdd: PropTypes.func,
    tracked: PropTypes.bool,
    ws: PropTypes.string,
  }),
  to: PropTypes.string,
};
