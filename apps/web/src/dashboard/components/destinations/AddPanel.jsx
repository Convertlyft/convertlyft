import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormLabel from '@mui/material/FormLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { readEmail, readWebhookUrl, thresholdsOf } from '../../internals/destinations-logic';
import { limitLine } from '../../internals/destinations-view';
import KindMark from './KindMark';
import { SlackWhere, TelegramWhere } from './ChatWhere';

const TITLE = {
  email: 'Add an email address',
  slack: 'Connect Slack',
  telegram: 'Connect Telegram',
  webhook: 'Add a web address',
};

/** The name the server would store when none is typed (destination-routes.ts add). */
function namePlaceholder(kind, draft) {
  if (kind === 'email') return draft.address.trim() || 'Same as the address';
  if (kind === 'webhook') {
    const read = readWebhookUrl(draft.url);
    return read.ok ? new URL(read.url).hostname : 'The address’s host name';
  }
  if (kind === 'slack') return draft.channel ? `#${draft.channel.name}` : '#channel';
  return 'Telegram';
}

const Step = ({ title, id, children }) => (
  <Box sx={{ mt: 2 }}>
    <Typography id={id} component="h5" variant="subtitle2" sx={{ mb: 1 }}>
      {title}
    </Typography>
    {children}
  </Box>
);
Step.propTypes = { children: PropTypes.node, id: PropTypes.string, title: PropTypes.string };

/**
 * ONE PANEL, IN PLACE, IN TWO SHORT STEPS (app audit 2026-09-30): where, then what
 * to send — the server's two settings as radio cards, "Only what matters" first,
 * with the daily limit under them. The name is optional and shows the one the
 * server would store. One primary button adds the place AND sends a test, so the
 * owner sees it arrive.
 *
 * THE SETTING IS SENT AS `severity_threshold`, the key the server reads. The old
 * form sent `threshold` and the choice was silently dropped.
 */
