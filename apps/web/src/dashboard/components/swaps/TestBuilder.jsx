import * as React from 'react';
import PropTypes from 'prop-types';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Drawer from '@mui/material/Drawer';
import FormControlLabel from '@mui/material/FormControlLabel';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Select from '@mui/material/Select';
import Slider from '@mui/material/Slider';
import Step from '@mui/material/Step';
import StepLabel from '@mui/material/StepLabel';
import Stepper from '@mui/material/Stepper';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { SEVERITIES } from '../../internals/severity';
import { swapRefusal } from '../../internals/swaps-logic';
import { startPick } from '../../internals/swap-picker';
import {
  MAX_VERSIONS,
  MIN_EFFECTS,
  STEPS,
  evenSplit,
  preflightCopy,
  splitFromControl,
  stepProblem,
  testBody,
  versionName,
} from '../../internals/swap-test-logic';

// G3 (SPEED-SCALE-BUILD): create a test in four steps — choose the original,
// make changes (each starting as a copy of the live words), set the split, then
// [removed when published: a note that named a real site or a private business detail]
// typed: the parts of the page come from reading it (/connect/swaps/test-setup).

const FAULTS = {
  no_site_url: 'Add your site’s address in Settings first, so we know which page to read.',
  site_blocked: 'Your site refused our reader, so we could not list the parts of this page.',
  site_unreachable: 'We could not reach that page. Check the address and try again.',
};

