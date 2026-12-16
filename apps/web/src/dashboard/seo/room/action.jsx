// CVL-482 1.11 (owner Q8, Q17, 2026-10-24) — THE SEO ROOM'S ONE ACTION STANDARD. Every button the room touches is one
// of four kinds, each with one behaviour (ux-research.md §5; NN/g response times; Polaris toast):
//   instant  the change shows at once (roomEdit): a toast of at most 3 words with Undo for 10 s; a refusal puts it back
//            and the banner below says the real reason and one next step
//   short    under 10 s (Save, Mark published, Copy HTML): pressed on the click, then "Saving…" and locked, then a tick
//   long     over 10 s (Make brief, Check now): pressed and "Starting…", then the screen shows a WaitingCard in place
//   spend    (Make brief) what it uses is on the button before the press; with none left it says when it resets and
//            the press sends nothing — never an error after
// On a phone every button is at least 44 px tall, and a row card's actions sit in one "⋯" menu (RowMenu).
import * as React from 'react';
import { flushSync } from 'react-dom';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import GlobalStyles from '@mui/material/GlobalStyles';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { ThemeProvider } from '@mui/material/styles';
import { fmtDate } from './format';
import { SEO_ACTION as A } from '../../../../../../packages/db/src/owner-words';

/** A phone's tap target (WCAG 2.5.5 / Apple HIG: 44 px); a computer's at least 36 px. */
export const TAP_SX = { minHeight: { xs: 44, sm: 36 } };

/**
 * CVL-482 3.6 (owner Q8): THE ONE TAP RULE. While the SEO room is open, every button in it (and in its drawers,
 * dialogs, menus (their items too) and its toasts' Undo, which open outside the room's box) is at least 36 px tall on a computer and 44 px on a phone,
 * whatever its own size says. A field's own small icons (clear, open the list) are left alone: they sit inside the field.
 * Review 11: only the SEO room's own layers — a dialog, drawer, popover or menu opened from inside it carries
 * data-seo-layer (SeoLayers), a toast it raised data-toast-scope="seo" — so another room's dialog keeps its size.
 * The final walk (10-26) added tabs and the buttons drawn as links ("28 more ideas", "See all searches"): a link-button
 * keeps its place in the line, centred on a box tall enough to hit.
 */
const TAPPABLE = ':is(.MuiButton-root, .MuiIconButton-root, .MuiToggleButton-root, .MuiMenuItem-root, .MuiTab-root, button.MuiLink-root):not(.MuiInputAdornment-root *, .MuiAutocomplete-endAdornment *, .MuiSelect-root *)';
const ROOM = (sel) => `[data-seo-room] ${sel}, :is([data-seo-layer], [data-undo-toast][data-toast-scope="seo"]) ${sel}`;
export function RoomTapRule() {
  return (
    <GlobalStyles styles={(t) => ({
      [ROOM(TAPPABLE)]: {
        minHeight: 36,
        [t.breakpoints.down('sm')]: { minHeight: 44, minWidth: 44 },
      },
      [ROOM('button.MuiLink-root')]: { display: 'inline-flex', alignItems: 'center', verticalAlign: 'middle' },
      // CVL-482 3.5 (12 px or more): a field's label, shrunk onto its border at 0.75, reads 12 px; its notch is cut to match.
      [ROOM('.MuiInputLabel-shrink')]: { fontSize: 16 },
      // The theme's field label (.klabel, 11.5 px) reads 12 px in the room: a dialog's label, a filter's (re-walk 10-26).
      [ROOM('.MuiFormLabel-root:not(.MuiInputLabel-shrink)')]: { fontSize: 12 },
      [ROOM('.MuiOutlinedInput-notchedOutline > legend')]: { fontSize: 12 },
    })} />
  );
}
/** Every Modal (Dialog, Drawer, Popover, Menu) opened inside the SEO room marks its root data-seo-layer. */
const seoLayerTheme = (outer) => ({
  ...outer,
  components: { ...outer.components, MuiModal: { ...outer.components?.MuiModal, defaultProps: { ...outer.components?.MuiModal?.defaultProps, 'data-seo-layer': '' } } },
});
/** The SEO room's layers: wrap the room so its portalled dialogs, drawers and menus say they are its own. */
export function SeoLayers({ children }) {
  return <ThemeProvider theme={seoLayerTheme}>{children}</ThemeProvider>;
}
SeoLayers.propTypes = { children: PropTypes.node };

/** How long a Short button shows its tick. */
export const DONE_MS = 2000;

const fill = (s, vars) => Object.entries(vars).reduce((t, [k, v]) => t.replace(`{${k}}`, String(v)), s);

/** The 1st of next month (UTC): the month's SEO content briefs refill then ("Refills on the 1st", UPGRADE.briefLimit). */
export function refillsOn(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
}

/** What a Spend button uses, from the room's allowances ({ limit, left }), or null when none is on file. */
export function spendOf(allowance, now = new Date()) {
  if (!allowance || !Number.isFinite(allowance.limit)) return null;
  return { limit: allowance.limit, left: Math.max(0, allowance.left ?? 0), resets: refillsOn(now) };
}

