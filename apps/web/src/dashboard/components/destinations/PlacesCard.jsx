import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { DESTINATION_KINDS, KIND_COPY, NOT_AVAILABLE, kindAvailability } from '../../internals/destinations-logic';
import { fmtCount } from '../../internals/destinations-view';
import KindMark from './KindMark';
import PlaceRow from './PlaceRow';

const FOOT = { email: 'Email', slack: 'Slack', telegram: 'Telegram', webhook: KIND_COPY.webhook.label };
const HEAD = ['Place', 'Sends', 'Last 7 days', 'Status', ''];

/**
 * WHERE FINDINGS GO — once at least one place is set up (app audit 2026-09-30). It
 * sits directly under the header, so "is each place getting them?" is answered on
 * the first screen, with "Add another place" at its foot.
 */
export default function PlacesCard({ data, canChange, open, onOpen, renderPanel, rowProps }) {
  const rows = data.destinations;
  const days = data.rules?.window_days;
  const hasTelegram = rows.some((r) => r.kind === 'telegram');
  return (
    <Card variant="outlined" component="section" aria-labelledby="where-h">
      <CardContent>
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 0.5 }}>
          <Typography id="where-h" component="h3" variant="subtitle1">
            Where to-dos go
          </Typography>
          <Chip size="small" label={fmtCount(rows.length)} />
        </Stack>
        <Box
          aria-hidden
          sx={{
            display: { xs: 'none', md: 'grid' },
            columnGap: 2,
            gridTemplateColumns: 'minmax(0, 30fr) minmax(180px, 16fr) minmax(0, 30fr) minmax(0, 12fr) 210px',
            pt: 1,
            pb: 0.5,
          }}
        >
          {HEAD.map((h, i) => (
            <Typography key={i} variant="caption" sx={{ color: 'text.secondary', fontWeight: 600 }}>
              {h === 'Last 7 days' && typeof days === 'number' ? `Last ${days} days` : h}
            </Typography>
          ))}
        </Box>
        {rows.map((row) => (
          <PlaceRow key={row.id} row={row} rules={data.rules} canChange={canChange} {...rowProps(row)} />
        ))}
        {canChange && (
          <Box sx={{ pt: 1.5, borderTop: 1, borderColor: 'divider' }}>
            <Box
              sx={{
                display: 'grid',
                alignItems: 'center',
                gap: 0.5,
                gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(5, max-content)' },
              }}
            >
              <Typography variant="caption" sx={{ color: 'text.secondary', gridColumn: { xs: '1 / -1', md: 'auto' }, mr: 1 }}>
                Add another place:
              </Typography>
              {DESTINATION_KINDS.map((kind) => {
                const available = kindAvailability(data.capability, kind).available;
                const taken = kind === 'telegram' && hasTelegram;
                const why = !available ? NOT_AVAILABLE : taken ? 'Telegram already has its one chat for this site.' : null;
                const button = (
                  <Button
                    size="small"
                    disabled={Boolean(why)}
                    aria-expanded={open === kind}
                    startIcon={<KindMark kind={kind} size={20} />}
                    onClick={() => onOpen(kind)}
                    sx={{ justifyContent: 'flex-start', whiteSpace: 'nowrap' }}
                  >
                    {FOOT[kind]}
                  </Button>
                );
                return why ? (
                  <Tooltip key={kind} title={why}>
                    <span>{button}</span>
                  </Tooltip>
                ) : (
                  <Box key={kind}>{button}</Box>
                );
              })}
            </Box>
            {open && renderPanel(open)}
          </Box>
        )}
      </CardContent>
    </Card>
  );
}

PlacesCard.propTypes = {
  canChange: PropTypes.bool,
  data: PropTypes.object.isRequired,
  onOpen: PropTypes.func.isRequired,
  open: PropTypes.string,
  renderPanel: PropTypes.func.isRequired,
  rowProps: PropTypes.func.isRequired,
};
