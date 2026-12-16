import * as React from 'react';
import PropTypes from 'prop-types';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Chip from '@mui/material/Chip';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { REACH_LIMIT, SWAP_CHIP, full, listCaption, placeLine, swapState, termsOf, whyNotLive } from '../../internals/swaps-logic';
import SwapRow from './SwapRow';

// "YOUR SWAPS" (app audit 2026-09-30, 05-grow/swaps). One caption says what is
// switched on and how many of the places are used; the bytes only when the
// site actually loads the file. "Pause all" only while something is switched
// on. Past the cap the list becomes searchable, with state chips and groups:
// what the file holds first, then what is waiting for a place (the reason said
// once, at the group head), then what is switched off.

const SHOW = 20;

function Group({ id, title, note, warn, rows, open, onOpen, render }) {
  const shown = rows.slice(0, SHOW);
  return (
    <Box component="section" sx={{ mt: 2 }}>
      <Button
        size="small"
        aria-expanded={open}
        onClick={() => onOpen(id)}
        startIcon={<ExpandMoreRoundedIcon sx={{ transform: open ? 'none' : 'rotate(-90deg)', transition: 'transform 150ms' }} />}
        sx={{ fontWeight: 600, ml: -1, color: warn ? SEVERITIES.warn.ink : 'text.primary' }}
      >
        {title} · {full(rows.length)}
      </Button>
      {note ? <Typography variant="caption" sx={{ display: 'block', color: warn ? SEVERITIES.warn.ink : 'text.secondary', ml: { xs: 0, sm: 3.25 }, maxWidth: '86ch' }}>{note}</Typography> : null}
      {open ? (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1 }}>
          {shown.map(render)}
          {rows.length > SHOW ? (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              Showing {full(shown.length)} of {full(rows.length)}. Search to find one by name or page.
            </Typography>
          ) : null}
        </Box>
      ) : (
        <Button size="small" onClick={() => onOpen(id)} sx={{ mt: 0.5, ml: { xs: -1, sm: 2.25 } }}>
          Show {full(rows.length)}
        </Button>
      )}
    </Box>
  );
}

Group.propTypes = {
  id: PropTypes.string.isRequired,
  note: PropTypes.string,
  onOpen: PropTypes.func.isRequired,
  open: PropTypes.bool,
  render: PropTypes.func.isRequired,
  rows: PropTypes.array.isRequired,
  title: PropTypes.string.isRequired,
  warn: PropTypes.bool,
};

