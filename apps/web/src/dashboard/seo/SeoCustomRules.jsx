import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { CUSTOM_RULE_LIMITS, checkCustomRule } from '../../../seo-custom-rules.mjs';
import { seoAction, seoFailure, seoFailureLine } from './seoApi';
import { KIND_LABEL } from './custom-results';
import { ActionButton } from './room/action';

/**
 * THE OWNER'S CUSTOM RULES (S25) — define them here, they ride the next crawl.
 *
 * Two kinds, the crawler's own: COLLECT a value off every page (a price, a
 * product code, an author), or SEARCH for something and say which pages have
 * it — or, turned round, which pages are missing it. "Crawl the site" sends
 * every saved rule with the crawl; what they found is shown with that crawl.
 *
 * THE FORM CHECKS WITH THE SAME FUNCTION THE SERVER DOES (seo-custom-rules.mjs),
 * which carries the crawler's own limits. The crawler refuses a whole crawl
 * over one rule it does not accept, so a rule this form lets through and the
 * crawler refuses would be a crawl button that stops working.
 */

const EMPTY = { purpose: 'extract', name: '', kind: 'css', expression: '', attribute: '', source: 'raw', negate: false };

const EXAMPLES = {
  css: 'For example .price or meta[name="author"]',
  xpath: 'For example //h1 or //link[@rel="canonical"]',
  regex: 'A regular expression. Start it with (?i) to ignore case; when it has a group in brackets, '
    + 'that group is what is collected.',
};

/** One saved rule, said in a line. */
function describeRule(rule) {
  const what = `${KIND_LABEL[rule.kind] ?? rule.kind}`;
  const take = rule.kind !== 'regex' && rule.attribute ? `, takes ${rule.attribute}` : '';
  const page = rule.source === 'rendered' ? ', reads the page after its scripts run' : '';
  const negate = rule.negate ? ', reports the pages where it is missing' : '';
  return `${what}${take}${page}${negate}`;
}

/**
 * What the list read means. A read that FAILED is not an empty list: shown as
 * "No rules are saved", an owner would add the same rules again on top of the
 * ones that are there.
 */
export function rulesListState(status, body) {
  if (seoFailure(status, body)) return { state: 'failed', rules: [] };
  if (body?.status === 'not_migrated') return { state: 'not_migrated', rules: [] };
  if (body?.status !== 'listed' || !Array.isArray(body?.rules)) return { state: 'failed', rules: [] };
  return { state: 'ready', rules: body.rules };
}

/**
 * The form's verdict, from the same check the server runs. The reason is said
 * only once there is something to judge — a blank form is not wrong — and Save
 * is off for anything the crawler would refuse.
 */
export function formVerdict(form, busy) {
  const checked = checkCustomRule(form);
  const touched = form.name !== '' || form.expression !== '';
  return {
    canSave: !busy && checked.ok,
    reason: touched && !checked.ok ? checked.reason : null,
  };
}

