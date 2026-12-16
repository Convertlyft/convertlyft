import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import TableScroll from '../TableScroll';
import {
  BY_TYPE_LOADING, BY_TYPE_TITLE, COL_CONVERSIONS, COL_STARTED, COL_TYPE, COL_VIEWS, REPORT_CANT_LOAD, SORT_THEM,
  SORT_THEM_LABEL, TRY_AGAIN, phoneConversions, startedLine, viewsLine,
} from '../../internals/pageTypesCopy';
import { byTypeModel, coverageOf } from '../../internals/pathsByType';

/**
 * PATHS, GROUPED BY PAGE TYPE (Page types epic PT11). The Paths page's "Group by page type": the
 * Page types room's coverage line (its own headline, then the split by status), then one row per page
 * type — page views, visits that started there and the conversions of those visits, each with its
 * share of the site's total over the picked dates — then Needs you (a way into the room's lane) and
 * Not sorted yet, then the total. A table from lg up; below lg each group is a row of words. Every
 * number is the /page-types-report payload's (internals/pathsByType.js).
 */

const TABLE_SX = {
  '& table': { tableLayout: 'fixed' },
  '& td, & th': { px: 1.5, verticalAlign: 'top' },
  '& td': { fontVariantNumeric: 'normal' },
  '& td:first-of-type, & th:first-of-type': { pl: 2.5 },
  '& td:last-of-type, & th:last-of-type': { pr: 2.5 },
};

function Figure({ f }) {
  return (
    <Box component="span" title={f.title ?? undefined} sx={{ whiteSpace: 'nowrap' }}>
      {f.n}
      {f.share != null && (
        <>
          {' '}
          <Box component="span" sx={{ color: 'text.secondary', fontSize: 12.5, ml: 0.25 }}>{f.share}</Box>
        </>
      )}
    </Box>
  );
}

Figure.propTypes = { f: PropTypes.shape({ n: PropTypes.string, share: PropTypes.string, title: PropTypes.string }).isRequired };

/* [removed when published: a note that named a real site or a private business detail] */
function Conversion({ f }) {
  return (
    <Box component="span" sx={{ whiteSpace: 'nowrap' }}>
      {f.of}
      {f.rate != null && <>{' '}<Box component="span" sx={{ color: 'text.secondary', fontSize: 12.5, ml: 0.25 }}>({f.rate})</Box></>}
    </Box>
  );
}

Conversion.propTypes = { f: PropTypes.shape({ of: PropTypes.string, rate: PropTypes.string }).isRequired };

/** The phone's figure lines: page views and visits with their column share, conversions with their rate. */
function PhoneFigures({ counts, figs }) {
  return (
    <Typography component="span" variant="body2" sx={{ display: 'block', mt: 0.75 }}>
      {[['pageviews', viewsLine], ['sessions', startedLine]].map(([k, say]) => (
        <Box component="span" key={k} sx={{ display: 'block' }}>
          {say(counts[k])}
          {figs[k].share != null && <>{' '}<Box component="span" sx={{ color: 'text.secondary', ml: 0.25 }}>{figs[k].share}</Box></>}
        </Box>
      ))}
      <Box component="span" sx={{ display: 'block' }}>
        {phoneConversions(figs.conversions.of)}
        {figs.conversions.rate != null && <>{' '}<Box component="span" sx={{ color: 'text.secondary', ml: 0.25 }}>({figs.conversions.rate})</Box></>}
      </Box>
    </Typography>
  );
}

PhoneFigures.propTypes = { counts: PropTypes.object.isRequired, figs: PropTypes.object.isRequired };

function SortThem({ onNavigate }) {
  return (
    <Button
      size="small"
      variant="outlined"
      aria-label={SORT_THEM_LABEL}
      onClick={() => onNavigate?.('page-types', { lane: 'needs_you' })}
      sx={{ mt: 0.75, minHeight: { xs: 44, sm: 'auto' } }}
    >
      {SORT_THEM}
    </Button>
  );
}

SortThem.propTypes = { onNavigate: PropTypes.func };

function Name({ row, onNavigate }) {
  return (
    <>
      <Typography component="span" sx={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{row.name}</Typography>
      <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 0.25 }}>{row.line}</Typography>
      {row.lane && <SortThem onNavigate={onNavigate} />}
      {/* PT24: your own types under this one, each a way to its table in Page types. */}
      {(row.children ?? []).map((c, i) => (
        <Button
          key={c.id}
          size="small"
          onClick={() => onNavigate?.('page-types', { type: `custom:${c.id}` })}
          sx={{ display: 'flex', mt: 0.25, ml: -0.75, minHeight: { xs: 44, sm: 'auto' }, textTransform: 'none', textAlign: 'left', overflowWrap: 'anywhere' }}
        >
          {row.childLines[i]}
        </Button>
      ))}
      {row.top && (
        <Button
          size="small"
          onClick={() => onNavigate?.('page-types', { type: row.group })}
          sx={{ mt: 0.5, ml: -0.75, minHeight: { xs: 44, sm: 'auto' }, textTransform: 'none' }}
        >
          {row.top}{' '}<span aria-hidden="true" style={{ marginLeft: 4 }}>→</span>
        </Button>
      )}
    </>
  );
}

Name.propTypes = { onNavigate: PropTypes.func, row: PropTypes.object.isRequired };

