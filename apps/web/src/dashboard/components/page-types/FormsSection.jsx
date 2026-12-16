import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Snackbar from '@mui/material/Snackbar';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Skeleton from '@mui/material/Skeleton';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import {
  CHANGE_WORD, COUNTS_AS_INTENT, FORMS_CANT_LOAD, FORMS_CAPTION, FORMS_LABEL, FORMS_LOADING, FORMS_TITLE, NOT_INTENT, NO_FORM_FACTS, NO_RIGHT_TO_SET_FORMS, PURPOSE_NAMES,
  PURPOSE_ORDER, changeFor, fieldsLine, formGroups, formPlace, formSetLine, markFormAs, needsYouQuestion,
} from '../../internals/formPurposeCopy';
import { PUT_BACK, SET_BY_TEAMMATE, SET_BY_YOU, TRY_AGAIN, UNDO_WORD, setByName, setFailure, undoFailure } from '../../internals/pageTypesCopy';
import TypeChip from './TypeChip';

/**
 * FORMS (Page types epic, slice PT25), in the Page types room below the type cards: what each form on
 * the site is for, under the page that holds it — a form many pages share (a footer newsletter) once,
 * under "On N pages". Each form says what it is for (Newsletter, Lead, Contact…), its status in the
 * owner's four words, its fields, the why line (form facts only) and who set it.
 *
 * ONE CLICK CORRECTS IT: Change opens the 8 purposes; a needs-you form offers its readings as buttons
 * first. The write is sent at once (POST /connect/page-types/form-purpose); Undo on the toast puts back
 * what it was. A seat without the Tasks right sees every form and no button.
 *
 * Its own chunk: PageTypesGrid loads it lazily, so the room's entry stays inside its budget.
 */
const UNDO_MS = 8_000;
/** Pixels kept clear above the bottom edge while the toast is up: its height and its margin. */
const TOAST_CLEARANCE = 96;

function setByLine(f) {
  if (f.setBy === 'you') return SET_BY_YOU;
  if (f.setBy === 'teammate') return SET_BY_TEAMMATE;
  if (f.setBy === 'app' && f.setByName) return setByName(f.setByName);
  return null;
}

const ChangeMenu = React.forwardRef(function ChangeMenu({ form, onSet }, ref) {
  const [anchor, setAnchor] = React.useState(null);
  const id = `fp-${React.useId()}`;
  return (
    <>
      <Button
        ref={ref}
        size="small"
        variant="outlined"
        color="inherit"
        endIcon={<ExpandMoreIcon />}
        aria-label={changeFor(form)}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ textTransform: 'none', fontWeight: 600, minHeight: { xs: 44, sm: 30 } }}
      >
        {CHANGE_WORD}
      </Button>
      <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {PURPOSE_ORDER.map((p) => (
          <MenuItem
            key={p}
            selected={p === form.purpose}
            onClick={(e) => { setAnchor(null); if (p !== form.purpose) onSet(form, p, { keyboard: e.detail === 0 }); }}
          >
            {PURPOSE_NAMES[p]}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
});
ChangeMenu.propTypes = { form: PropTypes.object.isRequired, onSet: PropTypes.func.isRequired };

function FormRow({ form, mayAct, onSet }) {
  const needs = form.status === 'needs_you';
  const by = setByLine(form);
  const changeRef = React.useRef(null);
  return (
    <Box
      component="li"
      data-form={form.id}
      sx={{
        listStyle: 'none', py: 1.25, borderTop: '1px solid', borderColor: 'divider',
        display: 'grid', columnGap: 2, rowGap: 0.75, alignItems: 'start',
        gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'minmax(0, 1fr) auto' },
      }}
    >
      <Box sx={{ minWidth: 0 }}>
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5 }}>
          <Typography variant="body2" component="span" sx={{ fontWeight: 700 }}>
            {needs ? needsYouQuestion(form.candidates) : form.purpose ? PURPOSE_NAMES[form.purpose] : '—'}
          </Typography>
          <TypeChip status={form.status} />
          {by && <Typography variant="caption" component="span" sx={{ color: 'text.secondary' }}>{by}</Typography>}
        </Stack>
        <Typography variant="body2" sx={{ mt: 0.25 }}>
          {fieldsLine(form.fields)}
          <Box component="span" sx={{ color: 'text.secondary' }}>{` · ${form.countsAsIntent ? COUNTS_AS_INTENT : NOT_INTENT}`}</Box>
        </Typography>
        {needs && form.whyBy ? (
          // A question of two readings: what each rests on, as the Needs you lane says it ("Log-in: Has a password field").
          (form.candidates ?? []).map((p) => (
            <Typography key={p} variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, mt: 0.25 }}>
              <Box component="span" sx={{ fontWeight: 600 }}>{`${PURPOSE_NAMES[p]}:`}</Box> {form.whyBy[p] || NO_FORM_FACTS}
            </Typography>
          ))
        ) : form.why && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, mt: 0.25 }}>{form.why}</Typography>}
      </Box>
      {mayAct && (
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
          {needs && (form.candidates ?? []).map((p) => (
            <Button
              key={p}
              size="small"
              variant="outlined"
              aria-label={markFormAs(form, p)}
              onClick={(e) => {
                onSet(form, p, { keyboard: e.detail === 0 });
                // The reading buttons leave once it is answered: focus stays on this form, at its Change button.
                changeRef.current?.focus();
              }}
              sx={{ minHeight: { xs: 44, sm: 30 } }}
            >
              {PURPOSE_NAMES[p]}
            </Button>
          ))}
          <ChangeMenu ref={changeRef} form={form} onSet={onSet} />
        </Stack>
      )}
    </Box>
  );
}
FormRow.propTypes = { form: PropTypes.object.isRequired, mayAct: PropTypes.bool, onSet: PropTypes.func.isRequired };

