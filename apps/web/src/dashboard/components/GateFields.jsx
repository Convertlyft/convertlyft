import * as React from 'react';
import PropTypes from 'prop-types';
import { styled } from '@mui/material/styles';
import Box from '@mui/material/Box';
import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import IconButton from '@mui/material/IconButton';
import InputAdornment from '@mui/material/InputAdornment';
import Link from '@mui/material/Link';
import OutlinedInput from '@mui/material/OutlinedInput';
import Typography from '@mui/material/Typography';
import LockOutlinedIcon from '@mui/icons-material/LockOutlined';
import VisibilityIcon from '@mui/icons-material/Visibility';
import VisibilityOffIcon from '@mui/icons-material/VisibilityOff';
import WarningAmberRoundedIcon from '@mui/icons-material/WarningAmberRounded';
import { SEVERITIES } from '../internals/severity';
import { PASSWORD_RULE } from '../internals/gate-copy';

// THE GATE'S FIELDS (app audit 2026-09-30, sign-in brief). Labels above the
// fields, never floating. A refused field gets 2px of the amber INK (6.21:1
// light, 10.51:1 dark — the --line tier is 1.51:1, below the 3:1 an outline
// needs), aria-invalid, and its sentence directly under it. Every password
// field carries the same show/hide eye; where a password is being chosen, the
// server's rule stays visible under it instead of a placeholder that vanishes
// on the first keystroke. The id the message carries is fixed: one form per
// screen, one message under a field at a time.

export const FIELD_MSG_ID = 'gate-field-msg';
const HELP_ID = 'pw-help';

const invalidSx = {
  '& .MuiOutlinedInput-root, & .MuiOutlinedInput-root:hover, & .MuiOutlinedInput-root.Mui-focused': {
    border: `2px solid ${SEVERITIES.warn.ink}`,
    padding: '10.5px 12.5px',
  },
};

const ids = (...list) => list.filter(Boolean).join(' ') || undefined;

/**
 * TextField's outlined field without the label, select and helper-text branches the gate never uses:
 * importing TextField put Select, Menu, Popover and Modal in /app's first download (CVL-693,
 * scripts/ci/bundle-budget.mjs). The same elements, classes and attributes TextField draws: its root
 * (a FormControl styled as MuiTextField) round an OutlinedInput, `slotProps.htmlInput` on the <input>.
 */
const GateInputRoot = styled(FormControl, { name: 'MuiTextField', slot: 'Root' })({});

function GateInput({ sx, required = false, error = false, disabled = false, slotProps = {}, ...input }) {
  return (
    <GateInputRoot className="MuiTextField-root" variant="outlined" required={required} error={error} disabled={disabled} fullWidth={input.fullWidth} sx={sx}>
      <OutlinedInput {...input} slotProps={{ input: slotProps.htmlInput }} {...slotProps.input} />
    </GateInputRoot>
  );
}

GateInput.propTypes = {
  disabled: PropTypes.bool,
  error: PropTypes.bool,
  fullWidth: PropTypes.bool,
  required: PropTypes.bool,
  slotProps: PropTypes.shape({ htmlInput: PropTypes.object, input: PropTypes.object }),
  sx: PropTypes.object,
};

/** A refusal about one field, directly under it (amber, never red: a typo is not "broken"). */
export function FieldMessage({ id = FIELD_MSG_ID, children }) {
  return (
    <Typography
      id={id}
      role="alert"
      variant="body2"
      sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.75, mt: 0.75, color: SEVERITIES.warn.ink }}
    >
      <WarningAmberRoundedIcon aria-hidden sx={{ fontSize: 16, mt: '2.5px', flexShrink: 0 }} />
      {children}
    </Typography>
  );
}

FieldMessage.propTypes = { children: PropTypes.node, id: PropTypes.string };

