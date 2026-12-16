import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableCell from '@mui/material/TableCell';
import TableContainer from '@mui/material/TableContainer';
import TableHead from '@mui/material/TableHead';
import TableRow from '@mui/material/TableRow';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { DOMAIN_STATE_LINES, PROOF_NOT_FOUND, readWhiteLabel, shareFailureLine, whiteLabelAction } from './share-links';
import { ActionButton, showRefusal } from './room/action';
import { SEO_SETUP as T } from '../../../../../packages/db/src/owner-words';

/**
 * WHITE-LABEL (SEO-1 story 31) — the agency's name, logo and colours on every
 * report it shares, and the agency's own domain the links open on. The owner's
 * card, under "Share this report"; the service is apps/web/seo-white-label.mjs.
 *
 * THE FORM CHECKS WHAT THE SERVICE CHECKS, and the service has the last word:
 * a logo over LOGO_MAX_BYTES is caught here before it is sent, and anything
 * the service refuses comes back as its own sentence.
 *
 * THE DOMAIN, IN TWO STEPS. First a TXT record that proves the agency holds
 * the domain's DNS (the service's own check: seo-white-label.mjs says why
 * Vercel's cannot tell agencies apart), then the record that routes it here.
 * From then on its status is Vercel's, read when the card is on screen or
 * "Check again" is pressed, never remembered here; every record is shown
 * exactly as the service sent it.
 */

/** The service's own cap (seo-white-label.mjs LOGO_MAX_BYTES). */
export const LOGO_MAX_BYTES = 64 * 1024;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const LOGO_TYPES = 'image/png,image/jpeg,image/webp';

/** The form's fields from the service's brand. */
export function brandForm(brand) {
  return {
    name: brand?.name ?? '',
    logo: brand?.logo ?? null,
    primaryColor: brand?.primaryColor ?? '',
    accentColor: brand?.accentColor ?? '',
  };
}

/** A colour field's complaint, or null. Blank is no colour, not a wrong one. */
export function colorProblem(value) {
  return value === '' || COLOR_RE.test(value) ? null : 'A hex colour, written #rrggbb.';
}

/** One colour: its hex, and a swatch of it. */
function ColorField({ label, value, onChange, disabled }) {
  const problem = colorProblem(value);
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
      <TextField
        size="small"
        label={label}
        placeholder="#rrggbb"
        value={value}
        disabled={disabled}
        error={problem !== null}
        helperText={problem ?? ' '}
        onChange={(event) => onChange(event.target.value.trim())}
        sx={{ width: 170 }}
      />
      <Box
        aria-hidden="true"
        sx={{
          width: 40, height: 40, borderRadius: 1, border: 1, borderColor: 'divider', flexShrink: 0,
          bgcolor: problem === null && value !== '' ? value : 'transparent',
        }}
      />
    </Stack>
  );
}

ColorField.propTypes = {
  label: PropTypes.string.isRequired,
  value: PropTypes.string.isRequired,
  onChange: PropTypes.func.isRequired,
  disabled: PropTypes.bool,
};

