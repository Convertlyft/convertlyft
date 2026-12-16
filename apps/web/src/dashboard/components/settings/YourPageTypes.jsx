import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { liveQueryClient } from '../../internals/liveCache';
import { customTypesUrl } from '../../internals/pageTypesCustom';
import { TYPE_ORDER } from '../../internals/pageTypesPage';
import {
  ADD, ADD_TYPE, ALREADY_RETIRED, CANCEL, KEEP, NAME_LABEL, NO_RIGHT_TO_EDIT_TYPES, PAGE_TYPE_NAMES, PARENT_HELP, PARENT_LABEL,
  PUT_BACK, RENAME, RETIRE, SAVE, UNDO_WORD, YOUR_TYPES_HELP, YOUR_TYPES_NONE, YOUR_TYPES_TITLE, addedType, customFailure, customMeta,
  nameCount, renamedType, retireAsk, retiredLine, undoFailure,
} from '../../internals/pageTypesCopy';
import { CantLoad, GUTTER, RowSkeleton, SettingsSection } from './SettingsRow';

// SETTINGS → YOUR PAGE TYPES (Page types epic PT24; built like PageTypeRules.jsx). The owner's own
// [removed when published: a note that named a real site or a private business detail]
// pages. Each row says where it sits, how many pages it has and who added it when.
//
// Add takes a name (1–40 characters) and the built-in type it sits under, which never changes after
// (retire and add a new one). Rename changes the name only. Retire asks first, naming what goes back
// ("Its 5 pages go back to being Service pages"), then does it in one change with an Undo. Any member
// reads the list; only a seat with the Tasks right sees Add, Rename and Retire. The name is the
// owner's text, drawn as text (React escapes it) — never as markup.

const MAX_NAME = 40;
/** A field's name above it, as Settings' other fields say theirs (KeptOutSection.jsx). */
const LABEL_SX = { display: 'block', color: 'text.secondary', mb: 0.5 };
/** The buttons line up with the fields, not with their names above. */
const BUTTON_ROW_SX = { gap: 1, mt: { sm: 2.75 } };

