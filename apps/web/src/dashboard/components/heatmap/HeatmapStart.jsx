import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { cutMiddle } from '../../internals/homeFormat';
import { rangeText } from '../../internals/frictionPage';
import { busier, count, photoWord, startFoot } from '../../internals/heatmapPage';

/**
 * "Pick a page" (Heatmaps redesign, app audit 2026-09-30): arriving with no page
 * named shows the busiest pages by visits, each a link that opens it on its
 * busier device — one click, where the bare picker used to take three and
 * always asked for a computer. Each count opens its own device. Search looks
 * through every page with visits (GET /heatmap-list?q=), not only the 60 listed.
 */
const SHOWN = 15;
const HEAD = { lineHeight: 1.3, verticalAlign: 'bottom' };
const QUIET = { '&::before': { display: 'none' }, fontWeight: 400, '&:hover': { textDecoration: 'underline' } };

/** A link that navigates in place on a plain click, and is still a real link. */
function RowLink({ href, onOpen, children, sx, ...rest }) {
  return (
    <Link
      href={href}
      underline="none"
      onClick={(e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onOpen();
      }}
      sx={{ ...QUIET, ...sx }}
      {...rest}
    >
      {children}
    </Link>
  );
}
RowLink.propTypes = { children: PropTypes.node, href: PropTypes.string, onOpen: PropTypes.func, sx: PropTypes.object };

export default function HeatmapStart({ list, from, to, typed, onType, hrefFor, onOpen }) {
  const [all, setAll] = React.useState(false);
  const pages = list?.pages ?? [];
  const searching = Boolean(typed.trim());
  const rows = searching || all ? pages : pages.slice(0, SHOWN);
  const paths = pages.map((p) => p.path);
  const open = (p, dev) => () => onOpen(p, dev);
  const countCell = (p, k, dev) => (Number(p[k]) > 0
    ? <RowLink href={hrefFor(p.path, dev)} onOpen={open(p.path, dev)} aria-label={`${count(p[k])} on ${dev === 'mobile' ? 'a phone or tablet' : 'a computer'}, ${p.path}`}>{count(p[k])}</RowLink>
    : <Box component="span" sx={{ color: 'text.secondary' }}>0</Box>);
  return (
    <Card variant="outlined" component="section" aria-labelledby="hm-pick-h" sx={{ mt: 2, p: { xs: 2, sm: 2.5 } }}>
      <Typography component="h3" id="hm-pick-h" variant="subtitle2" sx={{ fontWeight: 600 }}>
        Pick a page
      </Typography>
      <Typography variant="body2" sx={{ mt: 0.25, maxWidth: '80ch' }}>
        Choose a page to see how far people get down it and what they tap. Busiest first, both devices counted, {rangeText(from, to)}.
      </Typography>
      <TextField
        type="search"
        size="small"
        value={typed}
        onChange={(e) => onType(e.target.value)}
        placeholder={list ? `Search all ${count(list.pagesTotal)} ${Number(list.pagesTotal) === 1 ? 'page' : 'pages'}` : 'Search pages'}
        slotProps={{ htmlInput: { 'aria-label': 'Search pages' } }}
        sx={{ width: { xs: '100%', sm: 420 }, mt: 1.75, mb: 1.5 }}
      />
      {!list ? (
        <Box role="status" aria-busy="true" aria-label="Loading the busiest pages">
          {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} variant="rounded" height={28} sx={{ mt: i ? 1 : 0 }} />)}
        </Box>
      ) : rows.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', py: 1.5 }}>
          No page with visits in these dates matches “{typed.trim()}”.
        </Typography>
      ) : (
        <>
          <Table size="small" sx={{ display: { xs: 'none', sm: 'table' }, tableLayout: 'fixed' }}>
            <TableHead>
              <TableRow>
                <TableCell sx={HEAD}>Page</TableCell>
                <TableCell align="right" sx={{ ...HEAD, width: { sm: 120, md: 230 } }}>Visits on a phone or tablet</TableCell>
                <TableCell align="right" sx={{ ...HEAD, width: { sm: 110, md: 190 } }}>Visits on a computer</TableCell>
                <TableCell sx={{ ...HEAD, width: 120 }}>Photo</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((p) => (
                <TableRow key={p.path} hover>
                  <TableCell sx={{ fontFamily: 'monospace', fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    <RowLink href={hrefFor(p.path, busier(p))} onOpen={open(p.path, busier(p))} title={p.path}>
                      {cutMiddle(p.path, 56, paths)}
                    </RowLink>
                  </TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{countCell(p, 'phone', 'mobile')}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{countCell(p, 'computer', 'desktop')}</TableCell>
                  <TableCell sx={{ color: 'text.secondary' }}>{photoWord(p)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {/* At phone width each row is two lines: the whole path, then its counts. */}
          <Box component="ul" sx={{ display: { xs: 'block', sm: 'none' }, m: 0, p: 0, listStyle: 'none', border: 1, borderColor: 'divider', borderRadius: 1 }}>
            {rows.map((p, i) => (
              <Box component="li" key={p.path} sx={{ borderTop: i ? 1 : 0, borderColor: 'divider' }}>
                <RowLink href={hrefFor(p.path, busier(p))} onOpen={open(p.path, busier(p))} sx={{ display: 'block', px: 1.75, py: 1.25, color: 'inherit' }}>
                  <Box component="span" sx={{ display: 'block', fontFamily: 'monospace', fontSize: 13, lineHeight: 1.45, overflowWrap: 'anywhere', color: 'primary.main' }}>
                    {p.path}
                  </Box>
                  <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                    {`${count(p.phone)} on a phone or tablet · ${count(p.computer)} on a computer · photo: ${photoWord(p).toLowerCase()}`}
                  </Typography>
                </RowLink>
              </Box>
            ))}
          </Box>
        </>
      )}
      {list && (
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 2, rowGap: 0.5, mt: 1.25 }}>
          {!searching && !all && pages.length > SHOWN && (
            <Button size="small" variant="text" onClick={() => setAll(true)} sx={{ ml: -1 }}>
              {`Show ${count(pages.length - SHOWN)} more`}
            </Button>
          )}
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {searching
              ? `${count(list.matched)} of ${count(list.pagesTotal)} pages match${Number(list.matched) > pages.length ? `; the ${count(pages.length)} busiest are listed` : ''}.`
              : startFoot(list)}
          </Typography>
        </Box>
      )}
    </Card>
  );
}

HeatmapStart.propTypes = {
  from: PropTypes.string,
  hrefFor: PropTypes.func.isRequired,
  list: PropTypes.object,
  onOpen: PropTypes.func.isRequired,
  onType: PropTypes.func.isRequired,
  to: PropTypes.string,
  typed: PropTypes.string.isRequired,
};