/** The DNS records Vercel asked for, as the agency types them in. */
export function DomainRecords({ records }) {
  if (!records?.length) return null;
  return (
    <TableContainer sx={{ mt: 1.5, overflowX: 'auto' }}>
      <Table size="small" aria-label="DNS records to add">
        <TableHead>
          <TableRow>
            <TableCell>Type</TableCell>
            <TableCell>Name</TableCell>
            <TableCell>Value</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {records.map((record) => (
            <TableRow key={`${record.type} ${record.name} ${record.value}`}>
              <TableCell>{record.type}</TableCell>
              <TableCell sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{record.name}</TableCell>
              <TableCell sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{record.value}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

DomainRecords.propTypes = { records: PropTypes.array };

/** The card for one state of the service's answers. Every handler is the caller's. */
export function WhiteLabelView({
  settings, form, onForm, host, onHost, busy = false, line = null, onSave, onLogo, onAddDomain, onCheckDomain, onRemoveDomain, brandOnly = false,
}) {
  const domain = settings?.domain ?? null;
  const fileInput = React.useRef(null);
  const formOk = colorProblem(form.primaryColor) === null && colorProblem(form.accentColor) === null && form.name.length <= 80;
  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="subtitle1">White-label</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
          {/* CVL-482 3.6: in the SEO room share links are off (CVL-388 S28), so the card is the brand on the PDF only. */}
          {brandOnly ? T.whiteLabelLine : 'Your agency’s name, logo and colours on every report you share and on its PDF, and none of ours.'}
        </Typography>

        <Stack spacing={1.5} sx={{ mt: 2 }}>
          <TextField
            size="small"
            label="Agency name"
            value={form.name}
            disabled={busy}
            onChange={(event) => onForm({ ...form, name: event.target.value })}
            slotProps={{ htmlInput: { maxLength: 80 } }}
          />
          <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
            {form.logo ? (
              <Box component="img" src={form.logo} alt="Your logo, as it will show" sx={{ maxHeight: 40, maxWidth: 160, objectFit: 'contain' }} />
            ) : null}
            {/* A plain button that opens the (hidden) file chooser: a <label>
                given the button role is not an allowed role (axe). */}
            <Button size="small" variant="outlined" disabled={busy} onClick={() => fileInput.current?.click()}>
              {form.logo ? 'Replace the logo' : 'Choose a logo'}
            </Button>
            <input
              ref={fileInput}
              hidden
              aria-label="Logo file"
              type="file"
              accept={LOGO_TYPES}
              onChange={(event) => {
                onLogo(event.target.files?.[0] ?? null);
                // Cleared, so choosing the same file again (after Remove, or a refusal) is a change.
                event.target.value = '';
              }}
            />
            {form.logo ? (
              <Button size="small" color="error" disabled={busy} onClick={() => onForm({ ...form, logo: null })}>Remove the logo</Button>
            ) : null}
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>PNG, JPEG or WebP, 64 KB or smaller.</Typography>
          </Stack>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <ColorField label="Main colour" value={form.primaryColor} disabled={busy}
              onChange={(primaryColor) => onForm({ ...form, primaryColor })} />
            <ColorField label="Accent colour" value={form.accentColor} disabled={busy}
              onChange={(accentColor) => onForm({ ...form, accentColor })} />
          </Stack>
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            The main colour is the report’s header, the accent its button. Text on each is black or white, whichever
            reads better.
          </Typography>
          <Box>
            {/* CVL-482 3.6 (owner Q8): Short — Saving…, then a tick; a refusal is the room's banner. */}
            <ActionButton kind="short" variant="contained" size="medium" label="Save" disabled={busy || !formOk} run={() => onSave?.()} />
          </Box>
        </Stack>
        {brandOnly ? (line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null) : <>

        <Typography variant="subtitle2" sx={{ mt: 3 }}>Your own domain</Typography>
        {settings?.domainsAvailable !== true && !domain ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
            Custom domains are not switched on for this deployment yet. Share links open on this site’s address until
            they are.
          </Typography>
        ) : domain ? (
          <Box sx={{ mt: 0.5 }}>
            <Typography variant="body2" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{domain.host}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
              {DOMAIN_STATE_LINES[domain.state] ?? DOMAIN_STATE_LINES.unknown}
            </Typography>
            <DomainRecords records={domain.records} />
            <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
              <Button size="small" variant="outlined" disabled={busy} onClick={onCheckDomain}>Check again</Button>
              <Button size="small" color={domain.state === 'proof' ? 'primary' : 'error'} disabled={busy} onClick={onRemoveDomain}>
                {domain.state === 'proof' ? 'Use another domain' : 'Remove the domain'}
              </Button>
            </Stack>
          </Box>
        ) : (
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mt: 1, alignItems: { sm: 'flex-start' } }}>
            <TextField
              size="small"
              label="Domain"
              placeholder="reports.youragency.com"
              value={host}
              disabled={busy}
              onChange={(event) => onHost(event.target.value)}
              helperText="A subdomain your agency owns. You will be shown the DNS records to add."
              sx={{ flexGrow: 1 }}
            />
            <Box>
              <Button variant="outlined" disabled={busy || host.trim() === ''} onClick={onAddDomain}>Add the domain</Button>
            </Box>
          </Stack>
        )}
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
        </>}
      </CardContent>
    </Card>
  );
}

WhiteLabelView.propTypes = {
  /** The service's answer: { brand, domain, domainsAvailable }. */
  settings: PropTypes.object,
  form: PropTypes.object.isRequired,
  onForm: PropTypes.func.isRequired,
  host: PropTypes.string.isRequired,
  onHost: PropTypes.func.isRequired,
  busy: PropTypes.bool,
  line: PropTypes.object,
  onSave: PropTypes.func,
  onLogo: PropTypes.func,
  onAddDomain: PropTypes.func,
  onCheckDomain: PropTypes.func,
  onRemoveDomain: PropTypes.func,
  brandOnly: PropTypes.bool,
};

/** A chosen file as a data URL, or the sentence that says why not. */
export function readLogo(file) {
  return new Promise((resolve) => {
    if (!file) return resolve({ logo: null });
    if (!LOGO_TYPES.split(',').includes(file.type)) return resolve({ reason: 'The logo needs to be a PNG, JPEG or WebP image.' });
    if (file.size > LOGO_MAX_BYTES) return resolve({ reason: 'The logo needs to be 64 KB or smaller. Save a smaller copy and try again.' });
    const reader = new FileReader();
    reader.onload = () => resolve({ logo: String(reader.result) });
    reader.onerror = () => resolve({ reason: 'That file could not be read.' });
    reader.readAsDataURL(file);
    return undefined;
  });
}

/** The card's state. `onChange` hands the service's latest answer up, so the
 *  share card shows its links on the domain once it is live. */
export default function SeoWhiteLabel({ ws, settings, onChange, brandOnly = false }) {
  const [form, setForm] = React.useState(() => brandForm(settings?.brand));
  const [host, setHost] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);

  // VERCEL'S STATUS, ONCE THE CARD IS ON SCREEN: the share card's first read
  // asked for none (seo-white-label.mjs says why), so a connected domain's
  // status is read here, and handed up so the links move to it once it is live.
  const connected = settings?.domain && settings.domain.state === 'unchecked' ? settings.domain.host : null;
  const handUp = React.useRef(onChange);
  handUp.current = onChange;
  React.useEffect(() => {
    if (!connected) return undefined;
    let cancelled = false;
    readWhiteLabel(ws, fetch, { status: true }).then((next) => {
      if (!cancelled && next.state === 'owner' && next.settings) handUp.current(next.settings);
    });
    return () => {
      cancelled = true;
    };
  }, [ws, connected]);

  const act = async (body, done) => {
    setBusy(true);
    setLine(null);
    const { status, body: answer } = await whiteLabelAction(ws, body);
    setBusy(false);
    if (status < 200 || status >= 300 || !answer) {
      // In the SEO room a refusal is its banner (owner Q8); elsewhere the card's own line, as before.
      if (brandOnly) showRefusal({ what: 'the white-label brand', reason: shareFailureLine(status, answer) });
      else setLine({ severity: 'warning', text: shareFailureLine(status, answer) });
      return false;
    }
    onChange(answer);
    setLine(answer.proofFound === false ? { severity: 'info', text: PROOF_NOT_FOUND } : { severity: 'success', text: done });
    return true;
  };
  const chooseLogo = async (file) => {
    const read = await readLogo(file);
    if (read.reason) setLine({ severity: 'warning', text: read.reason });
    else setForm((current) => ({ ...current, logo: read.logo }));
  };

  return (
    <WhiteLabelView
      settings={settings}
      form={form}
      onForm={setForm}
      host={host}
      onHost={setHost}
      busy={busy}
      line={line}
      onLogo={chooseLogo}
      brandOnly={brandOnly}
      onSave={() => act({ action: 'save-brand', ...form }, brandOnly ? T.whiteLabelSaved : 'Saved. Every report you share carries it now.')}
      onAddDomain={() => act({ action: 'add-domain', host }, 'Now add the TXT record below where your domain’s DNS is managed.')}
      onCheckDomain={() => act({ action: 'check-domain' }, 'Checked.')}
      onRemoveDomain={() => act({ action: 'remove-domain' }, 'Removed. Share links open on this site’s address.')}
    />
  );
}

SeoWhiteLabel.propTypes = {
  ws: PropTypes.string.isRequired,
  settings: PropTypes.object,
  onChange: PropTypes.func.isRequired,
  brandOnly: PropTypes.bool,
};