export default function SwapList({
  state, rows, paused, scale, siteOk, okCopy, host, busy, flash, problem, pauseNote,
  onRecheck, onToggle, onEdit, onPreview, onDelete, onPause,
}) {
  const [q, setQ] = React.useState('');
  const [filter, setFilter] = React.useState('all');
  const [openGroups, setOpenGroups] = React.useState({ file: true });
  const terms = termsOf(state);
  const maxLive = state?.max_live;
  const stateOf = (row) => swapState(row, paused, siteOk);
  const anyOn = rows.some((r) => r.enabled);
  const caption = listCaption(state, rows, siteOk);

  const render = (row) => {
    const st = stateOf(row);
    return (
      <SwapRow
        key={row.id}
        row={row}
        state={st}
        why={scale && st === 'place' ? null : whyNotLive(row, st, maxLive)}
        terms={terms}
        host={host}
        paused={paused}
        busy={busy !== ''}
        flash={flash?.id === row.id ? flash : null}
        onToggle={onToggle}
        onEdit={onEdit}
        onPreview={onPreview}
        onDelete={onDelete}
      />
    );
  };

  let list;
  if (rows.length === 0) {
    list = (
      <Box sx={{ mt: 1 }}>
        <Typography variant="body2" sx={{ maxWidth: '80ch' }}>
          No changes yet. A change alters one part of a page — its words, a link, an image or its look — for a group of people you
          choose. Everyone else sees the page as it is.
        </Typography>
        {typeof maxLive === 'number' ? (
          <Typography variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary' }}>
            Up to {full(maxLive)} swaps can run at once.
          </Typography>
        ) : null}
      </Box>
    );
  } else if (!scale) {
    list = <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1.75 }}>{rows.map(render)}</Box>;
  } else {
    const needle = q.trim().toLowerCase();
    const found = rows.filter((r) => !needle || r.name.toLowerCase().includes(needle) || String(r.page_value || 'every page').toLowerCase().includes(needle));
    const count = (st) => found.filter((r) => stateOf(r) === st).length;
    const chips = [['all', 'All', found.length], ...['site', 'place', 'running', 'on', 'refused', 'off', 'paused'].map((st) => [st, SWAP_CHIP[st].label, count(st)])]
      .filter(([id, , n]) => id === 'all' || n > 0);
    const want = (r) => filter === 'all' || stateOf(r) === filter;
    const groups = [
      { id: 'file', title: siteOk === true ? 'In the file your site loads' : 'First in line', note: siteOk === true ? null : 'These run first once your site can show changes.', rows: found.filter((r) => r.enabled && r.in_tag && !r.refused_because && want(r)) },
      { id: 'place', title: 'Waiting for a place', note: placeLine(maxLive), warn: true, rows: found.filter((r) => r.enabled && !r.in_tag && !r.refused_because && want(r)) },
      { id: 'refused', title: 'Refused', rows: found.filter((r) => r.enabled && r.refused_because && want(r)) },
      { id: 'off', title: 'Switched off', rows: found.filter((r) => !r.enabled && want(r)) },
    ].filter((g) => g.rows.length > 0);
    list = (
      <Box sx={{ mt: 1.75 }}>
        <TextField
          size="small"
          type="search"
          placeholder="Find a swap by name or page"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          sx={{ width: '100%', maxWidth: { sm: 420 } }}
          slotProps={{
            htmlInput: { 'aria-label': 'Find a swap by name or page' },
            input: { startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> },
          }}
        />
        <Box role="toolbar" aria-label="Show changes by state" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.25 }}>
          {chips.map(([id, label, n]) => (
            <Chip
              key={id}
              label={`${label} ${full(n)}`}
              variant={filter === id ? 'filled' : 'outlined'}
              aria-pressed={filter === id}
              onClick={() => setFilter(id)}
            />
          ))}
        </Box>
        {groups.length === 0 ? (
          <Typography variant="body2" sx={{ mt: 2, color: 'text.secondary' }}>No swap matches that.</Typography>
        ) : (
          groups.map((g) => (
            <Group
              key={g.id}
              {...g}
              open={openGroups[g.id] ?? false}
              onOpen={(id) => setOpenGroups((o) => ({ ...o, [id]: !(o[id] ?? false) }))}
              render={render}
            />
          ))
        )}
      </Box>
    );
  }

  return (
    <Card variant="outlined" component="section" aria-label="Your changes" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, minHeight: 32 }}>
        <Typography component="h3" variant="subtitle2">Your changes</Typography>
        {anyOn && !paused ? (
          <Button size="small" variant="outlined" startIcon={<PauseRoundedIcon />} disabled={busy !== ''} onClick={onPause} sx={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
            Pause all
          </Button>
        ) : null}
      </Box>
      {rows.length > 0 && caption ? (
        <>
          <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>{caption}</Typography>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>{REACH_LIMIT}</Typography>
        </>
      ) : null}
      {okCopy ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>{okCopy}</Typography>
          <Button size="small" onClick={onRecheck} sx={{ minHeight: 0, py: 0 }}>Check again</Button>
        </Box>
      ) : null}
      {pauseNote ? <Typography role="status" variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>{pauseNote}</Typography> : null}
      {problem ? <Typography role="alert" variant="body2" sx={{ mt: 1, color: SEVERITIES.warn.ink }}>{problem}</Typography> : null}
      {flash?.id === 'list' ? <Typography role="status" variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>{flash.text}</Typography> : null}
      {list}
    </Card>
  );
}

SwapList.propTypes = {
  busy: PropTypes.string,
  flash: PropTypes.object,
  host: PropTypes.string.isRequired,
  okCopy: PropTypes.string,
  onDelete: PropTypes.func.isRequired,
  onEdit: PropTypes.func.isRequired,
  onPause: PropTypes.func.isRequired,
  onPreview: PropTypes.func.isRequired,
  onRecheck: PropTypes.func,
  onToggle: PropTypes.func.isRequired,
  pauseNote: PropTypes.string,
  paused: PropTypes.bool,
  problem: PropTypes.string,
  rows: PropTypes.array.isRequired,
  scale: PropTypes.bool,
  siteOk: PropTypes.bool,
  state: PropTypes.object.isRequired,
};
