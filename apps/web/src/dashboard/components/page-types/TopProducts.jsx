import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Collapse from '@mui/material/Collapse';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ExpandLessRoundedIcon from '@mui/icons-material/ExpandLessRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import TableScroll from '../TableScroll';
import { useLiveJson } from '../../internals/useLiveJson';
import {
  ARROW, COL_ADDED, COL_CATEGORY, COL_CONVERSIONS, COL_PRICE, COL_PRODUCT, COL_VIEWS, NO_PRICE, TOP_INTRO, TOP_TITLE, TRY_AGAIN,
  addedLine, addressesToggle, estimatedNotCounted, notCountedLine, showMore, showingOf, startedConvertedLine, topCantLoad, topListed, topLoading, topTableLabel,
  viewsLine,
} from '../../internals/pageTypesCopy';
import { topProductsModel } from '../../internals/topProducts';

/**
 * TOP PRODUCTS AND TOP CATEGORY PAGES (Page types epic, slice PT12), inside the Product pages and
 * Category pages tables of the Page types room. One row per product — its name and price from the
 * page's own markup, or its address when it has none — ranked by page views, with the visits that added
 * it to cart and the conversions of the visits that started on it, each beside its denominator. Only
 * Confirmed pages and pages a platform convention makes certain are counted. The rest are said apart:
 * Needs-you pages as "N pages not counted — sort them →" (owner ruling F-Q9), into the Needs you lane;
 * Estimated pages without a platform convention as "N Estimated pages aren't counted until you confirm
 * them", which takes focus to the type's own pages below, where each is confirmed. A table from lg up; below lg each row
 * is a block of words. Every number is the /top-products payload's (internals/topProducts.js).
 */

const PAGE = 10;

const TABLE_SX = {
  '& table': { tableLayout: 'fixed' },
  '& td, & th': { px: 1.5, verticalAlign: 'top' },
  '& td': { fontVariantNumeric: 'normal' },
  '& td:first-of-type, & th:first-of-type': { pl: 2.5 },
  '& td:last-of-type, & th:last-of-type': { pr: 2.5 },
};

const muted = { color: 'text.secondary', fontSize: 12.5, ml: 0.25 };

/** A count with its share of the site's total; the share said in full on hover. */
function Figure({ f }) {
  return (
    <Box component="span" title={f.title ?? undefined} sx={{ whiteSpace: 'nowrap' }}>
      {f.n}
      {f.share != null && <>{' '}<Box component="span" sx={muted}>{f.share}</Box></>}
    </Box>
  );
}
Figure.propTypes = { f: PropTypes.shape({ n: PropTypes.string, share: PropTypes.string, title: PropTypes.string }).isRequired };

/** Conversions over the visits that started on the row: "6 of 120 visits (5.0%)". */
function Conversion({ f }) {
  return (
    <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
      {f.of}
      {f.rate != null && <>{' '}<Box component="span" sx={muted}>({f.rate})</Box></>}
    </Box>
  );
}
Conversion.propTypes = { f: PropTypes.shape({ of: PropTypes.string, rate: PropTypes.string }).isRequired };

function Price({ text }) {
  return text
    ? <Box component="span" sx={{ whiteSpace: 'nowrap' }}>{text}</Box>
    : <Box component="span" sx={{ color: 'text.secondary', fontSize: 12.5 }}>{NO_PRICE}</Box>;
}
Price.propTypes = { text: PropTypes.string };

/** The row's name, its address under it, and its addresses one press away. */
function Name({ row, id }) {
  const [open, setOpen] = React.useState(false);
  const listId = `${id}-addresses`;
  return (
    <>
      <Typography component="span" sx={{ display: 'block', fontSize: 14, fontWeight: 600, overflowWrap: 'anywhere' }}>{row.name}</Typography>
      {row.address && (
        <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary', overflowWrap: 'anywhere' }}>{row.address}</Typography>
      )}
      {row.addresses.length > 0 && (
        <>
          <Button
            size="small"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
            aria-controls={listId}
            startIcon={open ? <ExpandLessRoundedIcon /> : <ExpandMoreRoundedIcon />}
            sx={{ ml: -0.75, mt: 0.25, minHeight: { xs: 44, sm: 0 }, textTransform: 'none' }}
          >
            {addressesToggle(row.addresses.length, open)}
          </Button>
          <Collapse in={open} id={listId}>
            <Box component="ul" sx={{ m: 0, mt: 0.5, p: 0, listStyle: 'none' }}>
              {row.addresses.map((a) => (
                <Box component="li" key={a.path} sx={{ py: 0.5 }}>
                  <Typography component="span" variant="caption" sx={{ display: 'block', fontWeight: 600, overflowWrap: 'anywhere' }}>{a.path}</Typography>
                  {a.price && <Typography component="span" variant="caption" sx={{ display: 'block' }}>{a.price}</Typography>}
                  <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{a.line}</Typography>
                </Box>
              ))}
            </Box>
          </Collapse>
        </>
      )}
    </>
  );
}
Name.propTypes = { id: PropTypes.string.isRequired, row: PropTypes.object.isRequired };

