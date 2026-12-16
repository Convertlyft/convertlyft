import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import TableScroll from './TableScroll';
import { AnalyticsCard, FULL_TEXT, MONO_SX, NARROW, PX, WIDE } from './AnalyticsCard';
import { EventChart, Spark } from './AnalyticsChart';
import { eventGroups, holdLine, linkLabel, methodName, methodsLine, purchaseNote, seriesOf } from '../internals/analyticsModel';
import { dayLabel, fullNumber, span } from '../internals/homeFormat';

/**
 * WHAT PEOPLE DID (Analytics, redesigned — app audit 2026-09-30). The old
 * "Event explorer" select hid a store's own events behind raw codes in
 * alphabetical order, next to three of Friction's. Now: a list in a fixed order
 * (Buying, Contact, Forms, Other), plain names, a group with nothing in it
 * hidden, and the first row open, so a store opens on Added to cart and a
 * lead-gen site on Contact clicks. An open row draws its days; Contact clicks
 * adds the methods and where they clicked, the outbound row its links. Every
 * other row says the limit: counted per day only.
 */

const ID = 'an-events';
const tableSx = {
  mt: 1.5,
  border: 1,
  borderColor: 'divider',
  borderRadius: 1,
  overflow: 'hidden',
  '& table': { tableLayout: 'fixed', width: '100%' },
  '& th, & td': { px: { xs: 1.25, sm: 1.5 } },
  '& td': { fontVariantNumeric: 'normal' },
};
const holdSx = { display: 'block', color: 'text.secondary', px: 1.5, py: 1, bgcolor: 'background.inset', borderTop: 1, borderColor: 'divider' };

