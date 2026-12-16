import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { checkSiteLogin, checkStagingRules } from '../../../seo-site-access.mjs';
import { seoAction, seoFailure, seoFailureLine } from './seoApi';
import { ActionButton } from './room/action';

/**
 * STAGING OR LOGGED-IN SITE (S28) — how the crawler gets in.
 *
 * A staging copy behind a browser password prompt, or a members' area behind a
 * login page. The crawler logs in at the start of each crawl started from this
 * tab, holds the login for that crawl only, and says so plainly when the login
 * does not work rather than auditing the login page as the site.
 *
 * A SAVED LOGIN IS NEVER SHOWN AGAIN. The server answers what is saved — the
 * kind, the login page, the field names — and never a value; this form starts
 * empty every time, and replacing a login is typing it again.
 *
 * THE FORM CHECKS WITH THE SAME FUNCTIONS THE SERVER DOES (seo-site-access.mjs),
 * which carry the crawler's own limits: a login the crawler would refuse would
 * be a crawl button that stops working.
 */

const EMPTY_LOGIN = { kind: 'form', username: '', password: '', loginUrl: '', userField: 'username', passField: 'password' };

/** The form, in the shape the server and the crawler check. */
export function loginInput(form) {
  if (form.kind === 'basic') return { kind: 'basic', username: form.username, password: form.password };
  return {
    kind: 'form',
    loginUrl: form.loginUrl,
    fields: { [form.userField.trim()]: form.username, [form.passField.trim()]: form.password },
  };
}

/** The login form's verdict. Blank is not wrong; the reason is said once
 *  something is typed, and Save is off for anything the crawler would refuse. */
export function loginVerdict(form, site, busy) {
  const touched = form.username !== '' || form.password !== '' || form.loginUrl !== '';
  if (form.kind === 'form' && form.userField.trim() === form.passField.trim()) {
    return { canSave: false, reason: touched ? 'The two field names must differ.' : null };
  }
  const checked = checkSiteLogin(loginInput(form), site);
  return { canSave: !busy && checked.ok, reason: touched && !checked.ok ? checked.reason : null };
}

/** What the read means. A read that FAILED is not "no login saved": shown as
 *  that, an owner would think the site has none. */
export function accessState(status, body) {
  if (seoFailure(status, body)) return { state: 'failed', access: null };
  if (body?.status === 'not_migrated') return { state: 'not_migrated', access: null };
  if (body?.status !== 'listed') return { state: 'failed', access: null };
  return { state: 'ready', access: body };
}

/** The saved login, said in a line — never a value. */
export function describeLogin(login) {
  if (!login) return 'No login is saved for this site.';
  if (login.kind === 'basic') return 'A login for a browser password prompt is saved.';
  const names = (login.fieldNames ?? []).join(', ');
  return `A login page is saved: ${login.loginUrl}${names ? `, posting the fields ${names}` : ''}.`;
}

