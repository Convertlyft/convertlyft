import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import InputAdornment from '@mui/material/InputAdornment';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { EXTRA_VISITS } from '../../../../../../packages/db/src/owner-words';

/**
 * CVL-588 S7 (GLOSSARY D34): the monthly limit the top step on monthly billing needs, pre-filled from the payload
 * (plans-logic limitAsk), with the helper line under it. The press that buys or moves up sends it (limitBody).
 */
export default function MonthlyLimitField({ value, help, onChange, disabled = false }) {
  return (
    <Box sx={{ mt: 1 }}>
      <TextField
        size="small"
        label={EXTRA_VISITS.monthlyLimit}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.replace(/[^0-9.]/g, ''))}
        slotProps={{
          input: { startAdornment: <InputAdornment position="start">$</InputAdornment> },
          htmlInput: { inputMode: 'decimal', maxLength: 8 },
        }}
      />
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>{help}</Typography>
    </Box>
  );
}

MonthlyLimitField.propTypes = {
  disabled: PropTypes.bool,
  help: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  value: PropTypes.string.isRequired,
};
