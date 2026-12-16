import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { regroup } from '../../internals/alert-catalogue';

/**
 * The visits rule as a sentence with fields (app audit 2026-09-30,
 * 06-follow-up/alerts): "Tell me when a day has fewer than [43] visits, or more
 * [removed when published: a note that named a real site or a private business detail]
 * is stripped before it is sent (alert-catalogue.js bandParams) and shown back
 * grouped when the field is left.
 *
 * A refusal is said ON the fields: both take the error state, and the service's
 * own sentence sits under them. No separate card.
 */
export default function AlertBandEditor({ lower, upper, onChange, error, disabled, live, onSave, onCancel }) {
  const field = (bound, label, value) => (
    <TextField
      size="small"
      value={value}
      error={Boolean(error)}
      disabled={disabled}
      onChange={(e) => onChange(bound, e.target.value)}
      onBlur={(e) => onChange(bound, regroup(e.target.value))}
      slotProps={{ htmlInput: { inputMode: 'numeric', autoComplete: 'off', 'aria-label': label } }}
      sx={{ width: { xs: 'auto', sm: 96 }, flex: { xs: 1, sm: 'none' }, minWidth: 0 }}
    />
  );
  const part = (words, bound, label, value, after) => (
    <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, width: { xs: '100%', sm: 'auto' }, minWidth: 0 }}>
      <Typography variant="body2" component="span" sx={{ whiteSpace: 'nowrap', minWidth: { xs: 84, sm: 0 } }}>{words}</Typography>
      {field(bound, label, value)}
      <Typography variant="body2" component="span">{after}</Typography>
    </Box>
  );
  return (
    <Box sx={{ mt: 0.75 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1, rowGap: 1 }}>
        <Typography variant="body2" component="span">Tell me when a day has</Typography>
        {part('fewer than', 'lower', 'Fewer than, visits', lower, 'visits,')}
        {part('or more than', 'upper', 'More than, visits', upper, 'visits.')}
        {live && (
          <Box sx={{ display: 'flex', gap: 0.5 }}>
            <Button size="small" disabled={disabled} onClick={onSave}>Save</Button>
            <Button size="small" color="inherit" disabled={disabled} onClick={onCancel}>Cancel</Button>
          </Box>
        )}
      </Box>
      {error && (
        <Typography role="alert" variant="body2" sx={{ color: 'error.main', mt: 0.75 }}>
          {error}
        </Typography>
      )}
    </Box>
  );
}

AlertBandEditor.propTypes = {
  disabled: PropTypes.bool,
  error: PropTypes.string,
  live: PropTypes.bool,
  lower: PropTypes.string.isRequired,
  onCancel: PropTypes.func,
  onChange: PropTypes.func.isRequired,
  onSave: PropTypes.func,
  upper: PropTypes.string.isRequired,
};