/** Email, typed. `describedBy` points at a message that sits under another field (a 401 marks both). */
export function EmailField({ value, onChange, invalid, message, describedBy, label = 'Email' }) {
  return (
    <FormControl>
      <FormLabel htmlFor="gate-email">{label}</FormLabel>
      <GateInput
        id="gate-email"
        name="email"
        type="email"
        autoComplete="email"
        placeholder="you@company.com"
        required
        fullWidth
        error={Boolean(invalid)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        slotProps={{ htmlInput: { 'aria-describedby': ids(message ? FIELD_MSG_ID : null, describedBy) } }}
        sx={invalid ? invalidSx : undefined}
      />
      {message ? <FieldMessage>{message}</FieldMessage> : null}
    </FormControl>
  );
}

EmailField.propTypes = {
  describedBy: PropTypes.string,
  invalid: PropTypes.bool,
  label: PropTypes.string,
  message: PropTypes.node,
  onChange: PropTypes.func.isRequired,
  value: PropTypes.string.isRequired,
};

/**
 * The invited address: read-only, reachable by Tab with the normal focus ring,
 * and marked with a lock so it never reads as typeable. autocomplete=username
 * keeps password managers saving the password against the right address.
 */
export function LockedEmailField({ value, describedBy }) {
  return (
    <FormControl>
      <FormLabel htmlFor="gate-email">Email</FormLabel>
      <GateInput
        id="gate-email"
        name="username"
        type="email"
        autoComplete="username"
        fullWidth
        value={value}
        slotProps={{
          htmlInput: { readOnly: true, 'aria-describedby': describedBy },
          input: {
            endAdornment: (
              <InputAdornment position="end">
                <LockOutlinedIcon aria-hidden sx={{ fontSize: 20, color: 'text.secondary', mr: '-2px' }} />
              </InputAdornment>
            ),
          },
        }}
        sx={{ '& .MuiOutlinedInput-root': { bgcolor: 'background.inset', color: 'text.secondary' } }}
      />
    </FormControl>
  );
}

LockedEmailField.propTypes = { describedBy: PropTypes.string, value: PropTypes.string.isRequired };

/**
 * A password, with the eye inside its right edge. `choosing` shows the
 * server's rule under it (and the same bounds on the input); `forgot` puts
 * "Forgot password?" at the right end of the label row — after the input in
 * the DOM, so Tab goes Email, then Password.
 */
export function PasswordField({ label, value, onChange, choosing, forgot, invalid, message, describedBy, disabled }) {
  const [shown, setShown] = React.useState(false);
  const autoComplete = choosing ? 'new-password' : 'current-password';
  const row = forgot
    ? {
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) auto',
        alignItems: 'baseline',
        '& > *': { gridColumn: '1 / -1' },
        '& > .gate-label': { gridColumn: '1', gridRow: '1' },
        '& > .gate-forgot': { gridColumn: '2', gridRow: '1', mb: 1 },
      }
    : undefined;
  return (
    <FormControl sx={row}>
      <FormLabel htmlFor="gate-password" className="gate-label">
        {label}
      </FormLabel>
      <GateInput
        id="gate-password"
        name="password"
        type={shown ? 'text' : 'password'}
        autoComplete={autoComplete}
        required
        fullWidth
        disabled={disabled}
        error={Boolean(invalid)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        slotProps={{
          htmlInput: {
            ...(choosing ? { minLength: 10, maxLength: 72 } : {}),
            'aria-describedby': ids(choosing ? HELP_ID : null, message ? FIELD_MSG_ID : null, describedBy),
          },
          input: {
            endAdornment: (
              <InputAdornment position="end">
                <IconButton
                  size="small"
                  aria-label={shown ? 'Hide password' : 'Show password'}
                  onClick={() => setShown((s) => !s)}
                  disabled={disabled}
                  sx={{
                    // 36px button inside a 20px text line: hang it over the padding, never grow the field.
                    my: '-8px',
                    mr: '-9px',
                    borderColor: 'transparent',
                    bgcolor: 'transparent',
                    '&:hover': { borderColor: 'transparent', bgcolor: 'transparent' },
                    '& .MuiSvgIcon-root': { fontSize: 20 },
                  }}
                >
                  {shown ? <VisibilityOffIcon /> : <VisibilityIcon />}
                </IconButton>
              </InputAdornment>
            ),
          },
        }}
        // A spent field (the link died on save) recedes into the inset ground.
        sx={invalid ? invalidSx : { '& .MuiOutlinedInput-root.Mui-disabled': { bgcolor: 'background.inset' } }}
      />
      {message ? <FieldMessage>{message}</FieldMessage> : null}
      {choosing ? (
        <Typography id={HELP_ID} variant="caption" sx={{ display: 'block', mt: 0.75, color: 'text.secondary' }}>
          {PASSWORD_RULE}
        </Typography>
      ) : null}
      {forgot ? (
        <Box className="gate-forgot" sx={{ justifySelf: 'end' }}>
          <Link href={forgot.href} onClick={forgot.onClick} variant="body2">
            Forgot password?
          </Link>
        </Box>
      ) : null}
    </FormControl>
  );
}

PasswordField.propTypes = {
  choosing: PropTypes.bool,
  describedBy: PropTypes.string,
  disabled: PropTypes.bool,
  forgot: PropTypes.shape({ href: PropTypes.string.isRequired, onClick: PropTypes.func }),
  invalid: PropTypes.bool,
  label: PropTypes.string.isRequired,
  message: PropTypes.node,
  onChange: PropTypes.func.isRequired,
  value: PropTypes.string.isRequired,
};