export default function AddPanel({ kind, ws, wsName, data, busy, onAdd, onCancel }) {
  const thresholds = thresholdsOf(data?.rules);
  const [draft, setDraft] = React.useState({ address: '', url: '', label: '', channel: null, linked: false });
  const [threshold, setThreshold] = React.useState(thresholds[0]?.key ?? 'high_impact');
  const [fieldError, setFieldError] = React.useState(null);
  const [refusal, setRefusal] = React.useState(null);
  const titleId = `add-${kind}-title`;
  const stepId = `add-${kind}-what`;

  const read = kind === 'email' ? readEmail(draft.address) : kind === 'webhook' ? readWebhookUrl(draft.url) : null;
  const ready =
    (kind === 'email' || kind === 'webhook') ? read.ok : kind === 'slack' ? Boolean(draft.channel) : draft.linked;

  const check = () => {
    const raw = kind === 'email' ? draft.address : draft.url;
    setFieldError(raw.trim() !== '' && read && !read.ok ? read.because : null);
  };

  const submit = async () => {
    setRefusal(null);
    const fields = { label: draft.label.trim(), severity_threshold: threshold };
    if (kind === 'email') fields.address = read.address;
    if (kind === 'webhook') fields.url = read.url;
    if (kind === 'slack') Object.assign(fields, { channel_id: draft.channel.id, channel_name: draft.channel.name });
    const result = await onAdd(kind, fields);
    if (!result.ok) setRefusal(result.reason);
  };

  // A label above the field, the app's own pattern (SetupSite), not the floating one.
  const field = (name, label, { helperText, slotProps, ...extra }) => (
    <FormControl sx={{ width: '100%', maxWidth: 480 }}>
      <FormLabel htmlFor={`add-${kind}-${name}`}>{label}</FormLabel>
      <TextField
        id={`add-${kind}-${name}`}
        autoFocus
        fullWidth
        size="small"
        value={draft[name]}
        disabled={Boolean(busy)}
        error={Boolean(fieldError)}
        onChange={(e) => {
          setDraft({ ...draft, [name]: e.target.value });
          setFieldError(null);
        }}
        onBlur={check}
        helperText={helperText}
        slotProps={{
          ...slotProps,
          htmlInput: { ...slotProps?.htmlInput, 'aria-invalid': fieldError ? 'true' : undefined },
          formHelperText: { role: fieldError ? 'alert' : undefined, sx: { mx: 0, mt: 0.75, color: fieldError ? SEVERITIES.broken.ink : 'text.secondary' } },
        }}
        {...extra}
      />
    </FormControl>
  );

  return (
    <Box
      role="group"
      aria-labelledby={titleId}
      sx={{ mt: 1.5, p: { xs: 1.5, md: 2 }, border: 2, borderColor: 'primary.main', borderRadius: 1 }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <KindMark kind={kind} size={24} />
        <Typography id={titleId} component="h4" variant="subtitle1">
          {TITLE[kind]}
        </Typography>
      </Stack>

      <Step title="Where">
        {kind === 'email' &&
          field('address', 'Email address', {
            placeholder: 'name@example.com',
            helperText: fieldError,
            slotProps: { htmlInput: { inputMode: 'email', autoComplete: 'email', spellCheck: false } },
          })}
        {kind === 'webhook' &&
          field('url', 'Web address', {
            placeholder: 'https://',
            helperText: fieldError ?? 'It has to start with https.',
            slotProps: { htmlInput: { spellCheck: false, inputMode: 'url' } },
          })}
        {kind === 'telegram' && (
          <TelegramWhere ws={ws} capability={data?.capability?.telegram} onLinked={() => setDraft((d) => (d.linked ? d : { ...d, linked: true }))} />
        )}
        {kind === 'slack' && (
          <SlackWhere ws={ws} wsName={wsName} value={draft.channel} onPick={(channel) => setDraft((d) => ({ ...d, channel }))} />
        )}
      </Step>

      <Step title="What to send" id={stepId}>
        <RadioGroup
          aria-labelledby={stepId}
          value={threshold}
          onChange={(e) => setThreshold(e.target.value)}
          sx={{ display: 'grid', gap: 1, gridTemplateColumns: { xs: '1fr', md: '1fr 1fr' }, maxWidth: 760 }}
        >
          {thresholds.map((t) => (
            <FormControlLabel
              key={t.key}
              value={t.key}
              disabled={Boolean(busy)}
              control={<Radio size="small" />}
              sx={{
                m: 0,
                p: 1.25,
                pr: 2,
                alignItems: 'flex-start',
                border: 1,
                borderRadius: 1,
                borderColor: threshold === t.key ? 'primary.main' : 'divider',
              }}
              label={
                <Box sx={{ pt: 0.75 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{t.label}</Typography>
                  <Typography variant="body2" sx={{ color: 'text.secondary' }}>{t.what}</Typography>
                </Box>
              }
            />
          ))}
        </RadioGroup>
        {limitLine(data?.rules) && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1, maxWidth: 760 }}>
            {limitLine(data.rules)}
          </Typography>
        )}
      </Step>

      <FormControl sx={{ mt: 2.5, width: '100%', maxWidth: 480 }}>
        <FormLabel htmlFor={`add-${kind}-name`}>Name (optional)</FormLabel>
        <TextField
          id={`add-${kind}-name`}
          fullWidth
          size="small"
          placeholder={namePlaceholder(kind, draft)}
          value={draft.label}
          disabled={Boolean(busy)}
          onChange={(e) => setDraft({ ...draft, label: e.target.value })}
          helperText="Only so you can tell your places apart."
          slotProps={{ formHelperText: { sx: { mx: 0, mt: 0.75 } } }}
        />
      </FormControl>

      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} sx={{ mt: 2 }}>
        <Button variant="contained" size="small" disabled={!ready || Boolean(busy)} onClick={submit}>
          {busy || 'Add and send a test'}
        </Button>
        <Button color="inherit" size="small" disabled={Boolean(busy)} onClick={onCancel}>
          Cancel
        </Button>
      </Stack>
      {refusal && (
        <Typography role="alert" variant="caption" sx={{ color: SEVERITIES.broken.ink, display: 'block', mt: 1 }}>
          {refusal}
        </Typography>
      )}
    </Box>
  );
}

AddPanel.propTypes = {
  busy: PropTypes.string,
  data: PropTypes.object,
  kind: PropTypes.oneOf(['email', 'slack', 'telegram', 'webhook']).isRequired,
  onAdd: PropTypes.func.isRequired,
  onCancel: PropTypes.func.isRequired,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
