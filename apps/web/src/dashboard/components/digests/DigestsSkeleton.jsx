import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import { useReducedMotion } from '../../internals/reduced-motion';
import { ROW_GRID } from './DigestDayList';

// WHILE THE DAYS ARE ON THEIR WAY (Digests redesign): six rows in the day list's own shape — a date,
// one or two chips, the delivery line — not the table the page never draws. The failure is a
// sentence with "Try again" (LiveState), never a skeleton.
const ROWS = [[96, 60], [128, 44], [72, 0], [110, 52], [84, 0], [96, 48]];

export default function DigestsSkeleton() {
  const animation = useReducedMotion() ? false : 'wave';
  return (
    <Card role="status" variant="outlined" aria-busy="true" aria-label="Loading emails" sx={{ p: 0, '& > div + div': { borderTop: 1, borderColor: 'divider' } }}>
      {ROWS.map(([a, b], k) => (
        <Box key={k} aria-hidden="true" sx={ROW_GRID}>
          <Skeleton animation={animation} variant="text" width={k % 2 ? 76 : 88} sx={{ gridArea: 'date' }} />
          <Box sx={{ gridArea: 'sum', display: 'flex', gap: 1 }}>
            <Skeleton animation={animation} variant="rounded" width={a} height={20} sx={{ borderRadius: 999 }} />
            {b > 0 && <Skeleton animation={animation} variant="rounded" width={b} height={20} sx={{ borderRadius: 999 }} />}
          </Box>
          <Box sx={{ gridArea: 'del', display: 'flex', justifyContent: { xs: 'flex-start', md: 'flex-end' } }}>
            <Skeleton animation={animation} variant="text" width={k % 3 ? 168 : 196} />
          </Box>
        </Box>
      ))}
    </Card>
  );
}
