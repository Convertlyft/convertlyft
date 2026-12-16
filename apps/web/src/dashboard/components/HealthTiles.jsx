import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useTheme } from '@mui/material/styles';
import { VITAL_KEYS } from '../internals/healthReport';
import { sparkSeries, vitalTile } from '../internals/healthPage';
import VitalTile from './VitalTile';

/**
 * "How fast for the typical visitor" (Site health redesign, section C): five
 * measures in the order LCP, INP, CLS, FCP, TTFB. In compare mode one
 * "Compare to: <dates>" pill sits beside the heading (Shopify's pattern,
 * errors-room-2026-09-25.md §13.1), each tile says what it was then, and the
 * prior window is a dotted line on the same scale. At phone width the five
 * become rows of one card.
 */
export default function HealthTiles({ data, prior = null, priorLabel = null, note = null }) {
  const theme = useTheme();
  const sparkColor = (theme.vars || theme).palette.primary.main;
  const shownPrior = prior && priorLabel ? prior : null;
  return (
    <Box component="section" aria-labelledby="health-speed-h">
      <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px 12px' }}>
        <Typography component="h3" variant="subtitle2" id="health-speed-h" sx={{ fontWeight: 600 }}>
          How fast for the typical visitor
        </Typography>
        {priorLabel && <Chip size="small" variant="outlined" label={`Compare to: ${priorLabel}`} />}
      </Stack>
      <Typography variant="caption" sx={{ display: 'block', mt: 0.25, maxWidth: '90ch', color: 'text.secondary' }}>
        Each reading is the value 3 in 4 page loads beat (a time, or for the layout, how far it moved). Google judges
        a site by that reading and wants it in the good range. The bar under it rates every load.
        {shownPrior ? ` The dotted line is ${priorLabel}.` : ''}
      </Typography>
      {note && <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>{note}</Typography>}
      <Box
        sx={{
          display: { xs: 'block', sm: 'grid' },
          gridTemplateColumns: { sm: 'repeat(3, minmax(0, 1fr))', lg: 'repeat(5, minmax(0, 1fr))' },
          gap: 2,
          mt: 1.5,
          border: { xs: '1px solid', sm: 0 },
          borderColor: { xs: 'divider' },
          borderRadius: { xs: 1, sm: 0 },
          overflow: { xs: 'hidden', sm: 'visible' },
        }}
      >
        {VITAL_KEYS.map((k) => (
          <VitalTile
            key={k}
            tile={vitalTile(data, k, { prior: shownPrior, priorLabel })}
            spark={sparkSeries(data, k, shownPrior)}
            sparkColor={sparkColor}
            priorLabel={priorLabel}
          />
        ))}
      </Box>
    </Box>
  );
}

HealthTiles.propTypes = {
  data: PropTypes.object.isRequired,
  note: PropTypes.string,
  prior: PropTypes.object,
  priorLabel: PropTypes.string,
};
