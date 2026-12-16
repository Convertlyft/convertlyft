import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { formatRoute } from '../../internals/route';
import { CONNECT_BASE } from '../../internals/channels-logic';
import {
  ALREADY_REMOVED, GO_TO_PAGE_TYPES, KEEP, NO_RIGHT_TO_REMOVE, PUT_BACK, REMOVE, RULES_HELP, RULES_NONE, RULES_TITLE,
  UNDO_WORD, removeAsk, removedLine, ruleMeta, ruleSentence, setFailure, undoFailure,
} from '../../internals/pageTypesCopy';
import { CantLoad, GUTTER, RowSkeleton, SettingsSection } from './SettingsRow';

// SETTINGS → PAGE TYPE RULES (Page types epic PT9; built like errors/SetAsideRules.jsx). Every rule
// the owner made by answering "Are all pages under /services/ Service pages?" in the Page types room,
// as the sentence it was made from, with the pages it holds now and who made it when. A rule that
// holds no page any more says so ("Matches no pages now"). NO PATTERN EDITOR: a rule is made from a
// page and only ever removed here.
//
// Remove asks first, naming what goes back ("Its 12 pages stop being Service pages and go back to what
// we'd show without your rule"), then puts them back in one change with an Undo. Any member reads the list; only a seat with the Tasks right
// sees Remove. The seat is the page's one /connect/team read, handed down by SettingsGrid.