function Wide({ m, rows }) {
  const product = m.kind === 'product';
  return (
    <Box sx={{ display: { xs: 'none', lg: 'block' }, ...TABLE_SX }}>
      <TableScroll label={topTableLabel(m.title)}>
        <Table size="small">
          <colgroup>
            <col />
            {product && <col style={{ width: 170 }} />}
            <col style={{ width: 130 }} />
            {m.tracked && <col style={{ width: 150 }} />}
            <col style={{ width: 210 }} />
          </colgroup>
          <TableHead>
            <TableRow sx={{ '& th': { verticalAlign: 'bottom', lineHeight: 1.3 } }}>
              <TableCell>{product ? COL_PRODUCT : COL_CATEGORY}</TableCell>
              {product && <TableCell>{COL_PRICE}</TableCell>}
              <TableCell align="right">{COL_VIEWS}</TableCell>
              {m.tracked && <TableCell align="right">{COL_ADDED}</TableCell>}
              <TableCell align="right">{COL_CONVERSIONS}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={r.key}>
                <TableCell><Name row={r} id={`top-${m.kind}-w-${i}`} /></TableCell>
                {product && <TableCell><Price text={r.price} /></TableCell>}
                <TableCell align="right"><Figure f={r.views} /></TableCell>
                {m.tracked && <TableCell align="right"><Figure f={r.addToCarts} /></TableCell>}
                <TableCell align="right"><Conversion f={r.conversions} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
    </Box>
  );
}
Wide.propTypes = { m: PropTypes.object.isRequired, rows: PropTypes.array.isRequired };

function Narrow({ m, rows }) {
  return (
    <Box component="ul" aria-label={m.title} sx={{ display: { xs: 'block', lg: 'none' }, listStyle: 'none', m: 0, p: 0 }}>
      {rows.map((r, i) => (
        <Box component="li" key={r.key} sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
          <Name row={r} id={`top-${m.kind}-n-${i}`} />
          <Typography component="span" variant="body2" sx={{ display: 'block', mt: 0.75 }}>
            {m.kind === 'product' && <Box component="span" sx={{ display: 'block' }}><Price text={r.price} /></Box>}
            <Box component="span" sx={{ display: 'block' }}>
              {viewsLine(r.counts.pageviews)}
              {r.views.share != null && <>{' '}<Box component="span" sx={muted}>{r.views.share}</Box></>}
            </Box>
            {r.addToCarts && (
              <Box component="span" sx={{ display: 'block' }}>
                {addedLine(r.counts.addToCarts)}
                {r.addToCarts.share != null && <>{' '}<Box component="span" sx={muted}>{r.addToCarts.share}</Box></>}
              </Box>
            )}
            <Box component="span" sx={{ display: 'block' }}>
              {startedConvertedLine(r.counts.conversions, r.counts.sessions)}
              {r.conversions.rate != null && <>{' '}<Box component="span" sx={muted}>({r.conversions.rate})</Box></>}
            </Box>
          </Typography>
        </Box>
      ))}
    </Box>
  );
}
Narrow.propTypes = { m: PropTypes.object.isRequired, rows: PropTypes.array.isRequired };