function ContactTable({ rows, total }) {
  return (
    <>
      <Typography component="h4" variant="subtitle2" sx={{ mt: 2 }}>Where they clicked</Typography>
      <Box sx={tableSx}>
        <TableScroll label="Where they clicked">
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Page</TableCell>
                <TableCell sx={{ ...WIDE, width: 120 }}>How</TableCell>
                <TableCell align="right" sx={{ width: { xs: 72, sm: 84 } }}>Clicks</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((r, i) => (
                <TableRow key={`${r.path}-${r.method}-${i}`}>
                  <TableCell>
                    <Box component="span" title={r.path} sx={{ ...FULL_TEXT, ...MONO_SX }}>{r.path}</Box>
                    <Box component="span" sx={{ ...NARROW, typography: 'caption', color: 'text.secondary' }}>{methodName(r.method)}</Box>
                  </TableCell>
                  <TableCell sx={WIDE}>{methodName(r.method)}</TableCell>
                  <TableCell align="right">{fullNumber(r.n)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableScroll>
        <Typography variant="caption" sx={holdSx}>{holdLine(rows, total)}</Typography>
      </Box>
    </>
  );
}

ContactTable.propTypes = { rows: PropTypes.array.isRequired, total: PropTypes.number.isRequired };

function OutboundTable({ rows, total }) {
  return (
    <Box sx={tableSx}>
      <TableScroll label="Links to other sites">
        <Table size="small">
          <TableHead>
            <TableRow>
              <TableCell>Link</TableCell>
              <TableCell sx={{ ...WIDE, width: '34%' }}>From page</TableCell>
              <TableCell align="right" sx={{ width: { xs: 72, sm: 84 } }}>Clicks</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((r, i) => (
              <TableRow key={`${r.href}-${r.path}-${i}`}>
                <TableCell>
                  <Box component="span" title={r.href} sx={{ ...FULL_TEXT, ...MONO_SX }}>{linkLabel(r.href)}</Box>
                  <Box component="span" sx={{ ...NARROW, typography: 'caption', color: 'text.secondary', ...FULL_TEXT }}>from {r.path}</Box>
                </TableCell>
                <TableCell sx={WIDE}>
                  <Box component="span" title={r.path} sx={{ ...FULL_TEXT, ...MONO_SX }}>{r.path}</Box>
                </TableCell>
                <TableCell align="right">{fullNumber(r.n)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableScroll>
      <Typography variant="caption" sx={holdSx}>{holdLine(rows, total)}</Typography>
    </Box>
  );
}

OutboundTable.propTypes = { rows: PropTypes.array.isRequired, total: PropTypes.number.isRequired };

function Panel({ row, data, chart }) {
  const graph = <EventChart {...chart} series={seriesOf(row, chart.from, chart.priorFrom)} noun={row.noun} />;
  if (row.key === 'contact_click') {
    return (
      <>
        <Typography variant="body2" sx={{ mb: 1 }}>{methodsLine(data.contactMethods)}</Typography>
        {graph}
        {(data.contact ?? []).length ? <ContactTable rows={data.contact} total={row.total} /> : null}
      </>
    );
  }
  if (row.key === 'outbound_click') {
    return (
      <>
        {graph}
        {(data.outbound ?? []).length ? <OutboundTable rows={data.outbound} total={row.total} /> : null}
      </>
    );
  }
  return (
    <>
      {graph}
      <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>
        We count this per day only. It isn’t split by page or channel yet.
      </Typography>
    </>
  );
}

Panel.propTypes = { chart: PropTypes.object.isRequired, data: PropTypes.object.isRequired, row: PropTypes.object.isRequired };

/**
 * CVL-763 follow-up (UX review a1 C4; Orch ruling (b)): the event's name. A tracker key in its owner-words name with the
 * raw name small underneath; a key of the site's own as itself, with its stored meaning (D19) under it when there is one.
 * No name is ever made up from the key.
 */
export function EventName({ row, meaning = null }) {
  return (
    <Box component="span" sx={{ minWidth: 0, fontWeight: 500, overflowWrap: 'anywhere', ...(row.label ? {} : MONO_SX) }}>
      {row.label ?? row.key}
      {row.label ? <Box component="span" sx={{ display: 'block', ...MONO_SX, fontWeight: 400, color: 'text.secondary' }}>{row.key}</Box> : null}
      {meaning ? <Box component="span" sx={{ display: 'block', typography: 'caption', fontWeight: 400, color: 'text.secondary' }}>{meaning}</Box> : null}
    </Box>
  );
}

EventName.propTypes = { meaning: PropTypes.string, row: PropTypes.object.isRequired };

function EventRow({ row, meaning = null, open, onToggle, note, children }) {
  const panelId = `${ID}-${row.key}`;
  return (
    <Box component="li" sx={{ borderTop: 1, borderColor: 'divider', bgcolor: open ? 'action.selected' : 'transparent' }}>
      <ButtonBase
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={onToggle}
        sx={{
          width: '100%',
          display: 'grid',
          gridTemplateColumns: { xs: 'minmax(0, 1fr) auto 16px', sm: 'minmax(0, 1fr) 120px 104px 20px' },
          columnGap: { xs: 1.25, sm: 2 },
          alignItems: 'center',
          minHeight: 48,
          pl: PX,
          pr: { xs: 1, sm: 1.5 },
          py: 0.75,
          textAlign: 'left',
          typography: 'body2',
          fontSize: 14,
          '&:hover': { bgcolor: 'action.hover' },
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.light', outlineOffset: -2 },
        }}
      >
        <EventName row={row} meaning={meaning} />
        <Spark values={row.daily} />
        <Box component="span" sx={{ textAlign: 'right', fontWeight: 600 }}>
          {fullNumber(row.total)}
          {row.was ? (
            <Box component="span" sx={{ display: 'block', typography: 'caption', fontWeight: 400, color: 'text.secondary', whiteSpace: 'nowrap' }}>
              {row.was}
            </Box>
          ) : null}
        </Box>
        <ChevronRightRoundedIcon aria-hidden sx={{ fontSize: 18, color: 'text.secondary', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 150ms ease', '@media (prefers-reduced-motion: reduce)': { transition: 'none' } }} />
      </ButtonBase>
      {note ? <Typography variant="caption" component="p" sx={{ display: 'block', color: 'text.secondary', px: PX, pb: 1.25, m: 0, maxWidth: '92ch' }}>{note}</Typography> : null}
      {open ? (
        <Box id={panelId} sx={{ px: PX, pt: 1.5, pb: 2.5, bgcolor: 'background.paper' }}>
          {children}
        </Box>
      ) : null}
    </Box>
  );
}

EventRow.propTypes = { children: PropTypes.node, meaning: PropTypes.string, note: PropTypes.string, onToggle: PropTypes.func.isRequired, open: PropTypes.bool, row: PropTypes.object.isRequired };

export default function BehaviorSection({ data, prior = null, from, to, priorFrom = null, priorTo = null, partial = false, conversions = 0, range, meanings = null }) {
  const groups = eventGroups(data.eventDaily, prior);
  const firstKey = groups[0]?.rows[0]?.key ?? null;
  const [open, setOpen] = React.useState(undefined);
  const openKey = open === undefined ? firstKey : open;
  const chart = {
    from,
    priorFrom: prior ? priorFrom : null,
    partial,
    curName: range,
    prevName: priorFrom ? span(priorFrom, priorTo) : null,
    lastLabel: dayLabel(to),
  };
  return (
    <AnalyticsCard id={ID} title="What people did" caption="Counted each time it happened, so one visit can count more than once.">
      {groups.length === 0 ? (
        <Typography variant="body2" sx={{ color: 'text.secondary', px: PX, pt: 1.5, pb: 2.5 }}>
          No buying steps, contact clicks, forms or other actions were recorded in {range}.
        </Typography>
      ) : (
        <Box sx={{ mt: 0.5 }}>
          {groups.map((g) => (
            <Box key={g.name}>
              <Typography variant="overline" component="h3" sx={{ display: 'block', px: PX, pt: 1.75, pb: 0.75, lineHeight: 1.5, color: 'text.secondary' }}>
                {g.name}
              </Typography>
              <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
                {g.rows.map((row) => (
                  <EventRow
                    key={row.key}
                    row={row}
                    meaning={meanings?.get(row.key) ?? null}
                    open={openKey === row.key}
                    onToggle={() => setOpen(openKey === row.key ? null : row.key)}
                    note={row.key === 'purchase' ? purchaseNote(row.daily, conversions, from) : null}
                  >
                    <Panel row={row} data={data} chart={chart} />
                  </EventRow>
                ))}
              </Box>
            </Box>
          ))}
        </Box>
      )}
    </AnalyticsCard>
  );
}

BehaviorSection.propTypes = {
  conversions: PropTypes.number,
  data: PropTypes.object.isRequired,
  from: PropTypes.string.isRequired,
  meanings: PropTypes.instanceOf(Map),
  partial: PropTypes.bool,
  prior: PropTypes.object,
  priorFrom: PropTypes.string,
  priorTo: PropTypes.string,
  range: PropTypes.string.isRequired,
  to: PropTypes.string.isRequired,
};
