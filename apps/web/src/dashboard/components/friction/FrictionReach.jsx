import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Grid from '@mui/material/Grid';
import Typography from '@mui/material/Typography';
import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import { EVIDENCE_WORDS } from '../../internals/evidence';
import { KINDS, limitLine, tile } from '../../internals/frictionPage';
import { EVIDENCE } from '../../../../../../packages/db/src/owner-words';

/**
 * A3, A4 and the two tiles. The reach sentence is visits out of visits, with
 * the evidence class beside it; the line under it defines both kinds and says
 * what was left out, in the same breath. The tiles are shares of visits and
 * also the list's filter (aria-pressed, kept in the URL as &event=).
 */

const block = { display: 'block' };

function Tile({ t, pressed, onKind }) {
  if (t.none) {
    return (
      <Card variant="outlined" sx={{ p: { xs: 2, md: 2.5 }, height: '100%' }}>
        <Typography variant="subtitle2" component="p" sx={{ fontWeight: 500 }}>
          {t.name}
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          None in this period.
        </Typography>
      </Card>
    );
  }
  const what = t.kind === 'dead_click' ? 'clicks that did nothing' : 'repeated clicks';
  return (
    <Card variant="outlined" sx={{ p: 0, height: '100%', outline: pressed ? '2px solid' : 'none', outlineColor: 'primary.main', outlineOffset: -1 }}>
      <ButtonBase
        aria-pressed={pressed}
        title={pressed ? 'Show both kinds' : `Show only pages with ${what}`}
        onClick={() => onKind?.(pressed ? null : t.kind)}
        sx={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'stretch',
          textAlign: 'left',
          width: '100%',
          height: '100%',
          p: { xs: 2, md: 2.5 },
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
        }}
      >
        {/* Inside a <button>: phrasing content only. */}
        <Box component="span" sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
          <Typography component="span" variant="subtitle2" sx={{ fontWeight: 500 }}>
            {t.name}
          </Typography>
          {pressed && <CheckRoundedIcon fontSize="small" sx={{ color: 'primary.main' }} aria-hidden="true" />}
        </Box>
        <Typography component="span" variant="h4" sx={{ ...block, fontSize: '1.5rem', fontWeight: 600, fontVariantNumeric: 'normal', lineHeight: 1.2, mt: 0.75 }}>
          {t.value}
        </Typography>
        <Typography component="span" variant="caption" sx={{ ...block, color: 'text.secondary', mt: 0.75 }}>
          {t.caption}
        </Typography>
      </ButtonBase>
    </Card>
  );
}

Tile.propTypes = { onKind: PropTypes.func, pressed: PropTypes.bool, t: PropTypes.object.isRequired };

export default function FrictionReach({ data, reach, kind, onKind }) {
  return (
    <>
      <Box sx={{ mt: { xs: 2, md: 2.5 } }}>
        <Typography
          variant="subtitle1"
          component="p"
          title={reach.overlap ?? undefined}
          sx={{ fontWeight: 700, lineHeight: 1.4, m: 0 }}
        >
          {reach.text}{' '}
          <Chip
            component="span"
            size="small"
            variant="outlined"
            label={EVIDENCE.measured}
            title={`Measured: ${EVIDENCE_WORDS.measured}, not estimated.`}
            sx={{ height: 20, fontSize: '0.6875rem', fontWeight: 500, verticalAlign: 'text-bottom', ml: 0.5 }}
          />
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.75, maxWidth: 760 }}>
          {limitLine(data)}
        </Typography>
      </Box>
      {!reach.clean && (
        <Grid container spacing={2} sx={{ mt: 2 }}>
          {KINDS.map((k) => (
            <Grid key={k} size={{ xs: 12, md: 6 }}>
              <Tile t={tile(k, data)} pressed={kind === k} onKind={onKind} />
            </Grid>
          ))}
        </Grid>
      )}
    </>
  );
}

FrictionReach.propTypes = {
  data: PropTypes.object.isRequired,
  kind: PropTypes.string,
  onKind: PropTypes.func,
  reach: PropTypes.shape({ clean: PropTypes.bool, overlap: PropTypes.string, text: PropTypes.string }).isRequired,
};
