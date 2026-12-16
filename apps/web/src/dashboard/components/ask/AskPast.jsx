import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import ButtonBase from '@mui/material/ButtonBase';
import Typography from '@mui/material/Typography';
import { visuallyHidden } from '@mui/utils';
import { ASK_PANE } from '../../../../../../packages/db/src/owner-words';
import { LOOK_C } from '../../../shared-theme/lookC';
import { askedOnLine, deleteConversation, listConversations, renameConversation } from '../../internals/askConversations';

// CVL-667 Ask S14 (epic CVL-636): Past conversations inside the pane (G18, G19). The owner's own conversations, most
// recently active first, with search, rename and delete; pressing one reopens it (AskPane), its answers as written and
// dated, ready to carry on. Delete asks once, then the conversation leaves the list (its answers stay on record, G7).
// Every press is acknowledged at once and a repeat press does nothing (R2-2); taps are 44 px (S12).

const SEARCH_PAUSE_MS = 250;
const tapSx = { minHeight: LOOK_C.tap, fontSize: LOOK_C.type.small };
const inputSx = {
  width: '100%', minHeight: LOOK_C.tap, px: 1.25, border: `${LOOK_C.line} solid`, borderColor: 'divider', borderRadius: LOOK_C.radius.control,
  bgcolor: 'transparent', color: 'text.primary', font: 'inherit', fontSize: LOOK_C.type.body,
  '&:focus-visible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main', outlineOffset: '2px' },
};

export default function AskPast({ ws, call, currentId = null, onOpen, onDeleted }) {
  const [search, setSearch] = React.useState('');
  const [items, setItems] = React.useState(/** @type {Array<any> | null} */ (null));
  const [failed, setFailed] = React.useState(false);
  const [editing, setEditing] = React.useState(/** @type {{ id: string, draft: string } | null} */ (null));
  const [confirming, setConfirming] = React.useState(/** @type {string | null} */ (null));
  const [said, setSaid] = React.useState('');
  const busy = React.useRef(false);
  const asked = React.useRef(0);

  const load = React.useCallback(async (term) => {
    const mine = ++asked.current; // only the newest search's answer is shown
    const list = await listConversations(call, ws, term);
    if (mine !== asked.current) return;
    setFailed(list === null);
    if (list !== null) setItems(list);
  }, [call, ws]);
  React.useEffect(() => {
    const t = setTimeout(() => { void load(search); }, search ? SEARCH_PAUSE_MS : 0);
    return () => clearTimeout(t);
  }, [search, load]);

  const once = async (fn) => {
    if (busy.current) return;
    busy.current = true;
    try { await fn(); } finally { busy.current = false; }
  };
  const save = () => once(async () => {
    const draft = editing?.draft.trim() ?? '';
    if (!editing || !draft) return;
    const title = await renameConversation(call, ws, editing.id, draft);
    if (title !== null) setItems((xs) => (xs ?? []).map((c) => (c.id === editing.id ? { ...c, title } : c)));
    setEditing(null);
  });
  const remove = (id) => once(async () => {
    if (await deleteConversation(call, ws, id)) {
      setItems((xs) => (xs ?? []).filter((c) => c.id !== id));
      setSaid(ASK_PANE.removed);
      onDeleted?.(id);
    }
    setConfirming(null);
  });

  const empty = items !== null && items.length === 0;
  return (
    <Box data-ask-past="" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box component="label" htmlFor="ask-past-search" sx={visuallyHidden}>{ASK_PANE.search}</Box>
      <Box component="input" id="ask-past-search" type="search" value={search} placeholder={ASK_PANE.search} onChange={(e) => setSearch(e.target.value)} sx={inputSx} />
      {failed && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <Typography sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{ASK_PANE.pastFailed}</Typography>
          <Button size="small" onClick={() => { void load(search); }} sx={tapSx}>{ASK_PANE.tryAgain}</Button>
        </Box>
      )}
      {empty && <Typography sx={{ fontSize: LOOK_C.type.body, color: 'text.secondary' }}>{search.trim() ? ASK_PANE.noMatch : ASK_PANE.pastEmpty}</Typography>}
      {items !== null && items.length > 0 && (
        <Box component="ul" aria-label={ASK_PANE.pastConversations} sx={{ m: 0, p: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5 }}>
          {items.map((c) => (
            <Box component="li" key={c.id} data-ask-past-item="" sx={{ borderBottom: `${LOOK_C.line} solid`, borderColor: 'divider', pb: 0.5 }}>
              {editing?.id === c.id ? (
                <Box component="form" onSubmit={(e) => { e.preventDefault(); void save(); }} sx={{ display: 'flex', flexDirection: 'column', gap: 0.5 }}>
                  <Box component="label" htmlFor={`ask-rename-${c.id}`} sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{ASK_PANE.renameLabel}</Box>
                  <Box component="input" id={`ask-rename-${c.id}`} value={editing.draft} maxLength={200} autoFocus onChange={(e) => setEditing({ id: c.id, draft: e.target.value })} sx={inputSx} />
                  <Box sx={{ display: 'flex', gap: 1 }}>
                    <Button type="submit" size="small" variant="contained" disabled={!editing.draft.trim()} sx={tapSx}>{ASK_PANE.save}</Button>
                    <Button type="button" size="small" onClick={() => setEditing(null)} sx={tapSx}>{ASK_PANE.cancel}</Button>
                  </Box>
                </Box>
              ) : (
                <>
                  <ButtonBase
                    data-ask-history-item=""
                    onClick={() => onOpen(c.id)}
                    aria-current={c.id === currentId ? 'true' : undefined}
                    sx={{ display: 'block', width: '100%', textAlign: 'left', minHeight: LOOK_C.tap, px: 1, py: 0.75, borderRadius: LOOK_C.radius.control, '&.Mui-focusVisible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main' } }}
                  >
                    <Typography component="span" sx={{ display: 'block', fontSize: LOOK_C.type.body, fontWeight: c.id === currentId ? 650 : 500, overflowWrap: 'anywhere' }}>{c.title}</Typography>
                    <Typography component="span" sx={{ display: 'block', fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{askedOnLine(c.updated_at)}</Typography>
                  </ButtonBase>
                  {confirming === c.id ? (
                    <Box role="group" aria-label={ASK_PANE.removeAsk} sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, px: 1 }}>
                      <Typography sx={{ fontSize: LOOK_C.type.small }}>{ASK_PANE.removeAsk}</Typography>
                      <Button size="small" color="error" onClick={() => { void remove(c.id); }} sx={tapSx}>{ASK_PANE.remove}</Button>
                      <Button size="small" onClick={() => setConfirming(null)} sx={tapSx}>{ASK_PANE.cancel}</Button>
                    </Box>
                  ) : (
                    <Box sx={{ display: 'flex', gap: 1, px: 1 }}>
                      <Button size="small" onClick={() => { setConfirming(null); setEditing({ id: c.id, draft: c.title }); }} sx={tapSx}>{ASK_PANE.rename}</Button>
                      <Button size="small" onClick={() => { setEditing(null); setConfirming(c.id); }} sx={tapSx}>{ASK_PANE.remove}</Button>
                    </Box>
                  )}
                </>
              )}
            </Box>
          ))}
        </Box>
      )}
      <Box role="status" sx={visuallyHidden}>{said}</Box>
    </Box>
  );
}

AskPast.propTypes = {
  ws: PropTypes.string.isRequired,
  call: PropTypes.func.isRequired,
  currentId: PropTypes.string,
  onOpen: PropTypes.func.isRequired,
  onDeleted: PropTypes.func,
};
