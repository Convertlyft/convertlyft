import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import ListItemText from '@mui/material/ListItemText';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import ProviderMark from './ProviderMark';
import { SEVERITIES, tinted } from '../../internals/severity';
import { formatRoute } from '../../internals/route';
import { COPY, PROVIDERS, menuItems, nextStep, readsLabel, reauthLine, sinceLabel, usedBy } from '../../internals/connectionsPage';

/**
 * One linked account. At a desk it is a table row — account, what it reads,
 * which pages use it, since when, its status, its next step and a ⋯ menu; under
 * ~1,200px it stacks: name, status and ⋯ on top, then what it reads, when, and
 * a full-width next step. Clicking the row does nothing; only its controls act.
 */

const CHIP = {
  ready: { label: 'Connected', sev: 'win' },
  unfinished: { label: 'Not finished', sev: 'warn' },
  reauth: { label: 'Reconnect needed', sev: 'broken' },
};
export const DESK_COLUMNS = '36px minmax(240px, 1fr) 220px 116px 76px 136px 164px 44px';
const TONE_INK = { win: SEVERITIES.win.ink, warn: SEVERITIES.warn.ink, broken: SEVERITIES.broken.ink };

/** A control that cannot act right now keeps its reason on a wrapper: a disabled button shows no tooltip. */
export function Paused({ paused, children }) {
  if (!paused) return children;
  return (
    <Tooltip title={COPY.paused}>
      <Box component="span" sx={{ display: { xs: 'flex', lg: 'inline-flex' }, flexDirection: 'column' }}>
        {children}
      </Box>
    </Tooltip>
  );
}
Paused.propTypes = { children: PropTypes.node, paused: PropTypes.bool };

