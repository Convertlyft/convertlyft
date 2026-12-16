import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import { SEVERITIES, tinted } from '../../internals/severity';
import {
  buildItems, dayChips, dayTitle, deliveryLine, gapLine, recountCaption, recountedAt, runSummary, weeklyLine,
} from '../../internals/digestsPage';
import DigestDayBody from './DigestDayBody';

/**
 * The day list (Digests redesign, app audit 2026-09-30): ONE outlined card, one row per day. The newest
 * day opens by default; every other row is one line — date, what it held, whether it was emailed —
 * that opens in place, several at once. Back-to-back quiet days with the same delivery fold into one
 * row; a stretch with no stored digest is a dashed row that does not open.
 */

/** The row grid at 1440 (date | chips | delivery | chevron) and its three lines at 390. */
export const ROW_GRID = {
  display: 'grid',
  gridTemplateColumns: { xs: 'minmax(0, 1fr) 24px', md: '120px minmax(0, 1fr) 290px 24px' },
  gridTemplateAreas: { xs: '"date chev" "sum sum" "del del"', md: '"date sum del chev"' },
  columnGap: 2,
  rowGap: { xs: 0.75, md: 0 },
  alignItems: 'center',
  width: '100%',
  minHeight: 52,
  py: { xs: 1.5, md: 1.25 },
  pl: { xs: 2, md: 2.5 },
  pr: { xs: 1.25, md: 1.75 },
  textAlign: 'left',
};
const DATE = { gridArea: 'date', fontWeight: 600, whiteSpace: 'nowrap' };
const SUM = { gridArea: 'sum', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 8px', minWidth: 0 };
const DEL = { gridArea: 'del', color: 'text.secondary', textAlign: { xs: 'left', md: 'right' } };
const CHEV = { gridArea: 'chev', display: 'grid', placeItems: 'center', color: 'text.secondary' };

// Word and colour together: red broken, amber leak, green win; quiet and inside-the-good-line grey.
const chipSx = (sev) => (sev ? tinted(sev) : {});

function Chev({ open }) {
  return (
    <Box sx={CHEV}>
      <ExpandMoreRoundedIcon fontSize="small" sx={{ transition: 'transform 150ms ease', transform: open ? 'rotate(180deg)' : 'none' }} />
    </Box>
  );
}
Chev.propTypes = { open: PropTypes.bool };

function Delivery({ line, extra }) {
  return (
    <Typography variant="caption" component="span" sx={DEL}>
      <Box component="span" sx={line.bad ? { color: SEVERITIES.broken.ink, fontWeight: 600 } : undefined}>{line.text}</Box>
      {extra.filter(Boolean).map((t) => (
        <Box key={t} component="span" sx={{ display: 'block', mt: '2px' }}>{t}</Box>
      ))}
    </Typography>
  );
}
Delivery.propTypes = { extra: PropTypes.array, line: PropTypes.shape({ text: PropTypes.string, bad: PropTypes.bool }).isRequired };

function Row({ id, open, onToggle, date, children, delivery, body }) {
  return (
    <Box role="listitem">
      <ButtonBase
        data-digest-row=""
        aria-expanded={open}
        aria-controls={id}
        onClick={onToggle}
        sx={{ ...ROW_GRID, '&:hover': { bgcolor: 'action.hover' }, '&.Mui-focusVisible': { outline: 2, outlineColor: 'primary.light', outlineOffset: -2 } }}
      >
        <Typography variant="subtitle2" component="span" data-digest-date="" sx={DATE}>{date}</Typography>
        <Box component="span" sx={SUM}>{children}</Box>
        {delivery}
        <Chev open={open} />
      </ButtonBase>
      {open && (
        <Box id={id} sx={{ pl: { xs: 2, md: '156px' }, pr: { xs: 2, md: 3.5 }, pb: { xs: 2, md: 2.25 }, pt: '2px' }}>
          {body}
        </Box>
      )}
    </Box>
  );
}
Row.propTypes = {
  body: PropTypes.node, children: PropTypes.node, date: PropTypes.node, delivery: PropTypes.node,
  id: PropTypes.string, onToggle: PropTypes.func, open: PropTypes.bool,
};

function GapRow({ gap }) {
  const g = gapLine(gap);
  return (
    <Box role="listitem" data-gap="">
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: '120px minmax(0, 1fr)' }, columnGap: 2, rowGap: 0.25, alignItems: 'baseline', px: { xs: 2, md: 2.5 }, py: { xs: 1.5, md: 1.75 }, color: 'text.secondary' }}>
        <Typography variant="body2" sx={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{g.when}</Typography>
        <Typography variant="body2">{g.text}</Typography>
      </Box>
    </Box>
  );
}
GapRow.propTypes = { gap: PropTypes.object.isRequired };

export default function DigestDayList({ digests, ws, site }) {
  const items = React.useMemo(() => buildItems(digests), [digests]);
  const [open, setOpen] = React.useState(() => new Set(digests.length ? [digests[0].date] : []));
  const toggle = (key) => setOpen((s) => {
    const next = new Set(s);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });

  return (
    <Card
      variant="outlined"
      role="list"
      aria-label="Emails, newest day first"
      sx={{
        p: 0,
        overflow: 'hidden',
        '& > [role=listitem] + [role=listitem]': { borderTop: 1, borderColor: 'divider' },
        // A stretch with no digest is dashed above and below, and does not open.
        '& > [data-gap], & > [data-gap] + [role=listitem]': { borderTopStyle: 'dashed' },
      }}
    >
      {items.map((it) => {
        if (it.type === 'gap') return <GapRow key={`gap-${it.from}`} gap={it} />;
        if (it.type === 'run') {
          const s = runSummary(it);
          const key = `run:${it.days[it.days.length - 1].date}`;
          return (
            <Row
              key={key}
              id={`digest-${key.replace(':', '-')}`}
              open={open.has(key)}
              onToggle={() => toggle(key)}
              date={s.dates}
              delivery={<Delivery line={deliveryLine(it.days[0].delivery?.daily, it.days[0].date, { each: true })} extra={[]} />}
              body={
                <Box>
                  <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
                    {s.lines.map((l) => (
                      <Typography key={l} component="li" variant="body2" sx={{ py: '5px', borderBottom: 1, borderColor: 'divider' }}>{l}</Typography>
                    ))}
                  </Box>
                  {s.limit && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1.5 }}>{s.limit}</Typography>}
                </Box>
              }
            >
              <Chip size="small" label="All quiet" />
              <Typography variant="body2" component="span" sx={{ color: 'text.secondary' }}>{s.summary}</Typography>
            </Row>
          );
        }
        const d = it.day;
        const recount = recountedAt(d);
        return (
          <Row
            key={d.date}
            id={`digest-${d.date}`}
            open={open.has(d.date)}
            onToggle={() => toggle(d.date)}
            date={dayTitle(d.date)}
            delivery={<Delivery line={deliveryLine(d.delivery?.daily, d.date)} extra={[weeklyLine(d.delivery?.weekly), recount && recountCaption(recount)]} />}
            body={<DigestDayBody day={d} ws={ws} site={site} />}
          >
            {dayChips(d).map((c) => (
              <Chip key={c.label} size="small" label={c.label} sx={chipSx(c.sev)} />
            ))}
          </Row>
        );
      })}
    </Card>
  );
}

DigestDayList.propTypes = {
  site: PropTypes.string,
  digests: PropTypes.arrayOf(PropTypes.object).isRequired,
  ws: PropTypes.string,
};
