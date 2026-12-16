import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES, WARN_GRAPHIC_FILL, tinted } from '../internals/severity';
import HealthSpark from './HealthSpark';

/**
 * One measure, as the typical visitor gets it (Site health redesign, app audit
 * 2026-09-30). Plain name first and the Google code second; the reading and
 * its verdict word as a chip (green good, amber needs work, red poor — label
 * and colour together, voice.md), or a neutral "Too few to judge" under the
 * floor; an 8px bar that rates every load (the old "Every page load, rated"
 * chart, merged in); the shares, Google's limits and the count in words. Not
 * clickable: everything it knows is on it. At phone width it is one row of a
 * shared card, and its daily line is left out.
 *
 * `tile` is healthPage.vitalTile(); `spark` is healthPage.sparkSeries() or null.
 */

const CHIP_SEVERITY = { good: 'win', mid: 'warn', poor: 'broken' };
// Amber is a large graphic fill here, never text (severity.js WARN_GRAPHIC_FILL).
const BAR = [
  ['good', 'success.main'],
  ['mid', WARN_GRAPHIC_FILL],
  ['poor', 'error.main'],
];

function RatingBar({ tile }) {
  if (!BAR.some(([k]) => tile.ratings[k] > 0)) return null;
  return (
    <Box
      role="img"
      aria-label={tile.barLabel}
      sx={{
        display: 'flex', gap: '1px', height: 8, mt: 1.5, borderRadius: '4px', overflow: 'hidden', bgcolor: 'divider',
        // Under the floor the bar only shows how the few loads split: half strength, never a verdict.
        opacity: tile.judged ? 1 : 0.5,
      }}
    >
      {BAR.map(([k, fill]) => (tile.ratings[k] > 0 ? <Box key={k} sx={{ flex: `${tile.ratings[k]} 0 0`, minWidth: 2, bgcolor: fill }} /> : null))}
    </Box>
  );
}
RatingBar.propTypes = { tile: PropTypes.object.isRequired };

function Caption({ children, sx = {}, ...rest }) {
  return (
    <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary', ...sx }} {...rest}>
      {children}
    </Typography>
  );
}
Caption.propTypes = { children: PropTypes.node, sx: PropTypes.object };

export default function VitalTile({ tile, spark = null, sparkColor, priorLabel = null }) {
  const chip = tile.judged
    ? <Chip size="small" label={tile.chip} sx={tinted(CHIP_SEVERITY[tile.rate])} />
    : <Chip size="small" variant="outlined" label={tile.chip} />;
  return (
    <Box
      sx={{
        display: 'flex', flexDirection: 'column', minWidth: 0, bgcolor: 'background.paper',
        p: { xs: '14px 16px', sm: 2 },
        border: { xs: 0, sm: '1px solid' }, borderColor: { sm: 'divider' }, borderRadius: { xs: 0, sm: 1 },
        '& + &': { borderTop: { xs: '1px solid' }, borderTopColor: { xs: 'divider' } },
      }}
    >
      <Box sx={{ display: 'flex', flexDirection: { xs: 'row', sm: 'column' }, justifyContent: 'space-between', alignItems: { xs: 'flex-start', sm: 'stretch' }, gap: { xs: 1.5, sm: 0 } }}>
        <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 600, m: 0 }}>
          {tile.name}
          <Box component="span" sx={{ fontWeight: 400, fontSize: 12, color: 'text.secondary' }}>{` · ${tile.code}`}</Box>
        </Typography>
        <Stack direction="row" sx={{ alignItems: 'center', flexWrap: { xs: 'nowrap', sm: 'wrap' }, gap: '4px 8px', mt: { sm: 0.75 }, flexShrink: 0 }}>
          <Typography component="p" sx={{ m: 0, fontWeight: 650, fontSize: { xs: 20, sm: 24 }, lineHeight: 1.2, letterSpacing: '-0.01em', color: tile.judged ? 'text.primary' : 'text.secondary' }}>
            {tile.value}
          </Typography>
          {chip}
        </Stack>
      </Box>
      {tile.was && <Caption>{tile.was}</Caption>}
      {tile.change && <Caption sx={{ color: SEVERITIES[tile.change.tone].ink, fontWeight: 500 }}>{tile.change.text}</Caption>}
      <RatingBar tile={tile} />
      {tile.shares && <Caption>{tile.shares}</Caption>}
      <Caption>{tile.limits}</Caption>
      <Caption title={tile.countFull}>{tile.count}</Caption>
      {tile.oldNote && <Caption>{tile.oldNote}</Caption>}
      {spark && (
        <Box sx={{ display: { xs: 'none', sm: 'flex' }, flexDirection: 'column', flexGrow: 1 }}>
          <HealthSpark series={spark} color={sparkColor} label={tile.name} priorLabel={priorLabel} />
        </Box>
      )}
    </Box>
  );
}

VitalTile.propTypes = {
  priorLabel: PropTypes.string,
  spark: PropTypes.object,
  sparkColor: PropTypes.string.isRequired,
  tile: PropTypes.shape({
    barLabel: PropTypes.string,
    change: PropTypes.shape({ text: PropTypes.string, tone: PropTypes.string }),
    chip: PropTypes.string,
    code: PropTypes.string.isRequired,
    count: PropTypes.string.isRequired,
    countFull: PropTypes.string.isRequired,
    judged: PropTypes.bool.isRequired,
    limits: PropTypes.string.isRequired,
    name: PropTypes.string.isRequired,
    oldNote: PropTypes.string,
    rate: PropTypes.string.isRequired,
    ratings: PropTypes.object.isRequired,
    shares: PropTypes.string,
    value: PropTypes.string.isRequired,
    was: PropTypes.string,
  }).isRequired,
};