export default function LinkedRow({ entry, ws, first, highlight, contained, paused, busy, note, waiting, onAct }) {
  const { provider, row, state } = entry;
  const P = PROVIDERS[provider];
  const [anchor, setAnchor] = React.useState(null);
  const native = provider === 'github' && row?.custody === 'native';
  const pages = usedBy(provider);
  const since = sinceLabel(row?.connected_at) ?? '—';
  const reads = readsLabel(row);
  const step = nextStep(entry);
  const chip = CHIP[state];
  const pick = (key) => {
    setAnchor(null);
    onAct(key, entry);
  };
  const opening = native ? 'Opening GitHub…' : 'Opening Pipedream…';

  return (
    <Box
      role="row"
      id={`connection-${provider}`}
      sx={{
        display: 'grid',
        alignItems: 'center',
        columnGap: { xs: 1, lg: 0 },
        px: 2,
        py: { xs: 2, lg: 1.5 },
        minHeight: 64,
        borderTop: first ? { xs: 0, lg: 1 } : 1,
        borderColor: 'divider',
        gridTemplateColumns: { xs: '32px minmax(0, 1fr) auto 44px', lg: DESK_COLUMNS },
        gridTemplateAreas: {
          xs: '"mark name status menu" "cap cap cap cap" "line line line line" "adds adds adds adds" "meta meta meta meta" "note note note note" "act act act act"',
          lg: '"mark name reads used since status act menu" "mark cap reads used since status act menu" "mark adds reads used since status act menu" "mark note note note note note note note"',
        },
        ...(highlight && { boxShadow: (t) => `inset 0 0 0 2px ${(t.vars || t).palette.primary.main}`, borderRadius: 1.5 }),
      }}
    >
      <Box sx={{ gridArea: 'mark', alignSelf: { xs: 'center', lg: 'start' }, pt: { lg: '1px' } }}>
        <ProviderMark provider={provider} />
      </Box>
      <Box role="cell" sx={{ gridArea: 'name', minWidth: 0, alignSelf: { xs: 'center', lg: 'end' }, pr: { lg: 2 } }}>
        <Typography variant="body2" sx={{ fontWeight: { xs: 500, lg: 600 } }}>
          {P.name}
        </Typography>
      </Box>
      {native && (
        <Typography variant="caption" sx={{ gridArea: 'cap', display: 'block', color: 'text.secondary', mt: { xs: 0.5, lg: 0 }, pr: { lg: 2 } }}>
          {COPY.nativeCaption}
        </Typography>
      )}

      {state === 'reauth' ? (
        <Typography variant="caption" sx={{ gridArea: { xs: 'line', lg: 'adds' }, mt: { xs: 0.75, lg: 0.25 }, pr: { lg: 2 }, color: SEVERITIES.broken.ink, fontSize: { xs: 14, lg: 12 } }}>
          {reauthLine(provider)}
        </Typography>
      ) : (
        <Typography
          variant="caption"
          title={P.addsLinked ?? P.adds}
          sx={{
            gridArea: 'adds',
            mt: { xs: 0.5, lg: 0.25 },
            pr: { lg: 2 },
            color: 'text.secondary',
            // GitHub's draft promise is never cut and stays on phones; the Google lines live in Add on a phone.
            display: P.addsLinked ? 'block' : { xs: 'none', lg: '-webkit-box' },
            ...(!P.addsLinked && { WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }),
          }}
        >
          {P.addsLinked ?? P.adds}
        </Typography>
      )}

      <Box
        role="cell"
        sx={{ gridArea: { xs: 'line', lg: 'reads' }, mt: { xs: 0.75, lg: 0 }, pr: { lg: 1.5 }, minWidth: 0, display: { xs: state === 'reauth' ? 'none' : 'block', lg: 'block' } }}
      >
        {state === 'unfinished' ? (
          <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>
            {P.empty}
          </Typography>
        ) : (
          <Typography variant="body2" noWrap title={reads.title}>
            {reads.text}
          </Typography>
        )}
      </Box>
      {/* One cell for both widths: the desk's "Used by" column, the phone's "Used by … · since …" line. */}
      <Box
        role="cell"
        sx={{
          gridArea: { xs: 'meta', lg: 'used' },
          typography: { xs: 'caption', lg: 'body2' },
          color: { xs: 'text.secondary', lg: 'text.primary' },
          mt: { xs: 0.25, lg: 0 },
          pr: { lg: 1.5 },
        }}
      >
        <Box component="span" sx={{ display: { lg: 'none' } }}>
          {pages.length ? 'Used by ' : 'No page uses it yet'}
        </Box>
        {pages.map((p, i) => (
          <React.Fragment key={p.page}>
            {i > 0 && ', '}
            <Link href={formatRoute({ page: p.page, ws }, {})} sx={{ color: 'inherit', font: 'inherit' }}>
              {p.label}
            </Link>
          </React.Fragment>
        ))}
        {!pages.length && (
          <Box component="span" sx={{ display: { xs: 'none', lg: 'inline' }, color: 'text.secondary' }}>
            No page yet
          </Box>
        )}
        <Box component="span" sx={{ display: { lg: 'none' } }}>{` · since ${since}`}</Box>
      </Box>
      <Box role="cell" sx={{ gridArea: 'since', display: { xs: 'none', lg: 'block' } }}>
        <Typography variant="body2">{since}</Typography>
      </Box>
      <Box role="cell" sx={{ gridArea: 'status', justifySelf: { xs: 'end', lg: 'start' } }}>
        <Chip size="small" label={chip.label} sx={tinted(chip.sev)} />
      </Box>
      <Box role="cell" sx={{ gridArea: 'act', display: 'flex', flexDirection: { xs: 'column', lg: 'row' }, flexWrap: 'wrap', gap: 0.5, mt: { xs: step || waiting ? 1.5 : 0, lg: 0 }, '&:empty': { display: 'none' } }}>
        {waiting ? (
          <>
            <Button variant="outlined" size="small" disabled sx={{ minHeight: { xs: 40, lg: 'auto' } }}>
              {COPY.waiting}
            </Button>
            <Button color="inherit" variant="text" size="small" onClick={() => onAct('stopwait', entry)}>
              Stop waiting
            </Button>
          </>
        ) : step?.kind === 'note' ? (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            {step.label}
          </Typography>
        ) : step ? (
          <Paused paused={paused}>
            <Button
              variant={contained ? 'contained' : 'outlined'}
              size="small"
              disabled={paused || Boolean(busy)}
              onClick={() => onAct(step.kind, entry)}
              sx={{ minHeight: { xs: 40, lg: 'auto' }, width: { xs: '100%', lg: 'auto' } }}
            >
              {busy === step.kind ? (step.kind === 'pick' ? 'Listing…' : opening) : step.label}
            </Button>
          </Paused>
        ) : null}
      </Box>
      <Box role="cell" sx={{ gridArea: 'menu', justifySelf: 'end' }}>
        <Paused paused={paused}>
          <IconButton
            size="small"
            aria-label={`More for ${P.name}`}
            aria-haspopup="menu"
            aria-expanded={anchor ? 'true' : undefined}
            disabled={paused}
            onClick={(e) => setAnchor(e.currentTarget)}
            sx={{ width: { xs: 44, lg: 36 }, height: { xs: 44, lg: 36 } }}
          >
            <MoreHorizIcon fontSize="small" />
          </IconButton>
        </Paused>
        <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} slotProps={{ list: { 'aria-label': `More for ${P.name}` } }}>
          {menuItems(entry).flatMap((item) => [
            item.divider ? <Divider key={`${item.key}-divider`} /> : null,
            <MenuItem key={item.key} disabled={item.disabled} onClick={() => pick(item.key)} sx={item.danger ? { color: SEVERITIES.broken.ink } : undefined}>
              <ListItemText primary={item.label} secondary={item.hint} />
            </MenuItem>,
          ])}
        </Menu>
      </Box>
      {note && (
        <Typography variant="body2" role="status" sx={{ gridArea: 'note', mt: 1, color: note.tone ? TONE_INK[note.tone] : 'text.primary' }}>
          {note.text}
          {note.action && (
            <Button variant="text" size="small" onClick={note.action.onClick} sx={{ ml: 1, verticalAlign: 'baseline' }}>
              {note.action.label}
            </Button>
          )}
        </Typography>
      )}
    </Box>
  );
}

LinkedRow.propTypes = {
  busy: PropTypes.string,
  contained: PropTypes.bool,
  entry: PropTypes.shape({ provider: PropTypes.string.isRequired, row: PropTypes.object, state: PropTypes.string.isRequired }).isRequired,
  first: PropTypes.bool,
  highlight: PropTypes.bool,
  note: PropTypes.shape({ action: PropTypes.object, text: PropTypes.string, tone: PropTypes.string }),
  onAct: PropTypes.func.isRequired,
  paused: PropTypes.bool,
  waiting: PropTypes.bool,
  ws: PropTypes.string,
};
