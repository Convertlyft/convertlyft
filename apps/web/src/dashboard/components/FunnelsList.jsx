import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import MenuItem from '@mui/material/MenuItem';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import AddRoundedIcon from '@mui/icons-material/AddRounded';
import { tinted } from '../internals/severity';
import { brokenFunnels } from '../internals/funnelStore';
import { listRow } from '../internals/funnelPage';
import { FUNNEL_WORDS } from '../../../../../packages/db/src/owner-words';

// THE SAVED FUNNELS, AS A LEFT LIST (CVL-388, owner-approved; it replaced the row of tabs). Desktop: a slim
// column of tabs (vertical, so the keyboard and a screen reader get tab semantics), each with its finished rate
// over up to 14 days ending at its latest stored day ("14 days to Oct 18") and a tiny trend, read from the days
// stored once a night (the route's `recent`, never a live count per row); "counted tonight" until one is stored. The open funnel uses the rest of
// the width. Phone: one "Funnel" menu at the top. Order and words come from funnelPage.funnelTabs.
//
// A suggested funnel carries an outlined "suggested" chip; a funnel whose steps name an event this site has
// never sent carries a red "can’t count" chip, and its sentence on hover (funnelStore).

const CHIP = { height: 20, fontSize: '0.68rem', ml: 0.75, '& .MuiChip-label': { px: 0.75 } };

/** A 56×14 line of the daily rates; a day nobody started is a gap. Decorative: the rate beside it says it. */
function Trend({ points }) {
  const max = Math.max(...points.filter((p) => p != null), 0);
  if (!(max > 0)) return null;
  const x = (i) => (points.length > 1 ? (i / (points.length - 1)) * 56 : 28);
  const y = (p) => 13 - (p / max) * 12;
  const runs = [];
  points.forEach((p, i) => {
    if (p == null) return runs.push(null);
    if (!runs.length || runs.at(-1) === null) runs.push([]);
    return runs.at(-1).push(`${x(i).toFixed(1)},${y(p).toFixed(1)}`);
  });
  return (
    <Box component="svg" aria-hidden="true" viewBox="0 0 56 14" sx={{ width: 56, height: 14, flexShrink: 0, color: 'primary.main' }}>
      {runs.filter(Boolean).map((r, i) => <polyline key={i} points={r.join(' ')} fill="none" stroke="currentColor" strokeWidth="1.5" />)}
    </Box>
  );
}
Trend.propTypes = { points: PropTypes.array.isRequired };

function Chips({ t, why }) {
  return (
    <>
      {t.suggested && <Chip size="small" variant="outlined" label="suggested" sx={CHIP} />}
      {t.cantCount && <Chip size="small" label="can’t count" title={why} sx={{ ...tinted('broken'), ...CHIP }} />}
    </>
  );
}
Chips.propTypes = { t: PropTypes.object.isRequired, why: PropTypes.string };

function Row({ t, why }) {
  const row = listRow(t);
  return (
    <Box component="span" sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', width: '100%', minWidth: 0, textAlign: 'left' }}>
      {/* CVL-580: the whole name, wrapped, with its chips on the next line when they do not fit. The 220px column
          used to cut both: "/collections → Bought" kept its words but lost half of its "suggested" chip. */}
      <Box component="span" sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5, maxWidth: '100%' }}>
        <Box component="span" sx={{ minWidth: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{t.label}</Box>
        <Chips t={t} why={why} />
      </Box>
      <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 0.25, color: 'text.secondary', fontSize: '0.75rem' }}>
        <span>{row.rate ?? row.note}</span>
        {row.points.length > 0 && <Trend points={row.points} />}
      </Box>
      {row.rate != null && <Box component="span" sx={{ color: 'text.secondary', fontSize: '0.7rem' }}>{row.note}</Box>}
    </Box>
  );
}
Row.propTypes = { t: PropTypes.object.isRequired, why: PropTypes.string };

function MakeYourOwn({ onNew, busy, wide }) {
  return (
    <Button size="small" startIcon={<AddRoundedIcon />} onClick={onNew} disabled={busy}
      sx={{ minHeight: 44, whiteSpace: 'nowrap', justifyContent: wide ? 'flex-start' : 'center', ...(wide ? { m: 1 } : { flexShrink: 0 }) }}>
      {FUNNEL_WORDS.makeYourOwn}
    </Button>
  );
}
MakeYourOwn.propTypes = { onNew: PropTypes.func, busy: PropTypes.bool, wide: PropTypes.bool };

export default function FunnelsList({ tabs, funnels, sent, selectedId, onOpen, onNew, busy }) {
  const broken = React.useMemo(() => new Map(brokenFunnels(funnels, sent).map((b) => [b.id, b.line])), [funnels, sent]);
  const desk = useMediaQuery((theme) => theme.breakpoints.up('md'), { noSsr: true });
  const value = tabs.some((t) => t.id === selectedId) ? selectedId : false;

  if (!desk) {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, p: 1.5, borderBottom: 1, borderColor: 'divider' }}>
        <TextField select size="small" fullWidth label={FUNNEL_WORDS.funnelMenu} value={value || ''} onChange={(e) => onOpen(e.target.value)}
          slotProps={{ select: { renderValue: (id) => tabs.find((t) => t.id === id)?.label ?? '' } }}
          sx={{ '& .MuiSelect-select': { fontFamily: (theme) => theme.typography.fontFamily } }}>
          {tabs.map((t) => (
            <MenuItem key={t.id} value={t.id} title={t.title ?? undefined}><Row t={t} why={broken.get(t.id)} /></MenuItem>
          ))}
        </TextField>
        <MakeYourOwn onNew={onNew} busy={busy} />
      </Box>
    );
  }
  return (
    <Box component="nav" sx={{ width: 220, flexShrink: 0, borderRight: 1, borderColor: 'divider', display: 'flex', flexDirection: 'column' }}>
      <Tabs orientation="vertical" value={value} onChange={(_, id) => onOpen(id)} aria-label="Your funnels"
        sx={{ '& .MuiTab-root': { alignItems: 'stretch', textTransform: 'none', minHeight: 60, px: 2, py: 1, maxWidth: 'none' }, '& .MuiTabs-indicator': { left: 0 } }}>
        {tabs.map((t) => <Tab key={t.id} value={t.id} title={t.title ?? undefined} label={<Row t={t} why={broken.get(t.id)} />} />)}
      </Tabs>
      <Typography variant="caption" sx={{ color: 'text.secondary', px: 2, pt: 1 }}>{FUNNEL_WORDS.listRates}</Typography>
      <MakeYourOwn onNew={onNew} busy={busy} wide />
    </Box>
  );
}

FunnelsList.propTypes = {
  busy: PropTypes.bool,
  funnels: PropTypes.array,
  onNew: PropTypes.func,
  onOpen: PropTypes.func,
  selectedId: PropTypes.string,
  sent: PropTypes.array,
  tabs: PropTypes.array.isRequired,
};
