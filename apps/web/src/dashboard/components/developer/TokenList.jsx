import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import TableScroll from '../TableScroll';
import { MONO } from '../Copyable';
import { SEVERITIES, tinted } from '../../internals/severity';
import {
  PAGE_SIZE,
  arrangeTokens,
  expiryOf,
  lastUsedText,
  scopeSummary,
  shortDate,
  stamp,
} from '../../internals/developer-tokens';

// THE TOKEN LIST — directly under the create row, with no sub-heading
// (Developer redesign, app audit 2026-09-30).
//
// One row per token: Name | May do | Last used | Expires | Revoke. The old
// separate State column is gone; the state reads from Expires ("in 43 days",
// "Expired Aug 20, 2026", "Revoked Oct 1, 2026"). No green chip on a live
// token and no amber chip on a spent one: amber appears only as "Expires in N
// days" on a live token with 7 or fewer days left, a real warning. Expired and
// revoked rows fold under "Expired or revoked · N", in secondary text and with
// no Revoke.
//
// AT 390 EACH TOKEN IS A STACKED ROW with Revoke beside the name, because the
// table put Revoke — the only action on a row — off the right edge. Both
// layouts are in the DOM and CSS shows one, the same way Site health's page
// list does.
//
// REVOKE HERE ONLY ASKS. The row button hands the token to the confirm dialog;
// no request leaves this file.

const WCHIP_TITLE = 'A token with this scope can change something, not only read';

function WritesChip() {
  return <Chip size="small" label="writes" title={WCHIP_TITLE} sx={{ ...tinted(SEVERITIES.warn.color), height: 20, fontSize: 11 }} />;
}

function NameBlock({ row, off }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: { xs: off ? 500 : 600, sm: off ? 400 : 500 }, overflowWrap: 'anywhere' }}>
        {row.name}
      </Typography>
      <Typography variant="caption" sx={{ ...MONO, fontSize: 11.5, color: 'text.secondary', display: 'block', overflowWrap: 'anywhere' }}>
        {row.token_id}
        {row.created_at ? ` · created ${shortDate(row.created_at)}` : ''}
      </Typography>
    </Box>
  );
}

NameBlock.propTypes = { row: PropTypes.object, off: PropTypes.bool };

function ScopesToggle({ row, writes, open, onToggle }) {
  const s = scopeSummary(row.scopes, writes);
  const label = [s.readLabel, s.writeLabel].filter(Boolean).join(' · ') || 'No scopes';
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 0.5 }}>
      <Button
        size="small"
        color="inherit"
        aria-expanded={open}
        onClick={onToggle}
        endIcon={<ChevronRightRoundedIcon sx={{ transform: open ? 'rotate(90deg)' : 'none', transition: 'transform 150ms ease' }} />}
        sx={{ ml: -1, px: 1, fontWeight: 500, whiteSpace: 'nowrap' }}
      >
        {label}
      </Button>
      {s.writes > 0 && <WritesChip />}
    </Box>
  );
}

ScopesToggle.propTypes = { row: PropTypes.object, writes: PropTypes.array, open: PropTypes.bool, onToggle: PropTypes.func };

const ScopeList = ({ row }) => (
  <Typography sx={{ ...MONO, color: 'text.secondary', overflowWrap: 'anywhere', lineHeight: 1.6 }}>
    {(row.scopes ?? []).join(', ')}
  </Typography>
);

ScopeList.propTypes = { row: PropTypes.object };

/** "in 43 days", or the one amber chip a live token can earn. */
function ExpiresText({ e, phone }) {
  return e.warn ? (
    <Chip size="small" label={`Expires ${e.text}`} title={e.title ?? undefined} sx={{ ...tinted(SEVERITIES.warn.color), height: 22 }} />
  ) : (
    <Box component="span" title={e.title ?? undefined} sx={{ cursor: e.title ? 'help' : undefined, whiteSpace: phone ? 'normal' : 'nowrap' }}>
      {e.text}
    </Box>
  );
}

ExpiresText.propTypes = { e: PropTypes.object, phone: PropTypes.bool };

function LastUsed({ row, now }) {
  const text = lastUsedText(row.last_used_at, now);
  return (
    <Box component="span" title={row.last_used_at ? stamp(row.last_used_at) : undefined} sx={{ cursor: row.last_used_at ? 'help' : undefined }}>
      {text}
    </Box>
  );
}