function Coverage({ cov }) {
  if (!cov) return null;
  const c = coverageOf(cov);
  return (
    <Box component="section" aria-labelledby="pbt-coverage" sx={{ px: { xs: 2, sm: 2.5 }, py: 2, borderBottom: 1, borderColor: 'divider' }}>
      <Typography id="pbt-coverage" component="h2" sx={{ m: 0, mb: 0.5, fontSize: 13, fontWeight: 600, color: 'text.secondary' }}>{c.heading}</Typography>
      <Typography component="p" sx={{ m: 0, fontSize: 16, fontWeight: 600 }}>{c.text}</Typography>
      {c.split && <Typography variant="body2" component="p" sx={{ m: 0, mt: 0.5, color: 'text.secondary' }}>{c.split}</Typography>}
      {c.caption && <Typography variant="caption" component="p" sx={{ m: 0, mt: 0.75, color: 'text.secondary', maxWidth: '80ch' }}>{c.caption}</Typography>}
    </Box>
  );
}

Coverage.propTypes = { cov: PropTypes.object };

function Grouped({ data, onNavigate }) {
  const m = byTypeModel(data);
  return (
    <>
      <Box sx={{ display: { xs: 'none', lg: 'block' }, ...TABLE_SX }}>
        <TableScroll label="Pages by type, as a table">
          <Table size="small">
            <colgroup>
              <col />
              <col style={{ width: 140 }} />
              <col style={{ width: 160 }} />
              <col style={{ width: 240 }} />
            </colgroup>
            <TableHead>
              <TableRow sx={{ '& th': { verticalAlign: 'bottom', lineHeight: 1.3 } }}>
                <TableCell>{COL_TYPE}</TableCell>
                <TableCell align="right">{COL_VIEWS}</TableCell>
                <TableCell align="right">{COL_STARTED}</TableCell>
                <TableCell align="right">{COL_CONVERSIONS}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {m.rows.map((r) => (
                <TableRow key={r.group}>
                  <TableCell><Name row={r} onNavigate={onNavigate} /></TableCell>
                  <TableCell align="right"><Figure f={r.pageviews} /></TableCell>
                  <TableCell align="right"><Figure f={r.sessions} /></TableCell>
                  <TableCell align="right"><Conversion f={r.conversions} /></TableCell>
                </TableRow>
              ))}
              <TableRow sx={{ '& td': { fontWeight: 600, borderBottom: 0 } }}>
                <TableCell>{m.total.name}</TableCell>
                <TableCell align="right">{m.total.pageviews.n}</TableCell>
                <TableCell align="right">{m.total.sessions.n}</TableCell>
                <TableCell align="right"><Conversion f={m.total.conversions} /></TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </TableScroll>
      </Box>
      <Box component="ul" aria-label={BY_TYPE_TITLE} sx={{ display: { xs: 'block', lg: 'none' }, listStyle: 'none', m: 0, p: 0 }}>
        {m.rows.map((r) => (
          <Box component="li" key={r.group} sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}>
            <Name row={r} onNavigate={onNavigate} />
            <PhoneFigures counts={r.counts} figs={r} />
          </Box>
        ))}
        <Box component="li" sx={{ px: 2, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
          <Typography component="span" sx={{ display: 'block', fontSize: 14, fontWeight: 600 }}>{m.total.name}</Typography>
          <PhoneFigures counts={m.total.counts} figs={m.total} />
        </Box>
      </Box>
      <Box sx={{ px: { xs: 2, sm: 2.5 }, py: 1.25, borderTop: 1, borderColor: 'divider', bgcolor: 'background.inset' }}>
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, maxWidth: '110ch' }}>{m.caption}</Typography>
      </Box>
    </>
  );
}

Grouped.propTypes = { data: PropTypes.object.isRequired, onNavigate: PropTypes.func };

export default function PathsByType({ report, onNavigate }) {
  const data = report?.data ?? null;
  if (!data && report?.error) {
    return (
      <Card variant="outlined" role="alert" sx={{ p: 2.5 }}>
        <Typography variant="body1" sx={{ maxWidth: '72ch' }}>{REPORT_CANT_LOAD}</Typography>
        <Button size="small" variant="outlined" onClick={report.retry} sx={{ mt: 1.75, minHeight: { xs: 44, sm: 'auto' } }}>
          {TRY_AGAIN}
        </Button>
      </Card>
    );
  }
  if (!data) {
    return (
      <Card role="status" variant="outlined" aria-busy="true" aria-label={BY_TYPE_LOADING} sx={{ p: 2.5, display: 'flex', flexDirection: 'column', gap: 1.25 }}>
        <Skeleton variant="text" width="55%" height={28} />
        <Skeleton variant="text" width="40%" />
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} variant="rounded" height={36} />)}
      </Card>
    );
  }
  return (
    <Card variant="outlined" component="section" aria-label={BY_TYPE_TITLE} sx={{ p: 0, overflow: 'hidden' }}>
      <Coverage cov={data.coverage} />
      <Grouped data={data} onNavigate={onNavigate} />
    </Card>
  );
}

PathsByType.propTypes = {
  onNavigate: PropTypes.func,
  report: PropTypes.shape({ data: PropTypes.object, error: PropTypes.bool, retry: PropTypes.func }),
};
