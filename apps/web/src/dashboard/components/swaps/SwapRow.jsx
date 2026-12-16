import * as React from 'react';
import PropTypes from 'prop-types';
import MoreVertRoundedIcon from '@mui/icons-material/MoreVertRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Chip from '@mui/material/Chip';
import Divider from '@mui/material/Divider';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { SEVERITIES, tinted } from '../../internals/severity';
import { PREVIEW_HOURS, SWAP_CHIP, canPreview, dayLabel } from '../../internals/swaps-logic';
import { pageWords, readback } from '../../internals/swaps-draft';

// ONE SWAP, READ BACK (app audit 2026-09-30, 05-grow/swaps): its name, one state
// chip, its own switch, and a ⋮ menu holding Edit, "See it on <site>" and
// Delete — never a bare red Delete beside Edit. Under it, the swap in three
// lines: where, who sees what (the words themselves), and everyone else. At
// phone width the name takes its own line and the controls the line under it.

export default function SwapRow({ row, state, why, terms, host, paused, busy, flash, onToggle, onEdit, onPreview, onDelete }) {
  const [anchor, setAnchor] = React.useState(null);
  const chip = SWAP_CHIP[state] ?? SWAP_CHIP.on;
  const r = readback(row, terms);
  const close = () => setAnchor(null);
  const path = row.page_kind === 'any' ? '/' : row.page_value || '/';
  const preview = canPreview(row, paused);
  return (
    <Box sx={{ p: 1.5, border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper', minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1.25, rowGap: 0.25 }}>
        <Typography variant="body2" sx={{ fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere', flexBasis: { xs: '100%', sm: 'auto' } }}>
          {row.name}
        </Typography>
        {chip.sev ? (
          <Chip size="small" label={chip.label} sx={tinted(chip.sev)} />
        ) : (
          <Chip size="small" variant="outlined" label={chip.label} />
        )}
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.25, ml: 'auto' }}>
          <FormControlLabel
            sx={{ mr: 0.5, '& .MuiFormControlLabel-label': { fontSize: 14, color: 'text.secondary' } }}
            control={
              <Switch
                size="small"
                checked={Boolean(row.enabled)}
                disabled={busy}
                onChange={(e) => onToggle(row, e.target.checked)}
                slotProps={{ input: { 'aria-label': `${row.name} on` } }}
              />
            }
            label={row.enabled ? 'On' : 'Off'}
          />
          <IconButton size="small" aria-label={`More for ${row.name}`} aria-haspopup="menu" aria-expanded={Boolean(anchor)} onClick={(e) => setAnchor(e.currentTarget)}>
            <MoreVertRoundedIcon fontSize="small" />
          </IconButton>
          <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={close} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
            <MenuItem onClick={() => { close(); onEdit(row); }}>Edit</MenuItem>
            {preview ? <MenuItem onClick={() => { close(); onPreview(row); }}>See it on {host}</MenuItem> : null}
            <Divider />
            <MenuItem onClick={() => { close(); onDelete(row); }} sx={{ color: 'error.main' }}>Delete…</MenuItem>
          </Menu>
        </Box>
        {state === 'refused' && why ? (
          <Typography variant="body2" sx={{ flexBasis: '100%', color: SEVERITIES.broken.ink, fontSize: 13 }}>{why}</Typography>
        ) : null}
      </Box>
      <Box sx={{ mt: 0.5, '& p': { maxWidth: '92ch', overflowWrap: 'anywhere' } }}>
        <Typography variant="body2">
          <Box component="span" sx={{ color: 'text.secondary' }}>Where:</Box>
          {r.where.slice('Where:'.length)}
        </Typography>
        <Typography variant="body2">
          {r.lead}{' '}
          <Box component="span" sx={{ fontWeight: 500 }}>{r.value}</Box>
        </Typography>
        {r.rest ? <Typography variant="body2">{r.rest}</Typography> : null}
        <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>
          Saved {dayLabel(row.updated_at ?? row.created_at)}
        </Typography>
        {state === 'place' && why ? (
          <Typography variant="caption" sx={{ display: 'block', color: SEVERITIES.warn.ink }}>{why}</Typography>
        ) : null}
      </Box>
      {preview ? (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 0.75, columnGap: 1.5, mt: 1.25, pt: 1.25, borderTop: 1, borderColor: 'divider' }}>
          <Button size="small" variant="outlined" startIcon={<OpenInNewRoundedIcon />} disabled={busy} onClick={() => onPreview(row)} sx={{ width: { xs: '100%', sm: 'auto' } }}>
            See it on {host}
          </Button>
          <Typography variant="caption" sx={{ color: 'text.secondary', flex: '1 1 300px', maxWidth: '78ch' }}>
            Opens {host}
            {path === '/' ? '' : ` at ${pageWords('exact', path)}`} with this swap shown to you alone, for {PREVIEW_HOURS} hours. It appears a moment after
            the page loads; your visitors never see that.
          </Typography>
        </Box>
      ) : null}
      {flash ? (
        <Typography role="status" variant="caption" sx={{ display: 'block', mt: 1, color: flash.warn ? SEVERITIES.warn.ink : 'text.secondary' }}>
          {flash.text}
        </Typography>
      ) : null}
    </Box>
  );
}

SwapRow.propTypes = {
  busy: PropTypes.bool,
  flash: PropTypes.object,
  host: PropTypes.string.isRequired,
  onDelete: PropTypes.func.isRequired,
  onEdit: PropTypes.func.isRequired,
  onPreview: PropTypes.func.isRequired,
  onToggle: PropTypes.func.isRequired,
  paused: PropTypes.bool,
  row: PropTypes.object.isRequired,
  state: PropTypes.string.isRequired,
  terms: PropTypes.array,
  why: PropTypes.string,
};