export default function TestBuilder({ ws, onClose, onPreview, onLaunched }) {
  const [step, setStep] = React.useState(0);
  const [draft, setDraft] = React.useState({ path: '/', element: null, versions: [''], goal: '', split: [50, 50], minEffect: 0.1 });
  const [setup, setSetup] = React.useState(null);
  const [preflight, setPreflight] = React.useState(null);
  const [made, setMade] = React.useState(null);
  const [problem, setProblem] = React.useState(null);
  const [busy, setBusy] = React.useState(false);

  const read = React.useCallback(async () => {
    setSetup({ loading: true });
    const r = await connectCall(`/connect/swaps/test-setup?ws=${ws}&path=${encodeURIComponent(draft.path || '/')}`);
    setSetup(r.status === 200 ? r.body : { fault: 'site_unreachable', elements: null, goals: [] });
  }, [ws, draft.path]);

  React.useEffect(() => {
    read();
    // Read once on open; the button reads again after the path changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const arms = draft.versions.length + 1;
  React.useEffect(() => {
    if (!draft.goal) return undefined;
    let live = true;
    const q = `ws=${ws}&path=${encodeURIComponent(draft.path || '/')}&goal=${encodeURIComponent(draft.goal)}&arms=${arms}&lift=${draft.minEffect}`;
    connectCall(`/connect/swaps/test-setup?${q}`).then((r) => live && setPreflight(r.status === 200 ? r.body?.preflight ?? null : null));
    return () => {
      live = false;
    };
  }, [ws, draft.path, draft.goal, arms, draft.minEffect]);

  const set = (patch) => {
    setProblem(null);
    setDraft((d) => ({ ...d, ...patch }));
  };

  const next = async () => {
    const missing = stepProblem(step, draft);
    if (missing) return setProblem(missing);
    if (step === 2 && !made) {
      setBusy(true);
      const r = await connectCall('/connect/swaps', { method: 'POST', body: { ws, ...testBody(draft) } });
      setBusy(false);
      if (r.status !== 200) return setProblem(swapRefusal(r.body));
      setMade({ id: r.body.test_id, arms: r.body.arms });
    }
    setStep((s) => s + 1);
    return undefined;
  };

  const launch = async () => {
    setBusy(true);
    const r = await connectCall('/connect/swaps', { method: 'POST', body: { ws, action: 'test_launch', id: made.id } });
    setBusy(false);
    if (r.status !== 200) return setProblem(swapRefusal(r.body));
    onLaunched(r.body);
    return undefined;
  };

  const copy = preflightCopy(preflight, draft.goal);
  const pageUrl = setup?.page_url ?? null;

  return (
    <Drawer
      anchor="right"
      open
      onClose={onClose}
      slotProps={{ paper: { role: 'dialog', 'aria-modal': true, 'aria-labelledby': 'test-panel-title', sx: { width: { xs: '100%', sm: 600 }, maxWidth: '100%', display: 'flex', flexDirection: 'column' } } }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', pl: { xs: 2, sm: 3 }, pr: 1, py: 1, borderBottom: 1, borderColor: 'divider' }}>
        <Typography id="test-panel-title" component="h2" variant="h6">New test</Typography>
        <IconButton aria-label="Close" onClick={onClose}><CloseRoundedIcon /></IconButton>
      </Box>
      <Box sx={{ flex: '1 1 auto', overflowY: 'auto', px: { xs: 2, sm: 3 }, py: 2 }}>
        <Stepper activeStep={step} alternativeLabel sx={{ mb: 3 }}>
          {STEPS.map((s) => <Step key={s}><StepLabel>{s}</StepLabel></Step>)}
        </Stepper>

        {step === 0 ? (
          <Box>
            <Box sx={{ display: 'flex', gap: 1 }}>
              <TextField size="small" fullWidth label="Page" value={draft.path} disabled={Boolean(made)} onChange={(e) => set({ path: e.target.value, element: null })} />
              <Button variant="outlined" onClick={read} disabled={setup?.loading || Boolean(made)}>Read page</Button>
            </Box>
            {/* G7: or point and click on the page itself. */}
            {setup?.site_url && !made ? (
              <Button
                size="small"
                sx={{ mt: 1 }}
                onClick={() => startPick(setup.site_url, draft.path || '/', (pick) => set({ path: pick.path, element: { selector: pick.selector, kind: 'Picked on your page', text: pick.text }, versions: draft.versions.map(() => pick.text) }))}
              >
                Pick it on my page instead
              </Button>
            ) : null}
            {draft.element?.kind === 'Picked on your page' ? (
              <Typography variant="body2" sx={{ mt: 1 }}>Picked: “{draft.element.text || draft.element.selector}”</Typography>
            ) : null}
            {setup?.loading ? <Typography variant="body2" sx={{ mt: 2 }}>Reading the page…</Typography> : null}
            {setup && !setup.loading && setup.elements === null ? (
              <Typography variant="body2" sx={{ mt: 2 }}>{FAULTS[setup.fault] ?? FAULTS.site_unreachable}</Typography>
            ) : null}
            {setup?.elements?.length === 0 ? (
              <Typography variant="body2" sx={{ mt: 2 }}>We found nothing on this page we can point at on its own yet. Try another page.</Typography>
            ) : null}
            {setup?.elements?.length ? (
              <RadioGroup
                aria-label="The part of the page to test"
                value={draft.element?.selector ?? ''}
                onChange={(e) => {
                  const el = setup.elements.find((x) => x.selector === e.target.value);
                  set({ element: el, versions: draft.versions.map(() => el.text) });
                }}
                sx={{ mt: 2 }}
              >
                {setup.elements.map((el) => (
                  <FormControlLabel
                    key={el.selector}
                    value={el.selector}
                    disabled={Boolean(made)}
                    control={<Radio size="small" />}
                    label={<span><Typography component="span" variant="caption" sx={{ color: 'text.secondary', mr: 1 }}>{el.kind}</Typography>{el.text}</span>}
                  />
                ))}
              </RadioGroup>
            ) : null}
          </Box>
        ) : null}

        {step === 1 ? (
          <Box>
            <Typography variant="body2" sx={{ mb: 2 }}>The original stays as it is: “{draft.element.text}”. Each new version starts as a copy of it.</Typography>
            {draft.versions.map((v, i) => (
              <Box key={i} sx={{ display: 'flex', gap: 1, mb: 1.5 }}>
                <TextField size="small" fullWidth multiline label={versionName(i + 1)} value={v} disabled={Boolean(made)} onChange={(e) => set({ versions: draft.versions.map((x, j) => (j === i ? e.target.value : x)) })} />
                {draft.versions.length > 1 && !made ? (
                  <Button color="error" onClick={() => set({ versions: draft.versions.filter((_, j) => j !== i), split: evenSplit(draft.versions.length) })}>Remove</Button>
                ) : null}
              </Box>
            ))}
            {draft.versions.length < MAX_VERSIONS && !made ? (
              <Button onClick={() => set({ versions: [...draft.versions, draft.element.text], split: evenSplit(draft.versions.length + 2) })}>Add another version</Button>
            ) : null}
          </Box>
        ) : null}

        {step === 2 ? (
          <Box>
            <Typography component="h3" variant="subtitle2" sx={{ mb: 1 }}>What counts as a result</Typography>
            <Select size="small" fullWidth displayEmpty value={draft.goal} disabled={Boolean(made)} onChange={(e) => set({ goal: e.target.value })} SelectDisplayProps={{ 'aria-label': 'What counts as a result' }}>
              <MenuItem value="" disabled>Pick something your site already records</MenuItem>
              {(setup?.goals ?? []).map((g) => <MenuItem key={g.event_key} value={g.event_key}>{`${g.event_key} — ${Number(g.times).toLocaleString('en-GB')} times in the last 28 days`}</MenuItem>)}
            </Select>
            <Typography component="h3" variant="subtitle2" sx={{ mt: 3, mb: 1 }}>The smallest improvement worth acting on</Typography>
            <Select size="small" fullWidth value={draft.minEffect} disabled={Boolean(made)} onChange={(e) => set({ minEffect: Number(e.target.value) })} SelectDisplayProps={{ 'aria-label': 'The smallest improvement worth acting on' }}>
              {MIN_EFFECTS.map((m) => <MenuItem key={m} value={m}>{`${Math.round(m * 100)}% better`}</MenuItem>)}
            </Select>
            <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>A smaller number takes more people to settle. The result only says Ship when a version can beat the original by at least this much.</Typography>
            <Typography component="h3" variant="subtitle2" sx={{ mt: 3, mb: 1 }}>Who sees which version</Typography>
            <Slider
              aria-label="Share of people who see the original"
              value={draft.split[0]}
              min={10}
              max={90}
              disabled={Boolean(made)}
              onChange={(_, value) => set({ split: splitFromControl(value, arms) })}
            />
            <Typography variant="body2">{draft.split.map((p, i) => `${versionName(i)} ${p}%`).join(' · ')}</Typography>
            <Button size="small" onClick={() => set({ split: evenSplit(arms) })} disabled={Boolean(made)} sx={{ mt: 1 }}>Even split</Button>
            {copy ? <Typography variant="body2" sx={{ mt: 3, color: copy.warn ? SEVERITIES.warn.ink : 'text.primary' }}>{copy.text}</Typography> : null}
          </Box>
        ) : null}

        {step === 3 && made ? (
          <Box>
            <Typography variant="body2" sx={{ mb: 2 }}>Saved as a draft. Nobody sees it until you launch. Look at each version on your real site first — only you see it.</Typography>
            {made.arms.slice(1).map((a, i) => (
              <Button key={a.swap_id} variant="outlined" sx={{ mr: 1, mb: 1 }} onClick={() => onPreview({ id: a.swap_id })}>{`See ${versionName(i + 1)}`}</Button>
            ))}
            {pageUrl ? (
              <Typography variant="body2" sx={{ mt: 2 }}>
                After you launch, <Link href={pageUrl} target="_blank" rel="noopener">visit your page as a customer</Link> in a private window to check tracking: your visit counts towards one version, and the test’s card below shows each version’s count as people arrive.
              </Typography>
            ) : null}
          </Box>
        ) : null}
      </Box>
      <Box sx={{ px: { xs: 2, sm: 3 }, py: 1.5, borderTop: 1, borderColor: 'divider' }}>
        {problem ? <Typography role="alert" variant="body2" sx={{ mb: 1, color: SEVERITIES.warn.ink }}>{problem}</Typography> : null}
        <Box sx={{ display: 'flex', gap: 1 }}>
          {step > 0 && step < 3 ? <Button color="inherit" onClick={() => setStep((s) => s - 1)}>Back</Button> : null}
          {step < 3 ? (
            <Button variant="contained" disabled={busy} onClick={next}>{step === 2 ? (busy ? 'Saving…' : 'Save as draft') : 'Next'}</Button>
          ) : (
            <Button variant="contained" disabled={busy} onClick={launch}>{busy ? 'Launching…' : 'Launch test'}</Button>
          )}
          <Button color="inherit" onClick={onClose}>{made ? 'Close, keep the draft' : 'Cancel'}</Button>
        </Box>
      </Box>
    </Drawer>
  );
}

TestBuilder.propTypes = {
  onClose: PropTypes.func.isRequired,
  onLaunched: PropTypes.func.isRequired,
  onPreview: PropTypes.func.isRequired,
  ws: PropTypes.string.isRequired,
};