/** The Spend button's words: "Make brief · uses 1 of 15", or "0 of 15 left · resets 1 Nov 2026" with none left. */
export function spendLabel(label, spend) {
  if (!spend) return label;
  if (spend.left <= 0) return fill(A.noneLeft, { limit: spend.limit.toLocaleString('en-US'), date: fmtDate(spend.resets) });
  return `${label} · ${fill(A.usesOne, { limit: spend.limit.toLocaleString('en-US') })}`;
}

/**
 * The one button. `run` resolves false when it did not happen (a refusal says why itself, in the banner); anything
 * else is done. `kind` sets what the press looks like; `spend` ({ limit, left, resets }) adds the cost.
 */
export function ActionButton({ kind = 'instant', label, run, busyLabel = null, doneLabel = A.saved, spend = null, disabled = false, variant = 'outlined', size = 'small', sx = null, ...rest }) {
  const [state, setState] = React.useState('idle');
  const live = React.useRef(true);
  React.useEffect(() => () => { live.current = false; }, []);
  const out = spend != null && spend.left <= 0;
  const press = async (e) => {
    e?.stopPropagation?.();
    if (out) return; // none left: nothing is sent
    if (kind === 'instant') { run(); return; }
    // Pressed on the click itself (the same frame), so the press shows inside 100 ms. Committed on its own before
    // run(): a run() that sets its screen's state (the audit's Check again) would otherwise batch this button into
    // that screen's re-render, and a slow machine showed "busy" 127–150 ms after the click (CI, 2026-10-25).
    flushSync(() => setState('busy'));
    let ok = false;
    // The work starts after this click's event is done, so what run() changes on the screen renders after the
    // pressed look is shown, never in the same frame.
    try { await null; ok = (await run()) !== false; } catch { ok = false; }
    if (!live.current) return;
    if (ok && kind === 'short') {
      setState('done');
      setTimeout(() => { if (live.current) setState('idle'); }, DONE_MS);
    } else setState('idle');
  };
  const busyWords = busyLabel ?? (kind === 'long' ? A.starting : A.saving);
  const words = state === 'busy' ? busyWords : state === 'done' ? `✓ ${doneLabel}` : spendLabel(label, spend);
  return (
    <Button size={size} variant={variant} disabled={disabled || out || state === 'busy'} onClick={press}
      data-action-kind={spend ? 'spend' : kind} data-state={state} aria-busy={state === 'busy' || undefined}
      sx={[TAP_SX, { whiteSpace: 'normal', textAlign: 'center', '&:active': { transform: 'scale(0.98)' } }, ...(Array.isArray(sx) ? sx : [sx])]} {...rest}>
      {words}
    </Button>
  );
}
ActionButton.propTypes = {
  kind: PropTypes.oneOf(['instant', 'short', 'long']), label: PropTypes.node.isRequired, run: PropTypes.func.isRequired,
  busyLabel: PropTypes.string, doneLabel: PropTypes.string, spend: PropTypes.object, disabled: PropTypes.bool,
  variant: PropTypes.string, size: PropTypes.string, sx: PropTypes.oneOfType([PropTypes.object, PropTypes.array]),
};

/**
 * A Long action's card, in place: its named steps (done ticked, the current one filled), the site's own usual time
 * (null: none said), that the owner can leave, what is left after a Spend, and the "Change" link.
 * `steps`: [{ key, label, state: 'done' | 'now' | 'todo' }].
 */
export function WaitingCard({ title, steps, usualMinutes = null, left = null, change = null, action = null, leave = true }) {
  return (
    <Card variant="outlined" role="status" data-waiting-card="" sx={{ p: 2, mb: 2, borderLeft: '4px solid', borderLeftColor: 'primary.main', minWidth: 0 }}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ alignItems: { sm: 'flex-start' } }}>
        <Box sx={{ flexGrow: 1, minWidth: 0 }}>
          <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{title}</Typography>
          <Stack component="ol" spacing={0.25} aria-label="Steps" sx={{ m: 0, mt: 1, p: 0, listStyle: 'none' }}>
            {steps.map((s) => (
              <Typography component="li" key={s.key} variant="body2" data-step={s.state} aria-current={s.state === 'now' ? 'step' : undefined}
                sx={{ color: s.state === 'todo' ? 'text.secondary' : 'text.primary', fontWeight: s.state === 'now' ? 600 : 400, overflowWrap: 'anywhere' }}>
                <Box component="span" aria-hidden="true" sx={{ mr: 0.75, color: s.state === 'done' ? 'success.main' : s.state === 'now' ? 'primary.main' : 'text.disabled' }}>
                  {s.state === 'done' ? '✓' : s.state === 'now' ? '●' : '○'}
                </Box>
                {s.label}
              </Typography>
            ))}
          </Stack>
          {usualMinutes ? <Typography variant="body2" data-usual="" sx={{ mt: 1 }}>{fill(A.usually, { n: usualMinutes })}</Typography> : null}
          {leave ? <Typography variant="body2" sx={{ color: 'text.secondary', mt: usualMinutes ? 0 : 1, overflowWrap: 'anywhere' }}>{A.leave}</Typography> : null}
          {left ? <Typography variant="caption" data-left="" sx={{ display: 'block', color: 'text.secondary', mt: 0.5 }}>{fill(A.leftAfter, { left: left.left.toLocaleString('en-US'), limit: left.limit.toLocaleString('en-US') })}</Typography> : null}
          {change ? (
            <Typography variant="caption" component="div" sx={{ color: 'text.secondary', mt: 0.5, overflowWrap: 'anywhere' }}>
              {change.where ? `${fill(A.changeWhere, { where: change.where })} · ` : ''}
              <Link component="button" type="button" onClick={change.onClick} sx={{ fontSize: 'inherit', verticalAlign: 'baseline', minHeight: { xs: 44, sm: 0 } }}>{A.change}</Link>
            </Typography>
          ) : null}
        </Box>
        {action}
      </Stack>
    </Card>
  );
}
WaitingCard.propTypes = {
  title: PropTypes.string.isRequired, steps: PropTypes.arrayOf(PropTypes.object).isRequired, usualMinutes: PropTypes.number,
  left: PropTypes.object, change: PropTypes.object, action: PropTypes.node, leave: PropTypes.bool,
};