/** The list, drawn from a /top-products payload (or its loading and failed states). */
export function TopProductsView({ data, error = false, kind = 'product', onRetry, onNavigate, onShowPages }) {
  const [shown, setShown] = React.useState(PAGE);
  const title = TOP_TITLE[data?.kind === 'category' || kind === 'category' ? 'category' : 'product'];
  const headingId = `top-${kind}-title`;
  if (!data && error) {
    return (
      <Card variant="outlined" role="alert" sx={{ p: 2.5, mt: 2 }}>
        <Typography variant="body1" sx={{ maxWidth: '72ch' }}>{topCantLoad(title)}</Typography>
        <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.75, minHeight: { xs: 44, sm: 'auto' } }}>{TRY_AGAIN}</Button>
      </Card>
    );
  }
  if (!data) {
    return (
      <Card role="status" variant="outlined" aria-busy="true" aria-label={topLoading(title)} sx={{ p: 2.5, mt: 2, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        <Skeleton variant="text" width="35%" height={28} />
        <Skeleton variant="text" width="60%" />
        {[0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={40} />)}
      </Card>
    );
  }
  const m = topProductsModel(data);
  const rows = m.rows.slice(0, shown);
  return (
    <Card variant="outlined" component="section" aria-labelledby={headingId} sx={{ p: 0, mt: 2, overflow: 'hidden' }}>
      <Box sx={{ px: { xs: 2, sm: 2.5 }, pt: 2, pb: 1.5 }}>
        <Typography id={headingId} component="h4" variant="subtitle1" sx={{ fontWeight: 700 }}>{m.title}</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', maxWidth: '80ch' }}>{TOP_INTRO[m.kind]}</Typography>
        {(m.notCounted.needsYou > 0 || m.notCounted.estimated > 0) && (
          <Stack direction="row" useFlexGap sx={{ columnGap: 1.5, flexWrap: 'wrap', mt: 0.5, ml: -0.75 }}>
            {m.notCounted.needsYou > 0 && (
              <Button
                size="small"
                onClick={() => onNavigate?.('page-types', { lane: 'needs_you' })}
                sx={{ minHeight: { xs: 44, sm: 0 }, textTransform: 'none', fontWeight: 600 }}
              >
                {notCountedLine(m.notCounted.needsYou)}{' '}<span aria-hidden="true" style={{ marginLeft: 4 }}>{ARROW}</span>
              </Button>
            )}
            {m.notCounted.estimated > 0 && (
              <Button
                size="small"
                color="inherit"
                onClick={() => onShowPages?.()}
                sx={{ minHeight: { xs: 44, sm: 0 }, textTransform: 'none', fontWeight: 400, textDecoration: 'underline', textUnderlineOffset: 3 }}
              >
                {estimatedNotCounted(m.notCounted.estimated)}
              </Button>
            )}
          </Stack>
        )}
        {m.atcNote && <Typography variant="body2" sx={{ mt: 0.75 }}>{m.atcNote}</Typography>}
        {m.empty && <Typography variant="body2" sx={{ mt: 1 }}>{m.empty}</Typography>}
        {m.total > m.rows.length && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>{topListed(m.rows.length, m.total)}</Typography>}
      </Box>
      {rows.length > 0 && (
        <>
          <Wide m={m} rows={rows} />
          <Narrow m={m} rows={rows} />
          {m.rows.length > shown && (
            <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', px: { xs: 2, sm: 2.5 }, py: 1, borderTop: 1, borderColor: 'divider' }}>
              <Typography variant="caption" sx={{ color: 'text.secondary' }}>{showingOf(shown, m.rows.length)}</Typography>
              <Button size="small" onClick={() => setShown(shown + PAGE)} sx={{ minHeight: { xs: 40, sm: 0 } }}>{showMore(Math.min(PAGE, m.rows.length - shown))}</Button>
            </Stack>
          )}
          <Box sx={{ px: { xs: 2, sm: 2.5 }, py: 1.25, borderTop: 1, borderColor: 'divider', bgcolor: 'background.inset' }}>
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, maxWidth: '110ch' }}>{m.caption}</Typography>
          </Box>
        </>
      )}
    </Card>
  );
}

TopProductsView.propTypes = {
  data: PropTypes.object,
  error: PropTypes.bool,
  kind: PropTypes.oneOf(['product', 'category']),
  onNavigate: PropTypes.func,
  onRetry: PropTypes.func,
  onShowPages: PropTypes.func,
};

/** The room's list for one card: `type` is product or category_listing. */
export default function TopProducts({ ws, type, onNavigate, onShowPages }) {
  const kind = type === 'category_listing' ? 'category' : 'product';
  const { data, error, retry } = useLiveJson(ws ? `/top-products?ws=${ws}&kind=${kind}` : null);
  return <TopProductsView data={data} error={Boolean(error)} kind={kind} onRetry={retry} onNavigate={onNavigate} onShowPages={onShowPages} />;
}

TopProducts.propTypes = {
  onNavigate: PropTypes.func,
  onShowPages: PropTypes.func,
  type: PropTypes.string.isRequired,
  ws: PropTypes.string,
};
