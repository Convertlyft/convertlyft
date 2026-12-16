import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { SEVERITIES, tinted } from '../internals/severity';

// A FUNNEL THAT CAN'T COUNT ANYONE, where its count would be (fix batch m3–4,
// redesigned 2026-09-30). The sentence is funnelStore.brokenLine — which step,
// which event, what it costs and the near name the site does send — and widening
// the range cannot help, so the page never says so. Red, because red is broken,
// and the chip carries the words.
//
// "Edit it" opens the editor above; the one-press repair (funnelPage.repairFor)
// swaps a dead key for the site's own spelling ON SCREEN. Nothing is saved
// until Save — the caption says so — and the steps are counted as soon as they
// can count anyone.

export default function FunnelBroken({ line, editing, repair, onEdit, onRepair }) {
  return (
    <Box
      sx={{
        border: 1,
        borderColor: 'divider',
        borderLeft: '4px solid',
        borderLeftColor: SEVERITIES.broken.ink,
        borderRadius: 1.5,
        p: { xs: 1.5, sm: 2 },
      }}
    >
      <Chip size="small" label="can’t count" sx={{ ...tinted('broken'), height: 22 }} />
      <Typography variant="body1" sx={{ mt: 1 }}>
        {line}
        {editing && ' Change that step’s event in the editor above.'}
      </Typography>
      {(!editing || repair) && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 1.5, alignItems: { sm: 'center' } }}>
          {repair && (
            <Button size="small" variant="contained" onClick={onRepair} sx={{ alignSelf: 'flex-start' }}>
              {repair.label}
            </Button>
          )}
          {!editing && (
            <Button size="small" variant="outlined" onClick={onEdit} sx={{ alignSelf: 'flex-start' }}>
              Edit it
            </Button>
          )}
          {repair && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Nothing changes until you press Save.
            </Typography>
          )}
        </Stack>
      )}
    </Box>
  );
}

FunnelBroken.propTypes = {
  editing: PropTypes.bool,
  line: PropTypes.string.isRequired,
  onEdit: PropTypes.func,
  onRepair: PropTypes.func,
  repair: PropTypes.shape({ label: PropTypes.string }),
};
