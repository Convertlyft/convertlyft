import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import { DESTINATION_KINDS, KIND_COPY, kindAvailability } from '../../internals/destinations-logic';
import KindMark from './KindMark';

/**
 * ADD A PLACE — shown while nothing is set up (app audit 2026-09-30). Four rows in
 * the Connections anatomy: the mark, the name, one sentence of what arrives, one
 * line on how it connects, and one button named for its action. The first kind the
 * server offers gets the only contained button on the page. A kind this site cannot
 * offer keeps its row, loses its button and says so in one grey line.
 */
export default function AddPlaceCard({ capability, open, canChange, onOpen, onShowFormat, renderPanel }) {
  const offered = DESTINATION_KINDS.filter((k) => kindAvailability(capability, k).available);
  return (
    <Card variant="outlined" component="section" aria-labelledby="add-place-h">
      <CardContent>
        <Typography id="add-place-h" component="h3" variant="subtitle1" sx={{ mb: 0.5 }}>
          Add a place
        </Typography>
        {DESTINATION_KINDS.map((kind, i) => {
          const copy = KIND_COPY[kind];
          const { available, line } = kindAvailability(capability, kind);
          return (
            <Box key={kind} sx={{ py: 1.75, borderTop: i ? 1 : 0, borderColor: 'divider' }}>
              <Box
                sx={{
                  display: 'grid',
                  gap: { xs: 1, md: 2 },
                  alignItems: 'center',
                  gridTemplateColumns: { xs: 'auto minmax(0, 1fr)', md: 'auto minmax(0, 1fr) auto' },
                  gridTemplateAreas: { xs: '"mark text" "act act"', md: '"mark text act"' },
                }}
              >
                <Box sx={{ gridArea: 'mark', alignSelf: 'start' }}>
                  <KindMark kind={kind} />
                </Box>
                <Box sx={{ gridArea: 'text', minWidth: 0 }}>
                  <Typography variant="subtitle2">{copy.label}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>
                    {copy.what}
                  </Typography>
                  <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                    {!available ? line : kind === 'webhook' ? (
                      <>
                        The format is under{' '}
                        <Link component="button" type="button" variant="caption" onClick={onShowFormat}>
                          What a message looks like
                        </Link>
                        .
                      </>
                    ) : (
                      copy.how
                    )}
                  </Typography>
                </Box>
                <Box sx={{ gridArea: 'act', justifySelf: { xs: 'stretch', md: 'end' } }}>
                  {available && canChange && open !== kind && (
                    <Button
                      size="small"
                      variant={kind === offered[0] ? 'contained' : 'outlined'}
                      aria-expanded={false}
                      onClick={() => onOpen(kind)}
                      sx={{ width: { xs: '100%', md: 'auto' }, minHeight: { xs: 44, md: 'auto' }, whiteSpace: 'nowrap' }}
                    >
                      {copy.button}
                    </Button>
                  )}
                </Box>
              </Box>
              {open === kind && renderPanel(kind)}
            </Box>
          );
        })}
      </CardContent>
    </Card>
  );
}

AddPlaceCard.propTypes = {
  canChange: PropTypes.bool,
  capability: PropTypes.object,
  onOpen: PropTypes.func.isRequired,
  onShowFormat: PropTypes.func,
  open: PropTypes.string,
  renderPanel: PropTypes.func.isRequired,
};
