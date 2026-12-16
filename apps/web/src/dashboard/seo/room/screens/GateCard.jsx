import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';

/**
 * Draft-path A1 (2026-10-19): what the claim check blanked or left out of this draft, and why, so the owner can fill
 * each gap knowingly (the writer's sentence is shown beside its slot).
 */
export function GateCard({ gate }) {
  const blanked = gate?.blanked ?? [];
  const dropped = gate?.dropped ?? [];
  if (!blanked.length && !dropped.length) return null;
  return (
    <Card variant="outlined" sx={{ p: 2 }} aria-label="What the check changed">
      <Typography component="h2" sx={{ fontWeight: 600, mb: 1 }}>
        {blanked.length} {blanked.length === 1 ? 'line' : 'lines'} blanked{dropped.length ? `, ${dropped.length} left out` : ''}: why
      </Typography>
      <Stack component="ul" spacing={1} sx={{ m: 0, pl: 2.5 }}>
        {blanked.map((b) => (
          <Typography component="li" variant="body2" key={`${b.field}:${b.original}`}>
            “{b.original}” <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>became {b.slot}: {b.reason}.</Typography>
          </Typography>
        ))}
        {dropped.map((x) => (
          <Typography component="li" variant="body2" key={`${x.field}:${x.text}`}>
            “{x.text}” <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>was left out: {x.reason}.</Typography>
          </Typography>
        ))}
      </Stack>
    </Card>
  );
}
GateCard.propTypes = { gate: PropTypes.object };