/** The list itself, grouped by page. Pure: the section below feeds it. */
export function FormsList({ forms, mayAct, onSet, rightsKnown = true }) {
  if (!forms?.length) return null;
  const groups = formGroups(forms);
  return (
    <Box component="section" data-section="forms" aria-labelledby="pt-forms-title" sx={{ mt: 4 }}>
      <Typography id="pt-forms-title" component="h3" variant="subtitle1" tabIndex={-1} sx={{ fontWeight: 700 }}>{FORMS_TITLE}</Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: '76ch' }}>
        {FORMS_CAPTION}
        {rightsKnown && !mayAct ? ` ${NO_RIGHT_TO_SET_FORMS}` : ''}
      </Typography>
      <Box component="ul" aria-label={FORMS_LABEL} sx={{ p: 0, m: 0, mt: 1.5 }}>
        {groups.map((g) => (
          <Box component="li" key={g.title} sx={{ listStyle: 'none', mt: 1.5 }}>
            <Typography component="h4" variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere', color: 'text.secondary' }}>{g.title}</Typography>
            <Box component="ul" sx={{ p: 0, m: 0 }}>
              {g.forms.map((f) => <FormRow key={f.id} form={f} mayAct={mayAct} onSet={onSet} />)}
            </Box>
          </Box>
        ))}
      </Box>
    </Box>
  );
}
FormsList.propTypes = {
  forms: PropTypes.array,
  mayAct: PropTypes.bool,
  onSet: PropTypes.func.isRequired,
  rightsKnown: PropTypes.bool,
};

/** While the forms are read, and when they could not be: the section's heading, then the state. */
export function FormsStatus({ loading = false, failed = false, onRetry }) {
  return (
    <Box component="section" aria-labelledby="pt-forms-title" sx={{ mt: 4 }}>
      <Typography id="pt-forms-title" component="h3" variant="subtitle1" tabIndex={-1} sx={{ fontWeight: 700 }}>{FORMS_TITLE}</Typography>
      {loading && (
        <Box role="status" aria-busy="true" aria-label={FORMS_LOADING} sx={{ mt: 1 }}>
          <Skeleton variant="text" width="60%" />
          <Skeleton variant="rounded" height={56} sx={{ mt: 1 }} />
        </Box>
      )}
      {failed && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', columnGap: 1, flexWrap: 'wrap', mt: 1 }}>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{FORMS_CANT_LOAD}</Typography>
          <Button size="small" variant="outlined" onClick={onRetry} sx={{ minHeight: { xs: 44, sm: 0 } }}>{TRY_AGAIN}</Button>
        </Stack>
      )}
    </Box>
  );
}
FormsStatus.propTypes = { failed: PropTypes.bool, loading: PropTypes.bool, onRetry: PropTypes.func };