export function CustomRulesEditor({ state, rules, busy, line, onSave, onRemove, initialForm = EMPTY }) {
  const [form, setForm] = React.useState(initialForm);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const verdict = formVerdict(form, busy);

  const save = async () => {
    if (!verdict.canSave) return false;
    const ok = await onSave(form);
    if (ok) setForm({ ...EMPTY, purpose: form.purpose });
    return ok;
  };

  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6">Custom rules</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          Collect a value from every page the crawl reads, such as a price, a product code or an
          author, or find the pages that contain, or are missing, something such as an analytics
          snippet. Saved rules go with every crawl of the site after this, Run crawl now and the schedule alike.
          {` Up to ${CUSTOM_RULE_LIMITS.maxRules} of each kind.`}
        </Typography>

        {state === 'not_migrated' || state === 'failed' ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1.5 }}>
            {state === 'not_migrated'
              ? 'Custom rules need a database change that has not been applied to this site yet.'
              : 'The saved rules could not be read just now, so none are listed. Nothing was changed.'}
          </Typography>
        ) : null}

        {state === 'ready' ? (
          <>
            {rules.length === 0 ? (
              <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1.5 }}>
                No rules are saved for this site yet.
              </Typography>
            ) : (
              <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0, m: 0, mt: 1.5 }}>
                {rules.map((rule) => (
                  <Stack
                    component="li"
                    key={rule.id}
                    direction="row"
                    spacing={1.5}
                    sx={{ alignItems: 'flex-start', flexWrap: 'wrap', rowGap: 0.5 }}
                  >
                    <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                      <Typography variant="body2" sx={{ fontWeight: 600 }}>
                        {`${rule.name} · ${rule.purpose === 'extract' ? 'collects a value' : 'searches'}`}
                      </Typography>
                      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
                        {describeRule(rule)}
                      </Typography>
                      <Box component="code" sx={{ fontSize: '0.8rem', wordBreak: 'break-all' }}>{rule.expression}</Box>
                    </Box>
                    <ActionButton kind="short" variant="text" color="error" label="Remove" busyLabel="Removing…" doneLabel="Removed" disabled={busy}
                      run={() => onRemove(rule)} aria-label={`Remove the rule ${rule.name}`} />
                  </Stack>
                ))}
              </Stack>
            )}

            <Stack spacing={1.5} sx={{ mt: 2 }}>
              <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
                <TextField
                  select
                  size="small"
                  label="What the rule does"
                  value={form.purpose}
                  disabled={busy}
                  onChange={(e) => set({ purpose: e.target.value })}
                  sx={{ minWidth: 240 }}
                >
                  <MenuItem value="extract">Collect a value from each page</MenuItem>
                  <MenuItem value="search">Find the pages that contain it</MenuItem>
                </TextField>
                <TextField
                  size="small"
                  label="Name"
                  value={form.name}
                  disabled={busy}
                  onChange={(e) => set({ name: e.target.value })}
                  helperText="The column heading in the results"
                  sx={{ minWidth: 200 }}
                />
                <TextField
                  select
                  size="small"
                  label="Written as"
                  value={form.kind}
                  disabled={busy}
                  onChange={(e) => set({ kind: e.target.value })}
                  sx={{ minWidth: 180 }}
                >
                  <MenuItem value="css">CSS selector</MenuItem>
                  <MenuItem value="xpath">XPath</MenuItem>
                  <MenuItem value="regex">Pattern</MenuItem>
                </TextField>
              </Stack>
              <TextField
                size="small"
                label="What to look for"
                value={form.expression}
                disabled={busy}
                onChange={(e) => set({ expression: e.target.value })}
                helperText={EXAMPLES[form.kind] ?? ''}
                fullWidth
              />
              <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
                {form.kind !== 'regex' ? (
                  <TextField
                    size="small"
                    label="What to take from each match"
                    value={form.attribute}
                    disabled={busy}
                    onChange={(e) => set({ attribute: e.target.value })}
                    helperText="Leave empty for its text, or write html, outerHtml, or an attribute such as href"
                    sx={{ minWidth: 280, flexGrow: 1 }}
                  />
                ) : null}
                <TextField
                  select
                  size="small"
                  label="Which version of the page"
                  value={form.source}
                  disabled={busy}
                  onChange={(e) => set({ source: e.target.value })}
                  helperText="The two differ only on a crawl that runs each page's scripts"
                  sx={{ minWidth: 280, flexGrow: 1 }}
                >
                  <MenuItem value="raw">The page as served</MenuItem>
                  <MenuItem value="rendered">The page after its scripts run</MenuItem>
                </TextField>
              </Stack>
              {form.purpose === 'search' ? (
                <FormControlLabel
                  control={(
                    <Checkbox
                      size="small"
                      checked={form.negate}
                      disabled={busy}
                      onChange={(e) => set({ negate: e.target.checked })}
                    />
                  )}
                  label="Report the pages where it is missing instead"
                />
              ) : null}
              {verdict.reason ? (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>{verdict.reason}</Typography>
              ) : null}
              <Box>
                {/* CVL-482 3.6 (owner Q8): a Short press — Saving…, then a tick; a refusal is the line below, with its reason. */}
                <ActionButton kind="short" label="Save rule" disabled={!verdict.canSave} run={save} />
              </Box>
            </Stack>
          </>
        ) : null}

        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}
CustomRulesEditor.propTypes = {
  /** loading | ready | not_migrated | failed */
  state: PropTypes.string.isRequired,
  rules: PropTypes.array.isRequired,
  busy: PropTypes.bool,
  line: PropTypes.object,
  /** Resolves true when the rule was saved, so the form can clear. */
  onSave: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  /** What the form opens with; empty unless a caller has a rule in hand. */
  initialForm: PropTypes.object,
};

export default function SeoCustomRules({ ws }) {
  const [state, setState] = React.useState('loading');
  const [rules, setRules] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);

  const load = React.useCallback(async () => {
    const { status, body } = await seoAction('custom-rules', ws);
    const read = rulesListState(status, body);
    setRules(read.rules);
    setState(read.state);
  }, [ws]);

  React.useEffect(() => {
    if (ws) load();
  }, [ws, load]);

  /** One write, then a fresh read: the list shows what is stored, not what
   *  was asked for. */
  const act = async (action, payload, done) => {
    setBusy(true);
    setLine(null);
    const { status, body } = await seoAction(action, ws, payload);
    setBusy(false);
    const failure = seoFailure(status, body);
    if (failure) {
      setLine({ severity: 'warning', text: seoFailureLine(failure, body) });
      return false;
    }
    if (body?.status !== 'saved' && body?.status !== 'removed') {
      setLine({ severity: 'warning', text: body?.reason ?? 'That did not complete. Nothing was changed.' });
      return false;
    }
    setLine({ severity: 'success', text: done });
    await load();
    return true;
  };

  return (
    <CustomRulesEditor
      state={state}
      rules={rules}
      busy={busy}
      line={line}
      onSave={(form) => act('save-custom-rule', form, 'Saved. Every crawl of the site from now on uses it.')}
      onRemove={(rule) => act('remove-custom-rule', { id: rule.id }, 'Removed. Crawls that already ran keep what it found.')}
    />
  );
}

SeoCustomRules.propTypes = { ws: PropTypes.string.isRequired };
