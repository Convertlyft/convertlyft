import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';

// CVL-388 S16: saved funnels that use something the site has never sent. They can never count anyone,
// so they are not tabs; each says why, and "Edit it" opens it with the step to fix and its repair.
export default function FunnelNeedsFixing({ items, onEdit, onDelete, busy }) {
  if (!items?.length) return null;
  return (
    <Card variant="outlined" sx={{ p: { xs: 2, sm: 2.5 } }} aria-labelledby="funnels-needs-fixing">
      <Typography id="funnels-needs-fixing" component="h3" variant="subtitle1" sx={{ fontWeight: 600 }}>
        {FUNNEL_WORDS.needsFixing}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>{FUNNEL_WORDS.needsFixingNote}</Typography>
      <Stack spacing={1.5} component="ul" sx={{ listStyle: 'none', p: 0, m: 0 }}>
        {items.map((f) => (
          <Stack
            key={f.id}
            component="li"
            data-funnel-fix={f.id}
            direction={{ xs: 'column', sm: 'row' }}
            spacing={1}
            sx={{ justifyContent: 'space-between', alignItems: { sm: 'center' } }}
          >
            <div>
              <Typography variant="body2" sx={{ fontWeight: 600 }}>{f.name}</Typography>
              <Typography variant="body2" sx={{ color: 'text.secondary' }}>{f.line}</Typography>
            </div>
            <Stack direction="row" spacing={1} sx={{ flexShrink: 0 }}>
              <Button size="small" variant="outlined" disabled={busy} onClick={() => onEdit(f.id)} sx={{ minHeight: 44 }}>
                {FUNNEL_WORDS.editIt}
              </Button>
              <Button size="small" color="error" disabled={busy} onClick={() => onDelete(f.id)} sx={{ minHeight: 44 }}>
                Delete
              </Button>
            </Stack>
          </Stack>
        ))}
      </Stack>
    </Card>
  );
}

FunnelNeedsFixing.propTypes = {
  busy: PropTypes.bool,
  items: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string, name: PropTypes.string, line: PropTypes.string })),
  onDelete: PropTypes.func.isRequired,
  onEdit: PropTypes.func.isRequired,
};
