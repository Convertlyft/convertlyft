import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import { ThemeProvider } from '@mui/material/styles';
import { AdapterDayjs } from '@mui/x-date-pickers/AdapterDayjs';
import { LocalizationProvider } from '@mui/x-date-pickers/LocalizationProvider';
import { DatePicker } from '@mui/x-date-pickers/DatePicker';
import { datePickersCustomizations } from '../theme/customizations/datePickers';

// C5 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.5): THE DATE PICKERS ARE
// THEIR OWN CHUNK. The custom-range popover is the only place the app uses
// them, so they load with it (CustomDatePicker fetches this when the range
// button is pointed at or opened) instead of with every signed-in page. The
// picker theme rides along, layered onto the app theme here.
const withPickerTheme = (outer) => ({ ...outer, components: { ...outer.components, ...datePickersCustomizations } });

export default function CustomRangeFields({ from, to, minDate, maxDate, onFrom, onTo, onCancel, onApply }) {
  return (
    <ThemeProvider theme={withPickerTheme}>
      <LocalizationProvider dateAdapter={AdapterDayjs}>
        <Box sx={{ p: 2 }}>
          <Stack spacing={2}>
            <DatePicker
              label="From"
              value={from}
              minDate={minDate}
              maxDate={maxDate}
              disableFuture
              onChange={(v) => v && onFrom(v)}
              slotProps={{ textField: { size: 'small' } }}
            />
            <DatePicker
              label="To"
              value={to}
              minDate={from}
              maxDate={maxDate}
              disableFuture
              onChange={(v) => v && onTo(v)}
              slotProps={{ textField: { size: 'small' } }}
            />
            <Stack direction="row" spacing={1} sx={{ justifyContent: 'space-between' }}>
              <Button color="inherit" size="small" onClick={onCancel}>
                Cancel
              </Button>
              <Button size="small" variant="contained" onClick={onApply}>
                Apply
              </Button>
            </Stack>
          </Stack>
        </Box>
      </LocalizationProvider>
    </ThemeProvider>
  );
}

CustomRangeFields.propTypes = {
  from: PropTypes.object.isRequired,
  to: PropTypes.object.isRequired,
  minDate: PropTypes.object.isRequired,
  maxDate: PropTypes.object.isRequired,
  onFrom: PropTypes.func.isRequired,
  onTo: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  onApply: PropTypes.func.isRequired,
};