export default function FormsSection({ ws, mayAct, rightsKnown = true }) {
  const { data, error, retry } = useLiveJson(ws ? `${CONNECT_BASE}/connect/page-types/forms?ws=${ws}` : null);
  const [held, setHeld] = React.useState(() => new Map()); // id → what it now reads, until the next read has it
  const [toast, setToast] = React.useState(null); // { message, undo?: { id, was }, keyboard, key }
  React.useEffect(() => { setHeld(new Map()); setToast(null); }, [ws]);
  React.useEffect(() => { setHeld(new Map()); }, [data]);

  const forms = (data?.forms ?? []).map((f) => (held.has(f.id) ? { ...f, ...held.get(f.id) } : f));
  const hold = (id, value) => setHeld((m) => { const next = new Map(m); if (value) next.set(id, value); else next.delete(id); return next; });

  const set = async (form, purpose, how = {}) => {
    hold(form.id, { status: 'confirmed', purpose, candidates: null, setBy: 'you', countsAsIntent: ['lead', 'contact', 'signup'].includes(purpose) });
    const res = await connectCall('/connect/page-types/form-purpose', { method: 'POST', body: { ws, id: form.id, purpose } });
    if (res.status !== 200) {
      hold(form.id, null);
      setToast({ message: setFailure(res), key: Date.now() });
      return;
    }
    const changed = res.body?.changed?.length > 0;
    setToast({ message: formSetLine(formPlace(form), purpose), undo: changed ? { id: form.id, purpose } : null, keyboard: Boolean(how.keyboard), key: Date.now() });
    retry();
  };
  const undo = async () => {
    const u = toast?.undo;
    setToast(null);
    if (!u) return;
    // Exactly as it was, who set it included (a teammate's confirmation stays the teammate's).
    const res = await connectCall('/connect/page-types/form-purpose', {
      method: 'POST', body: { ws, id: u.id, undo: true, expect: { status: 'confirmed', purpose: u.purpose } },
    });
    hold(u.id, null);
    setToast({ message: res.status === 200 ? PUT_BACK : undoFailure(res), key: Date.now() });
    retry();
  };

  // While the toast is up, the room keeps room for it below the last form, and the focused control is
  // scrolled clear of it — the toast never covers what has focus (WCAG 2.4.11).
  React.useEffect(() => {
    if (!toast) return;
    const id = requestAnimationFrame(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return;
      const bottom = el.getBoundingClientRect().bottom;
      const clear = window.innerHeight - TOAST_CLEARANCE;
      if (bottom > clear) window.scrollBy({ top: bottom - clear });
    });
    return () => cancelAnimationFrame(id);
  }, [toast]);

  if (!data) return <FormsStatus loading={!error} failed={Boolean(error)} onRetry={retry} />;
  return (
    <>
      <FormsList forms={forms} mayAct={mayAct} rightsKnown={rightsKnown} onSet={set} />
      {toast && <Box data-toast-space aria-hidden="true" sx={{ height: TOAST_CLEARANCE }} />}
      <Snackbar
        key={toast?.key}
        open={Boolean(toast)}
        autoHideDuration={toast?.keyboard ? null : UNDO_MS}
        onClose={(_e, reason) => { if (reason !== 'clickaway') setToast(null); }}
        message={toast?.message}
        action={toast?.undo ? (
          <Button size="small" color="inherit" onClick={undo} sx={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}>{UNDO_WORD}</Button>
        ) : null}
      />
    </>
  );
}

FormsSection.propTypes = {
  mayAct: PropTypes.bool,
  rightsKnown: PropTypes.bool,
  ws: PropTypes.string,
};