export function SiteAccessEditor({ state, access, busy, line, onSaveLogin, onRemoveLogin, onSaveRules }) {
  const [form, setForm] = React.useState(EMPTY_LOGIN);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const site = access?.site ?? null;
  const verdict = loginVerdict(form, site, busy);
  const [rules, setRules] = React.useState(null);
  const shownRules = rules ?? {
    customRobotsTxt: access?.customRobotsTxt ?? '',
    removeParams: (access?.urlRewrite?.removeParams ?? []).join(', '),
    find: access?.urlRewrite?.replace?.[0]?.find ?? '',
    replace: access?.urlRewrite?.replace?.[0]?.replace ?? '',
  };
  const rulesInput = {
    customRobotsTxt: shownRules.customRobotsTxt,
    removeParams: shownRules.removeParams.split(','),
    replace: [{ find: shownRules.find, replace: shownRules.replace }],
  };
  const rulesCheck = checkStagingRules(rulesInput);

  const saveLogin = async () => {
    if (!verdict.canSave) return false;
    const ok = await onSaveLogin(loginInput(form));
    if (ok) setForm(EMPTY_LOGIN);
    return ok;
  };

  return (
    <Card variant="outlined">
      <CardContent>
        {/* Real heading levels under the room's own, so a screen reader's
            outline has no jump: the section is an h2, its part an h3. */}
        <Typography variant="h6" component="h2">Staging or logged-in site</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          For a site behind a password: a staging copy, or pages only signed-in visitors see. Each crawl of the
          site logs in first and keeps the login for that crawl only. If the login does not
          work, the crawl says so and reads nothing, rather than reporting the login page as your site. A
          saved login is never shown again, here or anywhere.
        </Typography>

        {state === 'not_migrated' || state === 'failed' ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1.5 }}>
            {state === 'not_migrated'
              ? 'This needs a database change that has not been applied to this site yet.'
              : 'What is saved could not be read just now. Nothing was changed.'}
          </Typography>
        ) : null}

        {state === 'ready' ? (
          <>
            <Stack direction="row" spacing={1.5} sx={{ mt: 1.5, alignItems: 'center', flexWrap: 'wrap', rowGap: 1 }}>
              <Typography variant="body2" sx={{ flexGrow: 1 }}>{describeLogin(access?.login)}</Typography>
              {access?.login ? (
                <ActionButton kind="short" variant="text" color="error" label="Remove the login" busyLabel="Removing…" doneLabel="Removed" disabled={busy} run={onRemoveLogin} />
              ) : null}
            </Stack>

            <Stack spacing={1.5} sx={{ mt: 2 }}>
              <TextField
                select
                size="small"
                label="How the site asks for a login"
                value={form.kind}
                disabled={busy}
                onChange={(e) => set({ kind: e.target.value })}
                sx={{ maxWidth: 360 }}
              >
                <MenuItem value="form">A login page</MenuItem>
                <MenuItem value="basic">A browser password prompt</MenuItem>
              </TextField>
              {form.kind === 'form' ? (
                <>
                  <TextField
                    size="small"
                    label="Login page address"
                    value={form.loginUrl}
                    disabled={busy}
                    onChange={(e) => set({ loginUrl: e.target.value })}
                    helperText={site ? `A page on ${site}, where the login form sends its answer` : 'Where the login form sends its answer'}
                    fullWidth
                  />
                  <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
                    <TextField size="small" label="Login name field" value={form.userField} disabled={busy}
                      onChange={(e) => set({ userField: e.target.value })} helperText="The name of the form's login name field" />
                    <TextField size="small" label="Password field" value={form.passField} disabled={busy}
                      onChange={(e) => set({ passField: e.target.value })} helperText="The name of the form's password field" />
                  </Stack>
                </>
              ) : null}
              <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
                <TextField size="small" label="Login name" value={form.username} disabled={busy}
                  autoComplete="off" onChange={(e) => set({ username: e.target.value })} />
                <TextField size="small" type="password" label="Password" value={form.password} disabled={busy}
                  autoComplete="new-password" onChange={(e) => set({ password: e.target.value })} />
              </Stack>
              {verdict.reason ? (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>{verdict.reason}</Typography>
              ) : null}
              <Box>
                {/* CVL-482 3.6 (owner Q8): each save is a Short press — Saving…, then a tick; a refusal is the line below. */}
                <ActionButton kind="short" label={access?.login ? 'Replace the login' : 'Save the login'} disabled={!verdict.canSave} run={saveLogin} />
              </Box>
            </Stack>

            <Typography variant="subtitle1" component="h3" sx={{ mt: 3 }}>Robots.txt and address rules</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
              A staging site&apos;s own robots.txt usually turns every crawler away. Give the crawl the file to
              follow instead, and rewrite the addresses its pages link to, such as the live site&apos;s address
              on a staging copy.
            </Typography>
            <Stack spacing={1.5} sx={{ mt: 1.5 }}>
              <TextField
                size="small"
                label="Robots.txt to follow instead of the site's own"
                value={shownRules.customRobotsTxt}
                disabled={busy}
                onChange={(e) => setRules({ ...shownRules, customRobotsTxt: e.target.value })}
                helperText="Leave empty to follow the site's own file"
                multiline
                minRows={3}
                fullWidth
              />
              <TextField
                size="small"
                label="Address parameters to remove"
                value={shownRules.removeParams}
                disabled={busy}
                onChange={(e) => setRules({ ...shownRules, removeParams: e.target.value })}
                helperText="Names separated by commas, such as sessionid, utm_source"
                fullWidth
              />
              <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', rowGap: 1.5 }}>
                <TextField size="small" label="In every address, replace" value={shownRules.find} disabled={busy}
                  onChange={(e) => setRules({ ...shownRules, find: e.target.value })} helperText="Such as the live site's address" />
                <TextField size="small" label="With" value={shownRules.replace} disabled={busy}
                  onChange={(e) => setRules({ ...shownRules, replace: e.target.value })} helperText="Such as the staging address" />
              </Stack>
              {!rulesCheck.ok ? (
                <Typography variant="body2" sx={{ color: 'text.secondary' }}>{rulesCheck.reason}</Typography>
              ) : null}
              <Box>
                <ActionButton kind="short" label="Save the rules" disabled={busy || !rulesCheck.ok} run={() => onSaveRules(rulesInput)} />
              </Box>
            </Stack>
          </>
        ) : null}

        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}
SiteAccessEditor.propTypes = {
  /** loading | ready | not_migrated | failed */
  state: PropTypes.string.isRequired,
  access: PropTypes.object,
  busy: PropTypes.bool,
  line: PropTypes.object,
  /** Resolves true when the login was saved, so the form can clear. */
  onSaveLogin: PropTypes.func.isRequired,
  onRemoveLogin: PropTypes.func.isRequired,
  onSaveRules: PropTypes.func.isRequired,
};

export default function SeoSiteAccess({ ws }) {
  const [state, setState] = React.useState('loading');
  const [access, setAccess] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);

  const load = React.useCallback(async () => {
    const { status, body } = await seoAction('site-access', ws);
    const read = accessState(status, body);
    setAccess(read.access);
    setState(read.state);
  }, [ws]);

  React.useEffect(() => {
    if (ws) load();
  }, [ws, load]);

  /** One write, then a fresh read: the panel shows what is stored. */
  const act = async (action, payload, ok, done) => {
    setBusy(true);
    setLine(null);
    const { status, body } = await seoAction(action, ws, payload);
    setBusy(false);
    const failure = seoFailure(status, body);
    if (failure) {
      setLine({ severity: 'warning', text: seoFailureLine(failure, body) });
      return false;
    }
    if (body?.status !== ok) {
      setLine({ severity: 'warning', text: body?.reason ?? 'That did not complete. Nothing was changed.' });
      return false;
    }
    setLine({ severity: 'success', text: done });
    await load();
    return true;
  };

  return (
    <SiteAccessEditor
      state={state}
      access={access}
      busy={busy}
      line={line}
      onSaveLogin={(login) => act('save-site-login', login, 'saved', 'Saved. Every crawl of the site from now on logs in first.')}
      onRemoveLogin={() => act('remove-site-login', {}, 'removed', 'Removed. The next crawl does not log in.')}
      onSaveRules={(rules) => act('save-staging-rules', rules, 'saved', 'Saved. Every crawl of the site from now on follows them.')}
    />
  );
}

SeoSiteAccess.propTypes = { ws: PropTypes.string.isRequired };