LastUsed.propTypes = { row: PropTypes.object, now: PropTypes.instanceOf(Date) };

const RevokeButton = ({ row, onAsk }) => (
  <Button size="small" color="error" aria-label={`Revoke ${row.name}`} onClick={() => onAsk(row)} sx={{ minWidth: 0 }}>
    Revoke
  </Button>
);

RevokeButton.propTypes = { row: PropTypes.object, onAsk: PropTypes.func };

/** One token as a table row (600px and up). */
function TableItem({ row, ctx }) {
  const e = expiryOf(row, ctx.now, { justRevoked: ctx.revokedNow.includes(row.id) });
  const open = ctx.open.has(row.id);
  const tone = e.off ? { color: 'text.secondary' } : null;
  return (
    <>
      <TableRow sx={{ bgcolor: ctx.pinned.includes(row.id) ? 'action.selected' : undefined }}>
        <TableCell sx={tone}><NameBlock row={row} off={e.off} /></TableCell>
        <TableCell sx={tone}><ScopesToggle row={row} writes={ctx.writes} open={open} onToggle={() => ctx.toggle(row.id)} /></TableCell>
        <TableCell sx={{ ...tone, whiteSpace: 'nowrap' }}><LastUsed row={row} now={ctx.now} /></TableCell>
        <TableCell sx={tone}><ExpiresText e={e} /></TableCell>
        <TableCell align="right">{!e.off && <RevokeButton row={row} onAsk={ctx.onAsk} />}</TableCell>
      </TableRow>
      {open && (
        <TableRow>
          <TableCell colSpan={5} sx={{ pt: 0 }}><ScopeList row={row} /></TableCell>
        </TableRow>
      )}
    </>
  );
}

TableItem.propTypes = { row: PropTypes.object, ctx: PropTypes.object };

/** One token as a stacked row (phone): name and Revoke, scopes, the open list, then the dates. */
function StackItem({ row, ctx }) {
  const e = expiryOf(row, ctx.now, { justRevoked: ctx.revokedNow.includes(row.id) });
  const open = ctx.open.has(row.id);
  return (
    <Box
      component="li"
      sx={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) auto',
        gridTemplateAreas: '"n a" "s s" "x x" "m m"',
        rowGap: 0.25,
        py: 1.25,
        pl: 1.5,
        pr: 0.75,
        borderBottom: 1,
        borderColor: 'divider',
        color: e.off ? 'text.secondary' : undefined,
        bgcolor: ctx.pinned.includes(row.id) ? 'action.selected' : undefined,
      }}
    >
      <Box sx={{ gridArea: 'n', minWidth: 0 }}><NameBlock row={row} off={e.off} /></Box>
      <Box sx={{ gridArea: 'a', alignSelf: 'start' }}>{!e.off && <RevokeButton row={row} onAsk={ctx.onAsk} />}</Box>
      <Box sx={{ gridArea: 's' }}><ScopesToggle row={row} writes={ctx.writes} open={open} onToggle={() => ctx.toggle(row.id)} /></Box>
      {open && <Box sx={{ gridArea: 'x', pb: 0.5 }}><ScopeList row={row} /></Box>}
      <Typography variant="caption" sx={{ gridArea: 'm', color: 'text.secondary' }}>
        <span>Last used <LastUsed row={row} now={ctx.now} /></span>
        {' · '}
        <span>{e.off || e.warn ? null : 'Expires '}<ExpiresText e={e} phone /></span>
      </Typography>
    </Box>
  );
}

StackItem.propTypes = { row: PropTypes.object, ctx: PropTypes.object };

const quiet = { color: 'text.secondary' };