/** A row card's actions on a phone, behind one "⋯" (44 px), so none is cut off. `items`: [{ label, onClick, disabled }]. */
export function RowMenu({ items, label }) {
  const [anchor, setAnchor] = React.useState(null);
  const shown = items.filter(Boolean);
  if (!shown.length) return null;
  const stop = (e) => e.stopPropagation();
  return (
    <Box onClick={stop} onKeyDown={stop} sx={{ flex: 'none' }}>
      <IconButton aria-label={`${A.more}: ${label}`} aria-haspopup="menu" onClick={(e) => setAnchor(e.currentTarget)} data-row-menu=""
        sx={{ width: 44, height: 44, fontSize: 20, lineHeight: 1 }}>⋯</IconButton>
      <Menu anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}>
        {shown.map((it) => (
          // '&&': over the theme's own (denser) menu item, so a phone's tap target is 44 px.
          <MenuItem key={it.label} disabled={it.disabled} onClick={() => { setAnchor(null); it.onClick(); }} sx={{ '&&': { minHeight: 44 } }}>{it.label}</MenuItem>
        ))}
      </Menu>
    </Box>
  );
}
RowMenu.propTypes = { items: PropTypes.array.isRequired, label: PropTypes.string.isRequired };

// THE REFUSAL BANNER. One at a time, outside React (as the toasts are), so any press in the room can raise it.
let refusal = null;
const listeners = new Set();
const emit = () => { for (const l of listeners) l(); };

/** The next step for a refusal whose reason cannot name one (no answer, signed out, a seat's right); the server's own
 *  reasons name theirs ("Run a crawl first…", "…resets on the 1st"), so nothing is added to them. */
export function nextStepOf(res) {
  if (typeof res?.body?.next === 'string' && res.body.next.trim()) return res.body.next;
  if (!res || res.status === 0) return A.nextOffline;
  if (res.status === 401) return A.nextSignIn;
  if (res.status === 403) return A.nextRights;
  return null;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function showRefusal({ what = null, reason, next = null }) {
  refusal = { what, reason, next, id: Date.now() };
  emit();
}
export function clearRefusal() { refusal = null; emit(); }
export const getRefusal = () => refusal;

export function RefusalBanner() {
  const r = React.useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, getRefusal, getRefusal);
  React.useEffect(() => () => clearRefusal(), []);
  if (!r) return null;
  return (
    <Card variant="outlined" role="alert" data-refusal-banner=""
      sx={{ position: 'sticky', top: 8, zIndex: (t) => t.zIndex.appBar - 1, p: 1.5, mb: 2, borderLeft: '4px solid', borderLeftColor: 'error.main', display: 'flex', gap: 1, alignItems: 'flex-start' }}>
      <Box sx={{ flexGrow: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
        <Typography variant="body2"><Box component="span" sx={{ fontWeight: 600 }}>{r.what ? `${fill(A.notSaved, { what: r.what })}. ` : ''}</Box>{r.reason}</Typography>
        {r.next ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{r.next}</Typography> : null}
      </Box>
      <IconButton aria-label="Close this message" onClick={clearRefusal} sx={{ width: 44, height: 44, flex: 'none' }}>×</IconButton>
    </Card>
  );
}

/**
 * CVL-482 1.11: a long press (Check now) answered 200 that did not start is a refusal too: its status is not
 * "started". Its reason, else its note, else A.checkNotStarted, so the banner is never silent. A failed
 * answer is returned as it is; a started one is null.
 */
export function startRefusal(r) {
  if (!r.ok) return r;
  const status = r.body?.status;
  if (!status || status === 'started') return null;
  return { ...r, reason: r.body.reason ?? r.body.note ?? A.checkNotStarted };
}
