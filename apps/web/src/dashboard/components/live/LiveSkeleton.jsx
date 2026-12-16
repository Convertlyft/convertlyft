import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import useMediaQuery from '@mui/material/useMediaQuery';
import { CARDS_GRID_SX } from './LiveCards';

// Waiting for the first answer: the boxes the page is about to fill — four
// cards and five visit rows — so nothing jumps when the data lands. The error
// branch never shows this: "we can't reach it" is a fact, not a delay.

const ROWS = [0, 1, 2, 3, 4];

export default function LiveSkeleton() {
  const wide = useMediaQuery((t) => t.breakpoints.up('lg'), { noSsr: true });
  return (
    <Box aria-busy="true" sx={{ display: 'grid', gap: 2 }}>
      <Box sx={CARDS_GRID_SX}>
        {['62%', '48%', '58%', '52%'].map((w) => (
          <Card key={w} variant="outlined" sx={{ p: { xs: 2, sm: 2.5 }, gap: 0.5 }}>
            <Skeleton width={w} />
            <Skeleton width="28%" height={32} />
            <Skeleton width="72%" />
          </Card>
        ))}
      </Box>
      <Card variant="outlined" sx={{ p: 0, gap: 0, overflow: 'clip' }}>
        <Box sx={{ px: 2, pt: 2, pb: 1.5 }}>
          <Skeleton width={120} height={24} />
          <Skeleton width={260} sx={{ maxWidth: '100%' }} />
        </Box>
        {wide ? (
          <Table size="small" sx={{ tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: 152 }} />
              <col />
              <col style={{ width: 248 }} />
              <col style={{ width: 180 }} />
              <col style={{ width: 72 }} />
            </colgroup>
            <TableHead>
              <TableRow>
                <TableCell>When</TableCell>
                <TableCell>Last page</TableCell>
                <TableCell>What they did</TableCell>
                <TableCell>Where</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {ROWS.map((k) => (
                <TableRow key={k}>
                  <TableCell><Skeleton width={88} /></TableCell>
                  <TableCell><Skeleton width="55%" /></TableCell>
                  <TableCell><Skeleton width="70%" /></TableCell>
                  <TableCell><Skeleton width={96} /></TableCell>
                  <TableCell />
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          ROWS.map((k) => (
            <Box key={k} sx={{ px: 2, py: 1.5, borderTop: '1px solid', borderColor: 'divider' }}>
              <Skeleton width="40%" />
              <Skeleton width="70%" />
              <Skeleton width="55%" />
            </Box>
          ))
        )}
      </Card>
    </Box>
  );
}