/** The list, as drawn: pure, so a static render (and axe) can reach it. */
export function RulesView({ rules, team, mayAct, asking, onAsk, onRemove, onKeep, askRef = undefined }) {
  return (
    <Stack component="ul" sx={{ p: 0, m: 0, listStyle: 'none' }}>
      {rules.map((r) => (
        <Stack component="li" key={r.id} spacing={1} data-rule={r.id} sx={{ py: 1.25, '& + li': { borderTop: '1px solid', borderColor: 'divider' } }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{ruleSentence(r)}</Typography>
            <Typography variant="caption" sx={{ color: r.pages > 0 ? 'text.secondary' : 'warning.main', overflowWrap: 'anywhere' }}>
              {ruleMeta(r, team)}
            </Typography>
          </Box>
          {mayAct && (asking === r.id ? (
            <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
              <Typography variant="caption" id={`ptr-ask-${r.id}`}>{removeAsk(r)}</Typography>
              <Button
                size="small"
                variant="outlined"
                color="error"
                ref={askRef}
                aria-describedby={`ptr-ask-${r.id}`}
                onClick={() => onRemove(r)}
                sx={{ minHeight: { xs: 44, sm: 0 } }}
              >
                {REMOVE}
              </Button>
              <Button color="inherit" size="small" onClick={onKeep} sx={{ minHeight: { xs: 44, sm: 0 } }}>{KEEP}</Button>
            </Stack>
          ) : (
            <Button
              size="small"
              variant="outlined"
              color="error"
              data-remove={r.id}
              aria-label={`${REMOVE}: ${ruleSentence(r)}`}
              onClick={() => onAsk(r.id)}
              sx={{ alignSelf: 'flex-start', minHeight: { xs: 44, sm: 0 } }}
            >
              {REMOVE}
            </Button>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}

RulesView.propTypes = {
  askRef: PropTypes.oneOfType([PropTypes.func, PropTypes.object]),
  asking: PropTypes.string,
  mayAct: PropTypes.bool,
  onAsk: PropTypes.func.isRequired,
  onKeep: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
  rules: PropTypes.array.isRequired,
  team: PropTypes.object,
};

function RulesList({ ws, team, mayAct, reload }) {
  const [version, setVersion] = React.useState(0);
  const { data: fresh, error } = useLiveJson(`${CONNECT_BASE}/connect/page-types/rules?ws=${encodeURIComponent(ws)}`, { reread: `${reload}-${version}` });
  // A re-read after Remove or Undo keeps the list (and the note's Undo) on screen until it lands.
  const last = React.useRef({ ws: null, data: null });
  if (fresh) last.current = { ws, data: fresh };
  const data = fresh ?? (last.current.ws === ws ? last.current.data : null);
  const [asking, setAsking] = React.useState(null);
  const [note, setNote] = React.useState(null); // { text, undo?: batchId }
  const askRef = React.useRef(null);
  const undoRef = React.useRef(null);
  const rules = Array.isArray(data?.rules) ? data.rules : [];

  // "Remove" pressed: focus goes to the confirming Remove, so the question is read with it.
  React.useEffect(() => { if (asking) askRef.current?.focus(); }, [asking]);
  // After Remove or Undo the row it was on is gone or back: focus goes to the note's Undo, else to
  // the section's heading — never lost on the page.
  React.useEffect(() => {
    if (!note) return;
    if (note.undo && undoRef.current) { undoRef.current.focus(); return; }
    const heading = document.getElementById('page-type-rules-h');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus();
    }
  }, [note]);
  const keep = () => {
    const id = asking;
    setAsking(null);
    // Back to the row's own Remove.
    requestAnimationFrame(() => document.querySelector(`[data-remove="${id}"]`)?.focus());
  };
  const remove = async (r) => {
    setAsking(null);
    const res = await connectCall(`/connect/page-types/rules?ws=${encodeURIComponent(ws)}&id=${encodeURIComponent(r.id)}`, { method: 'DELETE' });
    if (res.status === 200) setNote({ text: removedLine((res.body?.reverted ?? []).length), undo: res.body?.batch_id ?? null });
    else setNote({ text: res.status === 404 ? ALREADY_REMOVED : setFailure(res) });
    setVersion((v) => v + 1);
  };
  const undo = async () => {
    const batchId = note?.undo;
    if (!batchId) return;
    const res = await connectCall('/connect/page-types/undo', { method: 'POST', body: { ws, batch_id: batchId } });
    setNote({ text: res.status === 200 ? PUT_BACK : undoFailure(res) });
    setVersion((v) => v + 1);
  };

  if (error && !data) return <CantLoad />;
  if (!data) return <RowSkeleton lines={2} />;
  return (
    <>
      {rules.length === 0 ? (
        <Typography variant="body2">
          <Typography component="span" variant="body2" sx={{ color: 'text.secondary' }}>{RULES_NONE}</Typography>{' '}
          <Link href={formatRoute({ page: 'page-types', ws }, {})} underline="always" sx={{ color: 'text.primary' }}>{GO_TO_PAGE_TYPES}</Link>
        </Typography>
      ) : (
        <RulesView rules={rules} team={team} mayAct={mayAct} asking={asking} onAsk={setAsking} onRemove={remove} onKeep={keep} askRef={askRef} />
      )}
      {rules.length > 0 && !mayAct && (
        <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 1 }}>{NO_RIGHT_TO_REMOVE}</Typography>
      )}
      {note && (
        <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, mt: 1 }}>
          <Typography variant="body2" role="status">{note.text}</Typography>
          {note.undo && <Button size="small" ref={undoRef} onClick={undo} sx={{ minHeight: { xs: 44, sm: 0 } }}>{UNDO_WORD}</Button>}
        </Stack>
      )}
    </>
  );
}
RulesList.propTypes = { mayAct: PropTypes.bool, reload: PropTypes.number, team: PropTypes.object, ws: PropTypes.string.isRequired };

/** `teamState` is the page's /connect/team read: 'loading' | 'ready' | 'down'. */
export default function PageTypeRules({ ws, team, teamState = 'ready', reload = 0 }) {
  const you = team?.you;
  const mayAct = you?.role === 'owner' || (you?.rights ?? []).includes('tasks');
  return (
    <SettingsSection id="page-type-rules" title={RULES_TITLE} caption={RULES_HELP}>
      <Box sx={{ px: GUTTER, pb: 2, pt: 1, borderTop: '1px solid', borderColor: 'divider' }}>
        {teamState === 'down' ? <CantLoad /> : teamState === 'loading' ? <RowSkeleton lines={2} /> : (
          <RulesList ws={ws} team={team} mayAct={mayAct} reload={reload} />
        )}
      </Box>
    </SettingsSection>
  );
}

PageTypeRules.propTypes = {
  reload: PropTypes.number,
  team: PropTypes.object,
  teamState: PropTypes.oneOf(['loading', 'ready', 'down']),
  ws: PropTypes.string.isRequired,
};
