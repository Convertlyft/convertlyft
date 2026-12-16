import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Chip from '@mui/material/Chip';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { tinted } from '../../internals/severity';
import { TONE_CHIP, catalogueEntry } from '../../internals/alert-catalogue';

/**
 * The row anatomy a suggestion and a catalogue entry share (app audit
 * 2026-09-30, 06-follow-up/alerts): the switch as the main control, then the
 * title and its tone chip, the actions at the right, and the lines under them.
 * Switching it on IS creating the alert — there is no form above it.
 *
 * While a write runs the switch reads as on, with "Saving…" beside it (no
 * spinner: polish-guard keeps loading in words and shapes), and every control
 * on the page is disabled; a refusal springs it back.
 */
export default function AlertSwitchRow({ conditionKey, title, switchLabel, busyKey, rowKey, switchDisabled, onSwitch, actions, children }) {
  const entry = catalogueEntry(conditionKey);
  const tone = TONE_CHIP[entry.tone] ?? TONE_CHIP.info;
  const busy = busyKey === rowKey;
  return (
    <Box
      data-row={rowKey}
      sx={{
        p: 2,
        display: 'grid',
        gridTemplateColumns: { xs: '52px minmax(0,1fr)', md: '52px minmax(0,1fr) auto' },
        columnGap: 1,
        rowGap: 0.5,
        borderTop: '1px solid',
        borderColor: 'divider',
        '&:first-of-type': { borderTop: 0 },
      }}
    >
      <Box sx={{ gridRow: { md: 'span 2' }, display: 'flex', alignItems: 'flex-start', mt: '-6px' }}>
        <Switch
          checked={busy}
          disabled={busyKey !== null || switchDisabled}
          onChange={(e) => { if (e.target.checked) onSwitch(); }}
          slotProps={{ input: { 'aria-label': switchLabel } }}
        />
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, minWidth: 0 }}>
        <Typography component="h4" variant="subtitle2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</Typography>
        <Chip size="small" label={tone.label} sx={{ flexShrink: 0, ...tinted(tone.severity) }} />
        {busy && <Typography variant="caption" role="status" sx={{ color: 'text.secondary' }}>Saving…</Typography>}
      </Box>
      <Box sx={{ gridColumn: { xs: '2', md: '3' }, gridRow: { xs: 3, md: 1 }, order: { xs: 9, md: 0 }, display: 'flex', flexWrap: 'wrap', gap: 0.5, justifyContent: { xs: 'flex-start', md: 'flex-end' }, alignItems: 'flex-start' }}>
        {actions}
      </Box>
      <Box sx={{ gridColumn: { xs: '2', md: '2 / 4' }, minWidth: 0 }}>{children}</Box>
    </Box>
  );
}

AlertSwitchRow.propTypes = {
  actions: PropTypes.node,
  busyKey: PropTypes.string,
  children: PropTypes.node,
  conditionKey: PropTypes.string.isRequired,
  onSwitch: PropTypes.func.isRequired,
  rowKey: PropTypes.string.isRequired,
  switchDisabled: PropTypes.bool,
  switchLabel: PropTypes.string.isRequired,
  title: PropTypes.string.isRequired,
};
