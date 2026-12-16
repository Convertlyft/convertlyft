import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Drawer from '@mui/material/Drawer';
import IconButton from '@mui/material/IconButton';
import ListSubheader from '@mui/material/ListSubheader';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import FilterListRoundedIcon from '@mui/icons-material/FilterListRounded';
import { fullNumber } from '../../internals/homeFormat';
import { SORTS, activeFilters, stepName } from '../../internals/sessionsPage';

// THE FILTERS (Sessions redesign, brief changes 8–10): "What they did", with an
// optional "but not"; Channel, Device and Country with their range counts; Has
// a replay; one Sort menu. On a phone: a Filters button that opens them as a
// sheet, the Sort beside it, and what is on as removable chips.

const PATH = '__path';
const MONO = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.8125rem' };
const shrink = { inputLabel: { shrink: true } };
const empty = (word) => <Box component="span" sx={{ color: 'text.secondary' }}>{word}</Box>;
const counted = (label, n, mono, about = false) => (
  <>
    <Box component="span" sx={mono ? MONO : undefined}>{label}</Box>
    {n == null ? null : <Box component="span" sx={{ color: 'text.secondary', ml: 0.75, fontVariantNumeric: 'tabular-nums' }}>· {about ? 'about ' : ''}{fullNumber(n)}</Box>}
  </>
);

function Menu({ label, value, options, onChange, emptyWord, width }) {
  const byValue = Object.fromEntries(options.map((o) => [o.value, o]));
  return (
    <TextField
      select
      size="small"
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      sx={width === '100%' ? { width } : { minWidth: width, maxWidth: 380 }}
      slotProps={{
        ...shrink,
        select: {
          displayEmpty: true,
          renderValue: (v) => (v ? (byValue[v] ? counted(byValue[v].label, byValue[v].n) : v) : empty(emptyWord)),
        },
      }}
    >
      <MenuItem value="">{emptyWord}</MenuItem>
      {options.map((o) => (
        <MenuItem key={o.value} value={o.value}>{counted(o.label, o.n)}</MenuItem>
      ))}
    </TextField>
  );
}

Menu.propTypes = {
  emptyWord: PropTypes.string.isRequired,
  label: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  options: PropTypes.array.isRequired,
  value: PropTypes.string.isRequired,
  width: PropTypes.any,
};

