import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Checkbox from '@mui/material/Checkbox';
import Chip from '@mui/material/Chip';
import FormControl from '@mui/material/FormControl';
import FormHelperText from '@mui/material/FormHelperText';
import FormLabel from '@mui/material/FormLabel';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Select from '@mui/material/Select';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import { MONO } from '../Copyable';
import { SEVERITIES, tinted } from '../../internals/severity';
import {
  DEFAULT_EXPIRY_DAYS,
  EXPIRY_CHOICES,
  createBlocker,
  expiresOn,
  readScopes,
  scopeTools,
  scopesToSend,
  writeScopes,
} from '../../internals/developer-tokens';

// THE CREATE ROW (Developer redesign, app audit 2026-09-30).
//
// It was fourteen unticked raw scope names that pushed the one live token
// below the fold, with a greyed-out button that never said why. Now it is one
// row: what the token is for · what it may do (two choices) · when it expires ·
// Create token. Giving a token every read scope — the shape of the one live
// [removed when published: a note that named a real site or a private business detail]
// only under "Choose scopes", and each scope is described by the questions its
// tools answer, which the manifest already publishes as tool titles.
//
// Every scope, title and count is read off the manifest. Nothing is typed in.

const quiet = { color: 'text.secondary' };
const helper = { mx: 0, mt: 0.75, fontSize: 12, lineHeight: 1.45 };