export default function TokenList({ tokens, writes, pinned, revokedNow, onAskRevoke }) {
  const [query, setQuery] = React.useState('');
  const [shown, setShown] = React.useState(PAGE_SIZE);
  const [fold, setFold] = React.useState(false);
  const [open, setOpen] = React.useState(() => new Set());
  // A revoke that just landed moves its row into the fold; open the fold so
  // the person sees it arrive there rather than watching the row vanish.
  React.useEffect(() => {
    if (revokedNow.length > 0) setFold(true);
  }, [revokedNow.length]);

  const now = new Date();
  const list = arrangeTokens(tokens, now, { pinned, query, shown });
  const toggle = (id) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const ctx = { now, writes, pinned, revokedNow, open, toggle, onAsk: onAskRevoke };

  const noneLine = query.trim()
    ? `No live token matches “${query.trim()}”.`
    : 'No live tokens. Anything that used one is refused.';
  const foldLabel = `Expired or revoked · ${list.off.length.toLocaleString('en-US')}`;
  const foot = list.more > 0 && (
    <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 1, px: 1.5, py: 0.5, bgcolor: 'action.hover', borderTop: 1, borderColor: 'divider' }}>
      <Typography variant="caption" sx={quiet}>
        Showing {list.live.length.toLocaleString('en-US')} of {list.liveTotal.toLocaleString('en-US')}
      </Typography>
      <Button size="small" color="inherit" onClick={() => setShown((n) => n + PAGE_SIZE)}>
        Show {list.more.toLocaleString('en-US')} more
      </Button>
    </Box>
  );
  const foldButton = list.off.length > 0 && (
    <Button
      fullWidth
      color="inherit"
      aria-expanded={fold}
      onClick={() => setFold((v) => !v)}
      startIcon={<ChevronRightRoundedIcon sx={{ transform: fold ? 'rotate(90deg)' : 'none', transition: 'transform 150ms ease' }} />}
      sx={{ justifyContent: 'flex-start', borderRadius: 0, px: 1.5, minHeight: 44, color: 'text.secondary', fontWeight: 500, borderTop: 1, borderColor: 'divider' }}
    >
      {foldLabel}
    </Button>
  );

  return (
    <>
      {list.findable && (
        <TextField
          size="small"
          type="search"
          label="Find a token by name or scope"
          placeholder="claude, reports:read…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(PAGE_SIZE);
          }}
          sx={{ mt: 2.5, width: { xs: '100%', sm: 360 } }}
        />
      )}
      <Box sx={{ mt: list.findable ? 1.5 : 2.5, border: 1, borderColor: 'divider', borderRadius: 1, overflow: 'hidden' }}>
        <Box sx={{ display: { xs: 'none', sm: 'block' } }}>
          <TableScroll label="Tokens for this workspace">
          <Table size="small">
            <TableHead>
              <TableRow>
                {/* CVL-614 review: a min width, so a token's name never folds a letter a line when "May do" grows its writes chip (900-1099px). */}
                <TableCell sx={{ minWidth: 160 }}>Name</TableCell>
                <TableCell sx={{ width: 190 }}>May do</TableCell>
                <TableCell sx={{ width: 110 }}>Last used</TableCell>
                <TableCell sx={{ width: 160 }}>Expires</TableCell>
                <TableCell sx={{ width: 84 }}><Box component="span" sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Action</Box></TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {list.live.map((row) => <TableItem key={row.id} row={row} ctx={ctx} />)}
              {list.liveTotal === 0 && (
                <TableRow><TableCell colSpan={5} sx={quiet}>{noneLine}</TableCell></TableRow>
              )}
              {(foot || foldButton) && (
                <TableRow>
                  <TableCell colSpan={5} sx={{ p: 0, borderBottom: 0 }}>{foot}{foldButton}</TableCell>
                </TableRow>
              )}
              {fold && list.off.map((row) => <TableItem key={row.id} row={row} ctx={ctx} />)}
            </TableBody>
          </Table>
          </TableScroll>
        </Box>
        <Box sx={{ display: { xs: 'block', sm: 'none' } }}>
          <Box component="ul" aria-label="Tokens for this workspace" sx={{ listStyle: 'none', m: 0, p: 0 }}>
            {list.live.map((row) => <StackItem key={row.id} row={row} ctx={ctx} />)}
            {list.liveTotal === 0 && (
              <Box component="li" sx={{ px: 1.5, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
                <Typography variant="body2" sx={quiet}>{noneLine}</Typography>
              </Box>
            )}
          </Box>
          {foot}
          {foldButton}
          {fold && list.off.length > 0 && (
            <Box component="ul" aria-label="Expired or revoked tokens" sx={{ listStyle: 'none', m: 0, p: 0 }}>
              {list.off.map((row) => <StackItem key={row.id} row={row} ctx={ctx} />)}
            </Box>
          )}
        </Box>
      </Box>
    </>
  );
}

TokenList.propTypes = {
  tokens: PropTypes.array.isRequired,
  writes: PropTypes.array,
  pinned: PropTypes.array,
  revokedNow: PropTypes.array,
  onAskRevoke: PropTypes.func.isRequired,
};
