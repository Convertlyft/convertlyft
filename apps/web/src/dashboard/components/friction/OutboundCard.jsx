import PropTypes from 'prop-types';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import TableScroll from '../TableScroll';
import { fullNumber } from '../../internals/homeFormat';

/**
 * The Outbound clicks card, moved out of the old FrictionSection unchanged but for
 * its numbers' separators. Links that took people off the site are not friction,
 * and the redesign gives them to Analytics (module 4); the brief says not to
 * delete the card until Analytics shows them, because this page is the only
 * place they appear today. When it does, delete this file and the `outbound`
 * field of GET /friction (friction-sql.mjs).
 */

function decodeHref(href) {
  try {
    return decodeURIComponent(href.replace(/^https?:\/\//, ''));
  } catch {
    return href;
  }
}

export default function OutboundCard({ outbound }) {
  const total = outbound.reduce((a, o) => a + o.n, 0);
  return (
    <Card component="section" variant="outlined" aria-label="Outbound clicks" sx={{ mt: 2 }}>
      <CardContent>
        <Typography component="h3" variant="subtitle2" gutterBottom>
          Outbound clicks
        </Typography>
        <Stack direction="row" sx={{ alignItems: 'center', gap: 1, mb: 1 }}>
          <Typography variant="h4" component="p">
            {fullNumber(total)}
          </Typography>
          <Chip size="small" color="default" label="clicks leaving the site" />
        </Stack>
        {outbound.length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>
            No outbound clicks in this range.
          </Typography>
        ) : (
          <TableScroll label="Outbound clicks">
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell>Destination</TableCell>
                  <TableCell align="right">Clicks</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {outbound.map((o, i) => (
                  <TableRow key={i}>
                    <TableCell title={o.href} sx={{ maxWidth: 280, overflowWrap: 'anywhere' }}>
                      {/* CVL-580: the whole address, wrapped; it was cut to one line. */}
                      <Typography variant="body2">
                        {decodeHref(o.href ?? '')}
                      </Typography>
                      {o.path && (
                        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                          mostly from {o.path}
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell align="right">{fullNumber(o.n)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableScroll>
        )}
      </CardContent>
    </Card>
  );
}

OutboundCard.propTypes = { outbound: PropTypes.array.isRequired };
