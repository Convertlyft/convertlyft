import * as React from 'react';
import PropTypes from 'prop-types';
import Autocomplete from '@mui/material/Autocomplete';
import Box from '@mui/material/Box';
import Paper from '@mui/material/Paper';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import { DEVICE, count, optionNote, pickerFoot } from '../../internals/heatmapPage';

/**
 * The page picker and the device toggle (Heatmaps redesign). Every option says
 * what it holds in VISITS beside its name, and whether it has a photo, so a
 * quiet page is told apart before it is chosen. Typing searches every page
 * with visits on the server, not only the 60 listed. The toggle counts visits
 * per device and shows only devices with at least one; a pick keeps the device
 * on screen when the new page has visits on it, else opens the busier one.
 * "Photograph this page" moved to the photo's place, and shows only where
 * there is no working photo.
 */

/** The open list, with its limit said at the foot rather than discovered. */
function PickerPaper({ foot, children, ...rest }) {
  return (
    <Paper {...rest}>
      {children}
      {foot && (
        <Typography
          variant="caption"
          component="p"
          onMouseDown={(e) => e.preventDefault()}
          sx={{ m: 0, px: 1.75, py: 1, borderTop: 1, borderColor: 'divider', color: 'text.secondary' }}
        >
          {foot}
        </Typography>
      )}
    </Paper>
  );
}
PickerPaper.propTypes = { children: PropTypes.node, foot: PropTypes.string };

export default function HeatmapControls({ list, path, device, counts, typed, onType, onChoose, onDevice }) {
  const [open, setOpen] = React.useState(false);
  const options = list?.pages ?? [];
  const value = options.find((o) => o.path === path) ?? { path, visits: null };
  const devices = ['mobile', 'desktop'].filter((k) => Number(counts?.[DEVICE[k].key]) > 0);
  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 2, alignItems: { xs: 'stretch', sm: 'center' }, flexWrap: 'wrap', rowGap: 1 }}>
      <Autocomplete
        size="small"
        disableClearable
        options={options}
        value={value}
        getOptionLabel={(o) => o.path ?? ''}
        isOptionEqualToValue={(o, v) => o.path === v.path}
        filterOptions={(opts, state) => {
          const t = state.inputValue.trim().toLowerCase();
          return t ? opts.filter((o) => o.path.toLowerCase().includes(t)) : opts;
        }}
        open={open}
        onOpen={() => setOpen(true)}
        onClose={() => {
          setOpen(false);
          onType('');
        }}
        inputValue={open ? typed : path}
        onInputChange={(e, text, reason) => {
          if (reason === 'input') onType(text);
        }}
        onChange={(e, o) => {
          onType('');
          if (o?.path && o.path !== path) onChoose({ path: o.path, row: o });
        }}
        noOptionsText="No page with visits in these dates matches. Search looks through every page with visits."
        renderOption={(optionProps, o) => {
          const { key, ...rest } = optionProps;
          return (
            <li key={key} {...rest}>
              <Box sx={{ minWidth: 0 }}>
                <Typography component="span" sx={{ display: 'block', fontFamily: 'monospace', fontSize: 13, overflowWrap: 'anywhere' }}>
                  {o.path}
                </Typography>
                <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                  {optionNote(o)}
                </Typography>
              </Box>
            </li>
          );
        }}
        slots={{ paper: PickerPaper }}
        slotProps={{ paper: { foot: list ? pickerFoot(list) : '' } }}
        renderInput={(inputProps) => <TextField {...inputProps} label="Page" />}
        sx={{ width: { xs: '100%', sm: 420 }, '& input': { fontFamily: 'monospace', fontSize: 13 } }}
      />
      {device ? (
        <Box>
          <ToggleButtonGroup
            size="small"
            exclusive
            value={device}
            onChange={(e, v) => {
              if (v) onDevice(v);
            }}
            aria-label="Device"
            sx={{ display: 'flex', width: { xs: '100%', sm: 'auto' } }}
          >
            {devices.map((k) => {
              const n = counts[DEVICE[k].key];
              return (
                <ToggleButton key={k} value={k} sx={{ flex: { xs: '1 1 0', sm: 'none' }, whiteSpace: 'nowrap', textTransform: 'none' }}>
                  {/* One inline run: a flex item would trim the space before "visits". */}
                  <span>
                    {`${DEVICE[k].name} · ${count(n)}`}
                    <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>{` ${Number(n) === 1 ? 'visit' : 'visits'}`}</Box>
                  </span>
                </ToggleButton>
              );
            })}
          </ToggleButtonGroup>
          <Typography variant="caption" sx={{ display: { xs: 'block', sm: 'none' }, color: 'text.secondary', mt: 0.5 }}>
            visits in these dates
          </Typography>
        </Box>
      ) : (
        <Stack direction="row" spacing={1} aria-hidden="true">
          <Skeleton variant="rounded" width={160} height={40} />
          <Skeleton variant="rounded" width={160} height={40} />
        </Stack>
      )}
    </Stack>
  );
}

HeatmapControls.propTypes = {
  counts: PropTypes.shape({ computer: PropTypes.number, phone: PropTypes.number }),
  device: PropTypes.string,
  list: PropTypes.object,
  onChoose: PropTypes.func.isRequired,
  onDevice: PropTypes.func.isRequired,
  onType: PropTypes.func.isRequired,
  path: PropTypes.string.isRequired,
  typed: PropTypes.string.isRequired,
};