/** One scope: its box, its name, the "writes" chip, and the questions its tools answer. */
function ScopeItem({ scope, writes, manifest, checked, onToggle }) {
  const [more, setMore] = React.useState(false);
  const id = React.useId();
  const { shown, rest, what } = scopeTools(scope, manifest);
  let line = what ?? scope;
  if (shown.length) line = shown.join(' · ');
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: '36px minmax(0, 1fr)', alignItems: 'start', py: { xs: 0.75, sm: 0.5 } }}>
      <Checkbox id={`${id}-box`} checked={checked} onChange={() => onToggle(scope)} slotProps={{ input: { 'aria-describedby': `${id}-what` } }} sx={{ mt: 0.5, ml: 0 }} />
      <Box sx={{ minWidth: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <Typography component="label" htmlFor={`${id}-box`} sx={{ ...MONO, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
            {scope}
          </Typography>
          {writes && (
            <Chip size="small" label="writes" title="A token with this scope can change something, not only read" sx={{ ...tinted(SEVERITIES.warn.color), height: 20, fontSize: 11 }} />
          )}
        </Box>
        <Typography id={`${id}-what`} variant="caption" sx={{ ...quiet, display: 'block', lineHeight: 1.45 }}>
          {line}
          {rest.length > 0 && !more && (
            <>
              {' · '}
              <Link component="button" type="button" variant="caption" title={[...shown, ...rest].join(' · ')} onClick={() => setMore(true)} sx={{ color: 'text.primary', verticalAlign: 'baseline' }}>
                and {rest.length.toLocaleString('en-US')} more
              </Link>
            </>
          )}
          {more && ` · ${rest.join(' · ')}`}
        </Typography>
      </Box>
    </Box>
  );
}

ScopeItem.propTypes = {
  scope: PropTypes.string,
  writes: PropTypes.bool,
  manifest: PropTypes.object,
  checked: PropTypes.bool,
  onToggle: PropTypes.func,
};

// CVL-931: one Select all / Clear per column, so the writes are only ever ticked by their own button.
function ScopeColumn({ title, scopes, writes, manifest, ticked, onToggle, onSetAll }) {
  const id = React.useId();
  const all = scopes.length > 0 && scopes.every((s) => ticked.includes(s));
  return (
    <Box role="group" aria-labelledby={`${id}-title`} sx={{ minWidth: 0 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Typography id={`${id}-title`} variant="overline" sx={{ ...quiet, display: 'block', lineHeight: 1.5, letterSpacing: '0.06em' }}>
          {title}
        </Typography>
        {/* Clear is a quiet button (quiet-buttons.test.ts); Select all is the column's action. */}
        {all ? (
          <Button size="small" color="inherit" onClick={() => onSetAll(scopes, false)} sx={{ minHeight: { xs: 44, sm: 32 }, flexShrink: 0 }}>Clear</Button>
        ) : (
          <Button size="small" onClick={() => onSetAll(scopes, true)} sx={{ minHeight: { xs: 44, sm: 32 }, flexShrink: 0 }}>Select all</Button>
        )}
      </Box>
      {scopes.map((scope) => (
        <ScopeItem key={scope} scope={scope} writes={writes} manifest={manifest} checked={ticked.includes(scope)} onToggle={onToggle} />
      ))}
    </Box>
  );
}

ScopeColumn.propTypes = {
  title: PropTypes.string,
  scopes: PropTypes.array,
  writes: PropTypes.bool,
  manifest: PropTypes.object,
  ticked: PropTypes.array,
  onToggle: PropTypes.func,
  onSetAll: PropTypes.func,
};

export default function TokenCreateRow({ manifest, onCreate }) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const wide = useMediaQuery(theme.breakpoints.up('lg'), { noSsr: true });
  const ids = React.useId();
  const [name, setName] = React.useState('');
  const [pick, setPick] = React.useState(null);
  const [ticked, setTicked] = React.useState([]);
  const [days, setDays] = React.useState(DEFAULT_EXPIRY_DAYS);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState(null);

  const reads = readScopes(manifest);
  const writes = writeScopes(manifest);
  const blocker = createBlocker(name, pick, ticked);
  const toggle = (scope) => setTicked((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
  const setAll = (scopes, on) => setTicked((prev) => [...prev.filter((s) => !scopes.includes(s)), ...(on ? scopes : [])]);

  const create = async () => {
    setBusy(true);
    setFailure(null);
    const result = await onCreate({ name: name.trim(), scopes: scopesToSend(pick, ticked, manifest), days });
    setBusy(false);
    if (result.ok) {
      setName('');
      setPick(null);
      setTicked([]);
      return;
    }
    setFailure(result.failure);
  };

  const pickHelp =
    pick === 'read'
      ? `Every scope that only reads. Leaves out the ${writes.length.toLocaleString('en-US')} that change something.`
      : pick === 'choose'
        ? 'Tick what it needs below.'
        : null;

  return (
    <Box data-block="token-create">
      <Box
        sx={{
          display: 'grid',
          gap: 2,
          mt: 2.5,
          alignItems: 'start',
          gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))', lg: 'minmax(200px, 1fr) auto 150px auto' },
        }}
      >
        <FormControl sx={{ minWidth: 0 }}>
          <FormLabel htmlFor={`${ids}-name`}>What is this token for</FormLabel>
          <TextField
            id={`${ids}-name`}
            size="small"
            placeholder="Claude on my laptop"
            autoComplete="off"
            value={name}
            onChange={(e) => setName(e.target.value)}
            helperText="A token you cannot describe is one nobody dares revoke."
            slotProps={{
              // The server takes 1 to 120 characters (MAX_TOKEN_NAME).
              htmlInput: { maxLength: 120 },
              formHelperText: { sx: helper },
            }}
          />
        </FormControl>

        <FormControl sx={{ minWidth: 0 }}>
          <FormLabel id={`${ids}-pick`} component="span">What it may do</FormLabel>
          <ToggleButtonGroup
            exclusive
            value={pick}
            onChange={(_e, v) => setPick(v)}
            aria-labelledby={`${ids}-pick`}
            orientation={phone ? 'vertical' : 'horizontal'}
            fullWidth={!wide}
            size="small"
            sx={{
              // CVL-931: the theme draws the group a 1px border outside its 100% width, 2px past the column.
              boxSizing: 'border-box',
              // A hairline between the two choices, across or stacked; the theme draws none.
              '& .MuiToggleButtonGroup-grouped:not(:first-of-type)': phone
                ? { borderTop: '1px solid', borderColor: 'divider' }
                : { borderLeft: '1px solid', borderColor: 'divider' },
            }}
          >
            <ToggleButton value="read" sx={{ justifyContent: phone ? 'flex-start' : 'center', minHeight: phone ? 44 : 40 }}>
              Read everything · {reads.length.toLocaleString('en-US')} {reads.length === 1 ? 'scope' : 'scopes'}
            </ToggleButton>
            <ToggleButton
              value="choose"
              aria-controls={`${ids}-scopes`}
              aria-expanded={pick === 'choose'}
              sx={{ justifyContent: phone ? 'flex-start' : 'center', minHeight: phone ? 44 : 40 }}
            >
              Choose scopes
            </ToggleButton>
          </ToggleButtonGroup>
          {pickHelp && <FormHelperText sx={helper}>{pickHelp}</FormHelperText>}
        </FormControl>

        <FormControl sx={{ minWidth: 0 }}>
          <FormLabel id={`${ids}-days`}>Expires</FormLabel>
          <Select size="small" labelId={`${ids}-days`} value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {EXPIRY_CHOICES.map((c) => (
              <MenuItem key={c.days} value={c.days}>{c.label}</MenuItem>
            ))}
          </Select>
          <FormHelperText sx={{ ...helper, whiteSpace: 'nowrap' }}>Stops working {expiresOn(new Date(), days)}</FormHelperText>
        </FormControl>

        <Box sx={{ minWidth: 0 }}>
          <FormLabel component="span" aria-hidden sx={{ display: { xs: 'none', lg: 'block' }, visibility: 'hidden' }}>&nbsp;</FormLabel>
          <Button
            variant="contained"
            disabled={busy || Boolean(blocker)}
            onClick={create}
            aria-describedby={blocker ? `${ids}-why` : undefined}
            sx={{ height: phone ? 44 : 40, width: { xs: '100%', lg: 'auto' }, whiteSpace: 'nowrap' }}
          >
            {busy ? 'Creating…' : 'Create token'}
          </Button>
          {blocker && (
            <Typography id={`${ids}-why`} variant="caption" sx={{ ...quiet, display: 'block', mt: 0.75, lineHeight: 1.45, textAlign: { xs: 'center', lg: 'left' }, maxWidth: { lg: 140 } }}>
              {blocker}
            </Typography>
          )}
        </Box>
      </Box>

      {failure && (
        <Alert severity={failure.severity} sx={{ mt: 2 }}>
          {failure.message}
        </Alert>
      )}

      {pick === 'choose' && (
        <Box id={`${ids}-scopes`} sx={{ mt: 2, pt: 1.75, borderTop: 1, borderColor: 'divider' }}>
          <Typography variant="caption" sx={{ ...quiet, display: 'block' }}>
            This is the whole list. Anything not here, no token can do. Under each scope: the tools that need it.
          </Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, columnGap: 4, rowGap: 1, mt: 1.5 }}>
            <ScopeColumn title={`Reads · ${reads.length.toLocaleString('en-US')}`} scopes={reads} writes={false} manifest={manifest} ticked={ticked} onToggle={toggle} onSetAll={setAll} />
            <ScopeColumn title={`Changes something · ${writes.length.toLocaleString('en-US')}`} scopes={writes} writes manifest={manifest} ticked={ticked} onToggle={toggle} onSetAll={setAll} />
          </Box>
        </Box>
      )}
    </Box>
  );
}

TokenCreateRow.propTypes = {
  manifest: PropTypes.object.isRequired,
  onCreate: PropTypes.func.isRequired,
};