function StepMenu({ label, value, groups, onChange, emptyWord, withPath, width, exclude }) {
  const flat = Object.fromEntries(groups.flatMap((g) => g.options.map((o) => [o.value, o])));
  const items = [<MenuItem key="none" value="">{emptyWord}</MenuItem>];
  for (const g of groups) {
    const opts = g.options.filter((o) => o.value !== exclude);
    if (!opts.length) continue;
    items.push(<ListSubheader key={`h-${g.label}`} sx={{ lineHeight: '32px' }}>{g.label}</ListSubheader>);
    for (const o of opts) items.push(<MenuItem key={o.value} value={o.value}>{counted(o.label, o.n, !o.known, o.about)}</MenuItem>);
  }
  if (withPath) {
    items.push(<ListSubheader key="h-pages" sx={{ lineHeight: '32px' }}>Pages</ListSubheader>);
    items.push(<MenuItem key={PATH} value={PATH}>Visited a page whose address contains…</MenuItem>);
  }
  return (
    <TextField
      select
      size="small"
      label={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      sx={width === '100%' ? { width } : { minWidth: width, maxWidth: 380 }}
      slotProps={{
        ...shrink,
        select: {
          displayEmpty: true,
          renderValue: (v) => {
            if (!v) return empty(emptyWord);
            if (v === PATH) return 'A page whose address contains…';
            return flat[v] ? counted(flat[v].label, flat[v].n, !flat[v].known, flat[v].about) : stepName(v);
          },
        },
      }}
    >
      {items}
    </TextField>
  );
}

StepMenu.propTypes = {
  emptyWord: PropTypes.string.isRequired,
  exclude: PropTypes.string,
  groups: PropTypes.array.isRequired,
  label: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  value: PropTypes.string.isRequired,
  width: PropTypes.any,
  withPath: PropTypes.bool,
};

/** The page-address field: typing waits a moment, so "pricing" is one read, not seven. */
function PathField({ value, onChange, width }) {
  const [text, setText] = React.useState(value);
  React.useEffect(() => setText(value), [value]);
  React.useEffect(() => {
    if (text === value) return undefined;
    const t = setTimeout(() => onChange(text), 500);
    return () => clearTimeout(t);
  }, [text, value, onChange]);
  return (
    <TextField
      size="small"
      label="Page address contains"
      placeholder="For example /pricing"
      value={text}
      autoFocus={!value}
      onChange={(e) => setText(e.target.value.slice(0, 200))}
      slotProps={shrink}
      sx={{ width }}
    />
  );
}

PathField.propTypes = { onChange: PropTypes.func.isRequired, value: PropTypes.string.isRequired, width: PropTypes.any };

function Controls({ filters, menus, groups, withReplay, onChange, stacked }) {
  const [pathOpen, setPathOpen] = React.useState(Boolean(filters.path));
  const what = filters.event || (pathOpen || filters.path ? PATH : '');
  const w = (px) => (stacked ? '100%' : px);
  const onPath = React.useCallback((v) => onChange({ path: v }), [onChange]);
  return (
    <>
      <StepMenu
        label="What they did"
        emptyWord="Anything"
        value={what}
        groups={groups}
        withPath
        width={w(250)}
        onChange={(v) => {
          setPathOpen(v === PATH);
          onChange(v === PATH ? { event: '' } : { event: v, path: '', ...(v ? {} : { didnt: '' }) });
        }}
      />
      {/* QA-087: a page filter in effect is shown with an event too (What to do's "Watch these visits" sets both). */}
      {(what === PATH || filters.path) && <PathField value={filters.path} onChange={onPath} width={w(220)} />}
      {what && (
        <StepMenu label="but not" emptyWord="Nothing" value={filters.didnt} groups={groups} exclude={filters.event} width={w(250)} onChange={(v) => onChange({ didnt: v })} />
      )}
      <Menu label="Channel" emptyWord="All channels" value={filters.channel} options={menus.channel} width={w(170)} onChange={(v) => onChange({ channel: v })} />
      <Menu label="Device" emptyWord="All devices" value={filters.device} options={menus.device} width={w(170)} onChange={(v) => onChange({ device: v })} />
      <Menu label="Country" emptyWord="All countries" value={filters.country} options={menus.country} width={w(170)} onChange={(v) => onChange({ country: v })} />
      <Chip
        clickable
        aria-pressed={filters.replay}
        color={filters.replay ? 'primary' : 'default'}
        variant={filters.replay ? 'filled' : 'outlined'}
        onClick={() => onChange({ replay: !filters.replay })}
        label={<>Has a replay <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums', ml: 0.5 }}>{fullNumber(withReplay)}</Box></>}
        sx={{ height: 36, alignSelf: stacked ? 'flex-start' : 'center' }}
      />
    </>
  );
}

Controls.propTypes = {
  filters: PropTypes.object.isRequired,
  groups: PropTypes.array.isRequired,
  menus: PropTypes.object.isRequired,
  onChange: PropTypes.func.isRequired,
  stacked: PropTypes.bool,
  withReplay: PropTypes.number,
};

function Sort({ value, onChange, width }) {
  return (
    <TextField select size="small" label="Sort" value={value} onChange={(e) => onChange(e.target.value)} slotProps={shrink} sx={{ width }}>
      {Object.entries(SORTS).map(([k, s]) => <MenuItem key={k} value={k}>{s.label}</MenuItem>)}
    </TextField>
  );
}

Sort.propTypes = { onChange: PropTypes.func.isRequired, value: PropTypes.string.isRequired, width: PropTypes.any };

export default function SessionsFilters({ filters, counts, menus, groups, withReplay, onChange, onClear, active, phone }) {
  const [sheet, setSheet] = React.useState(false);
  const on = activeFilters(filters, counts);
  if (phone) {
    return (
      <Box sx={{ width: '100%' }}>
        <Stack direction="row" spacing={1}>
          <Button variant="outlined" size="small" startIcon={<FilterListRoundedIcon />} onClick={() => setSheet(true)} sx={{ flexShrink: 0 }}>
            Filters{on.length ? ` · ${on.length}` : ''}
          </Button>
          <Sort value={filters.sort} onChange={(v) => onChange({ sort: v })} width="100%" />
        </Stack>
        {on.length > 0 && (
          <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.75, mt: 1 }}>
            {on.map((f) => <Chip key={f.label} size="small" label={f.label} onDelete={() => onChange(f.patch)} />)}
          </Stack>
        )}
        <Drawer anchor="bottom" open={sheet} onClose={() => setSheet(false)} slotProps={{ paper: { 'aria-label': 'Filters', sx: { height: '100%' } } }}>
          <Stack spacing={2} sx={{ p: 2 }}>
            <Stack direction="row" sx={{ alignItems: 'center' }}>
              <Typography variant="h6" sx={{ flexGrow: 1 }}>Filters</Typography>
              <IconButton aria-label="Close filters" onClick={() => setSheet(false)}><CloseRoundedIcon /></IconButton>
            </Stack>
            <Controls filters={filters} menus={menus} groups={groups} withReplay={withReplay} onChange={onChange} stacked />
            <Stack direction="row" spacing={1}>
              <Button variant="contained" onClick={() => setSheet(false)}>Done</Button>
              {active && <Button color="inherit" onClick={onClear}>Clear filters</Button>}
            </Stack>
          </Stack>
        </Drawer>
      </Box>
    );
  }
  return (
    <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center', width: '100%' }}>
      <Controls filters={filters} menus={menus} groups={groups} withReplay={withReplay} onChange={onChange} />
      {/* Clear filters sits with the Sort, so it never wraps onto a line alone (critic r1). */}
      <Stack direction="row" spacing={1} sx={{ ml: 'auto', alignItems: 'center' }}>
        {active && <Button color="inherit" size="small" onClick={onClear} sx={{ whiteSpace: 'nowrap' }}>Clear filters</Button>}
        <Sort value={filters.sort} onChange={(v) => onChange({ sort: v })} width={170} />
      </Stack>
    </Stack>
  );
}

SessionsFilters.propTypes = {
  active: PropTypes.bool,
  counts: PropTypes.object,
  filters: PropTypes.object.isRequired,
  groups: PropTypes.array.isRequired,
  menus: PropTypes.object.isRequired,
  onChange: PropTypes.func.isRequired,
  onClear: PropTypes.func.isRequired,
  phone: PropTypes.bool,
  withReplay: PropTypes.number,
};
