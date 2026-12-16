import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import { VISIT_FLOOR, biggestDrop, count, reachCardCaption, reachRows, share } from '../../internals/heatmapPage';

/**
 * "How far down visits got" (Heatmaps redesign): measured scroll reach, from
 * the scroll milestones and the deepest point each visit sent on leaving. It
 * replaces "Activity thins out around X% down the page", which read pointer
 * movement, not scrolling. Under 50 visits it gives counts, not shares. With a
 * photo each row is a button that puts its line on the photo in view.
 *
 * Sticky beside the long photo from `md` (critic polish): only this card, so
 * the taps card scrolls on under it.
 */
const NUM = { whiteSpace: 'nowrap', fontVariantNumeric: 'normal' };

export default function HeatmapReach({ reach, d, photo, focus, onRow }) {
  if (!reach) {
    return (
      <Card role="status" variant="outlined" aria-busy="true" aria-label="Loading how far down visits got" sx={{ p: 2.5 }}>
        <Skeleton variant="rounded" width="60%" height={18} />
        {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} variant="rounded" height={24} sx={{ mt: 1 }} />)}
      </Card>
    );
  }
  const rows = reachRows(reach);
  const above = rows[0].visits >= VISIT_FLOOR;
  const drop = above ? biggestDrop(rows) : null;
  return (
    <Card
      variant="outlined"
      component="section"
      aria-labelledby="hm-reach-h"
      sx={{ p: { xs: 2, sm: 2.5 }, position: { md: 'sticky' }, top: { md: 16 }, zIndex: 1, bgcolor: 'background.paper' }}
    >
      <Typography component="h3" id="hm-reach-h" variant="subtitle2" sx={{ fontWeight: 600 }}>
        How far down visits got
      </Typography>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.25, mb: 1.5 }}>
        {reachCardCaption(reach, d, photo)}
        {/* CVL-577: the visits counted here, the taps and the page list leave both out (heatmap-sql.mjs). */}
        {' Bots and your team’s own visits are left out.'}
      </Typography>
      <Table size="small" sx={{ tableLayout: 'fixed' }}>
        <TableHead>
          <TableRow>
            <TableCell>Got to</TableCell>
            <TableCell align="right" sx={{ width: { xs: 84, sm: 96 } }}>Visits</TableCell>
            {above && <TableCell align="right" sx={{ width: { xs: 64, sm: 76 } }}>Share</TableCell>}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((r, i) => [
            drop && drop.at === i ? (
              <TableRow key={`drop-${i}`}>
                <TableCell colSpan={above ? 3 : 2} sx={{ py: 0.5, bgcolor: 'background.default', color: 'text.secondary', fontSize: 12 }}>
                  <Box component="span" sx={{ fontWeight: 600, color: 'text.primary' }}>{count(drop.n)}</Box>
                  {' stopped between these two — the biggest drop'}
                </TableCell>
              </TableRow>
            ) : null,
            <TableRow key={r.name} selected={focus === i} sx={{ height: 36 }}>
              <TableCell>
                {photo ? (
                  <ButtonBase onClick={() => onRow(i)} title="Show it on the photo" sx={{ font: 'inherit', textAlign: 'left', borderRadius: 0.5, minHeight: 24, '&:hover': { textDecoration: 'underline' } }}>
                    {r.name}
                  </ButtonBase>
                ) : (
                  r.name
                )}
              </TableCell>
              <TableCell align="right" sx={NUM}>{count(r.visits)}</TableCell>
              {above && <TableCell align="right" sx={NUM}>{share(r.visits, rows[0].visits)}</TableCell>}
            </TableRow>,
          ])}
        </TableBody>
      </Table>
    </Card>
  );
}

HeatmapReach.propTypes = {
  d: PropTypes.object.isRequired,
  focus: PropTypes.number,
  onRow: PropTypes.func,
  photo: PropTypes.bool,
  reach: PropTypes.object,
};