/** The list, as drawn: pure, so a static render (and axe) can reach it. */
export function CustomTypesView({
  types, team, mayAct, asking, editing, onAsk, onRetire, onKeep, onRename, onEdit, askRef = undefined, failure = null,
}) {
  const [draft, setDraft] = React.useState('');
  const renameId = React.useId();
  React.useEffect(() => {
    const t = types.find((x) => x.id === editing);
    setDraft(t ? t.name : '');
  }, [editing, types]);
  return (
    <Stack component="ul" sx={{ p: 0, m: 0, listStyle: 'none' }}>
      {types.map((c) => (
        <Stack component="li" key={c.id} spacing={1} data-custom-type={c.id} sx={{ py: 1.25, '& + li': { borderTop: '1px solid', borderColor: 'divider' } }}>
          {editing === c.id ? (
            <Stack
              component="form"
              direction={{ xs: 'column', sm: 'row' }}
              useFlexGap
              sx={{ gap: 1, alignItems: { sm: 'flex-start' } }}
              onSubmit={(e) => { e.preventDefault(); onRename(c, draft); }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography component="label" htmlFor={renameId} variant="caption" sx={LABEL_SX}>{NAME_LABEL}</Typography>
                <TextField
                  id={renameId}
                  size="small"
                  fullWidth
                  value={draft}
                  autoFocus
                  onChange={(e) => setDraft(e.target.value)}
                  error={Boolean(failure)}
                  helperText={failure ?? nameCount(draft.trim().length, MAX_NAME)}
                  slotProps={{ htmlInput: { maxLength: MAX_NAME } }}
                />
              </Box>
              <Stack direction="row" useFlexGap sx={BUTTON_ROW_SX}>
                <Button type="submit" size="small" variant="contained" disabled={draft.trim() === ''} sx={{ minHeight: { xs: 44, sm: 40 } }}>{SAVE}</Button>
                <Button color="inherit" size="small" onClick={() => onEdit(null)} sx={{ minHeight: { xs: 44, sm: 40 } }}>{CANCEL}</Button>
              </Stack>
            </Stack>
          ) : (
            <Box sx={{ minWidth: 0 }}>
              <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{c.name}</Typography>
              <Typography variant="caption" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>{customMeta(c, team)}</Typography>
            </Box>
          )}
          {mayAct && editing !== c.id && (asking === c.id ? (
            <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
              <Typography variant="caption" id={`yct-ask-${c.id}`}>{retireAsk(c)}</Typography>
              <Button
                size="small"
                variant="outlined"
                ref={askRef}
                aria-describedby={`yct-ask-${c.id}`}
                onClick={() => onRetire(c)}
                sx={{ minHeight: { xs: 44, sm: 0 } }}
              >
                {RETIRE}
              </Button>
              <Button color="inherit" size="small" onClick={onKeep} sx={{ minHeight: { xs: 44, sm: 0 } }}>{KEEP}</Button>
            </Stack>
          ) : (
            <Stack direction="row" useFlexGap sx={{ gap: 1 }}>
              <Button size="small" variant="outlined" data-rename={c.id} aria-label={`${RENAME}: ${c.name}`} onClick={() => onEdit(c.id)} sx={{ minHeight: { xs: 44, sm: 0 } }}>
                {RENAME}
              </Button>
              <Button size="small" variant="outlined" data-retire={c.id} aria-label={`${RETIRE}: ${c.name}`} onClick={() => onAsk(c.id)} sx={{ minHeight: { xs: 44, sm: 0 } }}>
                {RETIRE}
              </Button>
            </Stack>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}

CustomTypesView.propTypes = {
  askRef: PropTypes.oneOfType([PropTypes.func, PropTypes.object]),
  asking: PropTypes.string,
  editing: PropTypes.string,
  failure: PropTypes.string,
  mayAct: PropTypes.bool,
  onAsk: PropTypes.func.isRequired,
  onEdit: PropTypes.func.isRequired,
  onKeep: PropTypes.func.isRequired,
  onRename: PropTypes.func.isRequired,
  onRetire: PropTypes.func.isRequired,
  team: PropTypes.object,
  types: PropTypes.array.isRequired,
};

/** Add: a name and the built-in type it sits under. */
export function AddCustomType({ onAdd, failure = null, busy = false }) {
  const [name, setName] = React.useState('');
  const [parent, setParent] = React.useState('service');
  const nameId = React.useId();
  const parentId = React.useId();
  const submit = async (e) => {
    e.preventDefault();
    if (await onAdd(name, parent)) setName('');
  };
  return (
    <Box component="form" onSubmit={submit} aria-label={ADD_TYPE} sx={{ mt: 1.5 }}>
      <Typography variant="subtitle2" component="h4" sx={{ mb: 1 }}>{ADD_TYPE}</Typography>
      <Stack direction={{ xs: 'column', sm: 'row' }} useFlexGap sx={{ gap: 1, alignItems: { sm: 'flex-start' } }}>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="label" htmlFor={nameId} variant="caption" sx={LABEL_SX}>{NAME_LABEL}</Typography>
          <TextField
            id={nameId}
            size="small"
            fullWidth
            value={name}
            onChange={(e) => setName(e.target.value)}
            error={Boolean(failure)}
            helperText={failure ?? nameCount(name.trim().length, MAX_NAME)}
            slotProps={{ htmlInput: { maxLength: MAX_NAME } }}
          />
        </Box>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography component="label" htmlFor={parentId} variant="caption" sx={LABEL_SX}>{PARENT_LABEL}</Typography>
          <TextField
            id={parentId}
            select
            size="small"
            fullWidth
            value={parent}
            onChange={(e) => setParent(e.target.value)}
            helperText={PARENT_HELP}
            slotProps={{ select: { native: true } }}
            // The menu reads in the page's own font, as the type names do everywhere else.
            sx={(t) => ({ '& select, & option': { fontFamily: t.typography.fontFamily } })}
          >
            {TYPE_ORDER.map((t) => <option key={t} value={t}>{PAGE_TYPE_NAMES[t]}</option>)}
          </TextField>
        </Box>
        <Stack direction="row" useFlexGap sx={BUTTON_ROW_SX}>
          <Button type="submit" variant="contained" size="small" disabled={busy || name.trim() === ''} sx={{ minHeight: { xs: 44, sm: 40 } }}>{ADD}</Button>
        </Stack>
      </Stack>
    </Box>
  );
}

AddCustomType.propTypes = { busy: PropTypes.bool, failure: PropTypes.string, onAdd: PropTypes.func.isRequired };

function CustomTypesList({ ws, team, mayAct, reload }) {
  const [version, setVersion] = React.useState(0);
  const { data: fresh, error } = useLiveJson(`${customTypesUrl(ws)}`, { reread: `${reload}-${version}` });
  const last = React.useRef({ ws: null, data: null });
  if (fresh) last.current = { ws, data: fresh };
  const data = fresh ?? (last.current.ws === ws ? last.current.data : null);
  const [asking, setAsking] = React.useState(null);
  const [editing, setEditing] = React.useState(null);
  const [note, setNote] = React.useState(null); // { text, undo?: batchId }
  const [addFailure, setAddFailure] = React.useState(null);
  const [renameFailure, setRenameFailure] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const askRef = React.useRef(null);
  const undoRef = React.useRef(null);
  const types = Array.isArray(data?.custom_types) ? data.custom_types : [];

  // Every screen that lists them (the room's menu, the SEO drawer) reads the unversioned list: refresh it too.
  const changed = () => {
    setVersion((v) => v + 1);
    liveQueryClient.invalidateQueries({ predicate: (q) => String(q.queryKey?.[2] ?? '').includes('/connect/page-types/custom') });
  };
  React.useEffect(() => { if (asking) askRef.current?.focus(); }, [asking]);
  React.useEffect(() => {
    if (!note) return;
    if (note.undo && undoRef.current) { undoRef.current.focus(); return; }
    const heading = document.getElementById('your-page-types-h');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus();
    }
  }, [note]);
  const back = (attr, id) => requestAnimationFrame(() => document.querySelector(`[${attr}="${id}"]`)?.focus());
  const keep = () => {
    const id = asking;
    setAsking(null);
    back('data-retire', id);
  };
  const add = async (name, parent) => {
    setBusy(true);
    setAddFailure(null);
    const res = await connectCall('/connect/page-types/custom', { method: 'POST', body: { ws, name, parent } });
    setBusy(false);
    if (res.status !== 200) { setAddFailure(customFailure(res)); return false; }
    setNote({ text: addedType(res.body?.custom_type?.name ?? name.trim()) });
    changed();
    return true;
  };
  const rename = async (c, name) => {
    setRenameFailure(null);
    const res = await connectCall('/connect/page-types/custom', { method: 'POST', body: { ws, id: c.id, name } });
    if (res.status !== 200) { setRenameFailure(customFailure(res)); return; }
    setEditing(null);
    setNote({ text: renamedType(res.body?.custom_type?.name ?? name.trim()) });
    changed();
  };
  const retire = async (c) => {
    setAsking(null);
    const res = await connectCall(`/connect/page-types/custom?ws=${encodeURIComponent(ws)}&id=${encodeURIComponent(c.id)}`, { method: 'DELETE' });
    if (res.status === 200) setNote({ text: retiredLine(res.body?.name ?? c.name, res.body?.reverted ?? 0, res.body?.parent ?? c.parent), undo: res.body?.batch_id ?? null });
    else setNote({ text: res.status === 404 ? ALREADY_RETIRED : customFailure(res) });
    changed();
  };
  const undo = async () => {
    const batchId = note?.undo;
    if (!batchId) return;
    const res = await connectCall('/connect/page-types/undo', { method: 'POST', body: { ws, batch_id: batchId } });
    // A type of that name was added since: its pages are back, the type is not, and the server says why.
    const said = res.status === 200 && res.body?.type_back === false && typeof res.body?.message === 'string' ? res.body.message : null;
    setNote({ text: said ?? (res.status === 200 ? PUT_BACK : undoFailure(res)) });
    changed();
  };
  const edit = (id) => {
    setRenameFailure(null);
    const was = editing;
    setEditing(id);
    if (!id && was) back('data-rename', was);
  };

  if (error && !data) return <CantLoad />;
  if (!data) return <RowSkeleton lines={2} />;
  return (
    <>
      {types.length === 0
        ? <Typography variant="body2" sx={{ color: 'text.secondary' }}>{YOUR_TYPES_NONE}</Typography>
        : (
          <CustomTypesView
            types={types} team={team} mayAct={mayAct} asking={asking} editing={editing} onAsk={setAsking} onRetire={retire}
            onKeep={keep} onRename={rename} onEdit={edit} askRef={askRef} failure={renameFailure}
          />
        )}
      {mayAct
        ? <AddCustomType onAdd={add} failure={addFailure} busy={busy} />
        : <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>{NO_RIGHT_TO_EDIT_TYPES}</Typography>}
      {note && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, mt: 1 }}>
          <Typography variant="body2" role="status" sx={{ overflowWrap: 'anywhere' }}>{note.text}</Typography>
          {note.undo && <Button size="small" ref={undoRef} onClick={undo} sx={{ minHeight: { xs: 44, sm: 0 } }}>{UNDO_WORD}</Button>}
        </Stack>
      )}
    </>
  );
}
CustomTypesList.propTypes = { mayAct: PropTypes.bool, reload: PropTypes.number, team: PropTypes.object, ws: PropTypes.string.isRequired };

/** `teamState` is the page's /connect/team read: 'loading' | 'ready' | 'down'. */
export default function YourPageTypes({ ws, team, teamState = 'ready', reload = 0 }) {
  const you = team?.you;
  const mayAct = you?.role === 'owner' || (you?.rights ?? []).includes('tasks');
  return (
    <SettingsSection id="your-page-types" title={YOUR_TYPES_TITLE} caption={YOUR_TYPES_HELP}>
      <Box sx={{ px: GUTTER, pb: 2, pt: 1, borderTop: '1px solid', borderColor: 'divider' }}>
        {teamState === 'down' ? <CantLoad /> : teamState === 'loading' ? <RowSkeleton lines={2} /> : (
          <CustomTypesList ws={ws} team={team} mayAct={mayAct} reload={reload} />
        )}
      </Box>
    </SettingsSection>
  );
}

YourPageTypes.propTypes = {
  reload: PropTypes.number,
  team: PropTypes.object,
  teamState: PropTypes.oneOf(['loading', 'ready', 'down']),
  ws: PropTypes.string.isRequired,
};
