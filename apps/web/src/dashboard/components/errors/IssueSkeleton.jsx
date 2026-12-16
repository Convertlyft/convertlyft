import Box from '@mui/material/Box';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import { LOADING_LABEL } from '../../internals/errorsDetailWords';

// One error's page while it is read (error-detail redesign, change 11): the page's own shape — two title
// lines, three chip pills, the rail's three blocks, a 180 px chart and a stack box — not the generic tiles,
// so nothing jumps when it lands.

export default function IssueSkeleton() {
  const block = (w) => (
    <Box sx={{ p: 2, borderTop: '1px solid', borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
      <Skeleton variant="text" width={80} height={14} />
      <Skeleton variant="text" width={w} height={22} />
      <Skeleton variant="text" width="70%" />
    </Box>
  );
  return (
    <Box role="status" aria-busy="true" aria-label={LOADING_LABEL}>
      <Skeleton variant="text" width="70%" height={30} />
      <Skeleton variant="text" width="45%" height={16} />
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <Skeleton variant="rounded" width={120} height={24} sx={{ borderRadius: 12 }} />
        <Skeleton variant="rounded" width={72} height={24} sx={{ borderRadius: 12 }} />
        <Skeleton variant="text" width={96} />
      </Stack>
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'minmax(0, 1fr) 300px' }, gap: 2, mt: 2 }}>
        <Box sx={{ order: { xs: 1, md: 2 }, border: '1px solid', borderColor: 'divider', borderRadius: 1 }}>
          {block('50%')}
          {block('40%')}
          {block('60%')}
        </Box>
        <Box sx={{ order: { xs: 2, md: 1 } }}>
          <Skeleton variant="rounded" height={180} sx={{ mb: 2 }} />
          <Skeleton variant="rounded" height={160} />
        </Box>
      </Box>
    </Box>
  );
}
