import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';

/**
 * The redesigned Analytics page while /analytics is on its way (app audit
 * 2026-09-30): the totals' skeleton is the shape of the finished tiles and says
 * it is busy. CVL-624: nothing below the tiles is drawn until the read lands, so
 * the room does not jump when it does.
 */

export function TilesSkeleton() {
  return (
    <Box role="status" aria-busy="true" aria-label="Loading the totals for these dates" sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: { xs: 1, sm: 2 } }}>
      {[0, 1, 2].map((i) => (
        // CVL-614 #15: as tall as a tile with its "was …" line (129px at 390, 127 at a desk, measured 10-30), so the room
        // does not move when the totals land.
        <Card key={i} variant="outlined" sx={{ gap: 0, px: { xs: 1.25, sm: 2.5 }, py: { xs: 1.5, sm: 2 }, minHeight: { xs: 129, sm: 127 } }}>
          <Skeleton variant="text" width="40%" />
          <Skeleton variant="rounded" width="48%" height={26} sx={{ my: 0.75 }} />
          <Skeleton variant="text" width="70%" />
        </Card>
      ))}
    </Box>
  );
}
