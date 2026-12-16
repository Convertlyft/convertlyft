import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { PUT_BACK, STATUS_WORDS, UNDO_WORD, undoFailure } from '../../internals/pageTypesCopy';
import { mayActOf, setByLine } from '../../internals/pageTypesPage';
import { CantLoad, RowSkeleton } from '../settings/SettingsRow';
import {
  CHANGE, IS_THAT_RIGHT, NO_SITE_TYPE, SITE_TYPE_CANT_LOAD, SITE_TYPE_FAILED, SITE_TYPE_LABEL, SITE_TYPE_NAMES, SITE_TYPE_ORDER, SOMETHING_ELSE, YES,
  answerFor, changeSiteType, siteQuestion, siteTypeSaved, yourSite,
} from '../../internals/siteTypeCopy';

/**
 * YOUR SITE'S TYPE (Page types epic, slice PT27): shop, service business, lead-gen site, SaaS or
 * content site — its own chunk, drawn in the Page types room's headline area and in Settings → This
 * site. Read from GET /connect/page-types/site-type (any member); answered with POST (the Tasks right,
 * the same as a page type), at once: the owner's answer is Confirmed, set by them.
 *
 *   Estimated  "Your site: a shop · Estimated — Is that right?"  Yes (one click) · Change (the five)
 *   Needs you  "Is your site a service business or a lead-gen site?"  the two answers, one click each
 *   Confirmed  "Your site: a shop · set by you"  Change
 *
 * Under it, the reason line: what the pages are, counted. A seat without the right reads it, with no
 * control that would be refused. No type yet draws nothing.
 */

const statusWord = (st) => STATUS_WORDS[st.status] ?? st.status;

function PickMenu({ label, current, onPick, ariaLabel }) {
  const [anchor, setAnchor] = React.useState(null);
  const id = `st-menu-${React.useId()}`;
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        color="inherit"
        endIcon={<ExpandMoreIcon />}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ textTransform: 'none', fontWeight: 600, minHeight: { xs: 44, sm: 30 } }}
      >
        {label}
      </Button>
      <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {SITE_TYPE_ORDER.map((t) => (
          <MenuItem key={t} selected={t === current} onClick={() => { setAnchor(null); if (t !== current) onPick(t); }}>
            {SITE_TYPE_NAMES[t]}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}

PickMenu.propTypes = {
  ariaLabel: PropTypes.string.isRequired,
  current: PropTypes.string,
  label: PropTypes.string.isRequired,
  onPick: PropTypes.func.isRequired,
};

const yesLabel = (t) => `${YES}, ${yourSite(t).replace('Your site: ', 'it is ')}`;

/** "Your site is now a shop." with its Undo (the room and Settings), or a refusal; a live region. */
function Note({ note, onUndo }) {
  if (!note) return null;
  return (
    <Stack direction="row" useFlexGap spacing={1} role="status" sx={{ alignItems: 'center', flexWrap: 'wrap', mt: 0.5 }}>
      <Typography variant="caption" component="p" sx={{ m: 0 }}>{note.text}</Typography>
      {note.undo && onUndo && (
        <Button size="small" variant="text" onClick={onUndo} sx={{ textTransform: 'none', fontWeight: 700, textDecoration: 'underline', minHeight: { xs: 44, sm: 0 }, py: 0 }}>
          {UNDO_WORD}
        </Button>
      )}
    </Stack>
  );
}

Note.propTypes = { note: PropTypes.object, onUndo: PropTypes.func };

/** The room's line. Pure: what it draws is the props. */
export function SiteTypeView({ siteType: st, team, onSet, note = null, onUndo = null }) {
  if (!st || !st.status) return null;
  const mayAct = mayActOf(team);
  const needs = st.status === 'needs_you' && Array.isArray(st.candidates) && st.candidates.length === 2;
  const who = st.status === 'confirmed' ? setByLine(st, team) : null;
  let head;
  if (needs) head = <Box component="span" sx={{ fontWeight: 700 }}>{siteQuestion(st.candidates[0], st.candidates[1])}</Box>;
  else {
    head = (
      <>
        <Box component="span" sx={{ fontWeight: 700 }}>{yourSite(st.type)}</Box>
        {` · ${who ?? statusWord(st)}`}
        {st.status === 'estimated' && mayAct ? ` — ${IS_THAT_RIGHT}` : ''}
      </>
    );
  }
  return (
    <Box data-site-type={st.status} sx={{ mt: 1.5 }}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="body2" component="p" sx={{ m: 0 }}>{head}</Typography>
        {mayAct && needs && (
          <>
            {st.candidates.map((c) => (
              <Button key={c} size="small" variant="outlined" onClick={() => onSet(c)} sx={{ textTransform: 'none', minHeight: { xs: 44, sm: 30 } }}>
                {answerFor(c)}
              </Button>
            ))}
            <PickMenu label={SOMETHING_ELSE} ariaLabel={`${SOMETHING_ELSE}: pick another site type`} current={null} onPick={onSet} />
          </>
        )}
        {mayAct && !needs && st.status === 'estimated' && (
          <Button size="small" variant="outlined" aria-label={yesLabel(st.type)} onClick={() => onSet(st.type)} sx={{ textTransform: 'none', minHeight: { xs: 44, sm: 30 } }}>
            {YES}
          </Button>
        )}
        {mayAct && !needs && <PickMenu label={CHANGE} ariaLabel={changeSiteType(st.type)} current={st.type} onPick={onSet} />}
      </Stack>
      {st.reason && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>{st.reason}</Typography>}
      <Note note={note} onUndo={onUndo} />
    </Box>
  );
}

SiteTypeView.propTypes = {
  /** {text, undo}: the line after an answer, and whether it can be undone. */
  note: PropTypes.object,
  onUndo: PropTypes.func,
  onSet: PropTypes.func.isRequired,
  siteType: PropTypes.object,
  team: PropTypes.object,
};

/**
 * Settings → This site: a labelled select of the five, with how sure we are. Pure but for the choice
 * being made: a closed native select changes value on every arrow key (Chrome on Windows), so the
 * choice is held and saved on leaving the select or on Enter, once. An estimate is confirmed with Yes.
 */
export function SiteTypeSelectView({ siteType: st, team, onSet, note = null, onUndo = null }) {
  const mayAct = mayActOf(team);
  const current = st?.type ?? '';
  const [draft, setDraft] = React.useState(null);
  React.useEffect(() => { setDraft(null); }, [current, st?.status]);
  const commit = () => {
    if (draft && draft !== current) onSet(draft);
    setDraft(null);
  };
  const who = st?.status === 'confirmed' ? setByLine(st, team) : null;
  const line = !st ? NO_SITE_TYPE
    : st.status === 'needs_you' && st.candidates?.length === 2 ? `${statusWord(st)}: ${siteQuestion(st.candidates[0], st.candidates[1])}`
      : who ?? statusWord(st);
  return (
    <>
      {mayAct ? (
        <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
          <TextField
            select
            size="small"
            value={draft ?? current}
            onChange={(e) => setDraft(e.target.value || null)}
            onBlur={commit}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); commit(); } }}
            slotProps={{ select: { native: true }, htmlInput: { 'aria-label': SITE_TYPE_LABEL } }}
            sx={{ minWidth: 220 }}
          >
            {!st?.type && <option value="" disabled>{changeSiteType(null)}</option>}
            {SITE_TYPE_ORDER.map((t) => <option key={t} value={t}>{SITE_TYPE_NAMES[t]}</option>)}
          </TextField>
          {/* Hidden while another choice is held, so a save on leaving the select and then Yes can't post the old type. */}
          {st?.status === 'estimated' && (draft === null || draft === current) && (
            <>
              <Typography variant="body2" component="span">{IS_THAT_RIGHT}</Typography>
              <Button size="small" variant="outlined" aria-label={yesLabel(st.type)} onClick={() => onSet(st.type)} sx={{ textTransform: 'none', minHeight: { xs: 44, md: 40 } }}>
                {YES}
              </Button>
            </>
          )}
        </Stack>
      ) : (
        <Typography variant="body2" sx={{ fontWeight: 600 }}>{st?.type ? SITE_TYPE_NAMES[st.type] : '—'}</Typography>
      )}
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5, lineHeight: 1.5 }}>
        {line}{st?.reason ? ` — ${st.reason}` : ''}
      </Typography>
      <Note note={note} onUndo={onUndo} />
    </>
  );
}

SiteTypeSelectView.propTypes = SiteTypeView.propTypes;

/** Read the site's type and answer it; `View` draws it. */
function useSiteType(ws) {
  const { data, error, retry } = useLiveJson(ws ? `${CONNECT_BASE}/connect/page-types/site-type?ws=${ws}` : null);
  const [held, setHeld] = React.useState(null); // the answer just given, until the read has it
  const [note, setNote] = React.useState(null);
  React.useEffect(() => { setHeld(null); setNote(null); }, [ws]);
  const set = async (type) => {
    setNote(null);
    const res = await connectCall('/connect/page-types/site-type', { method: 'POST', body: { ws, type } });
    if (res.status !== 200 || !res.body?.siteType) { setNote({ text: SITE_TYPE_FAILED, undo: false }); return; }
    setHeld(res.body.siteType);
    setNote({ text: siteTypeSaved(type), undo: res.body.undo === true });
    retry();
  };
  // Undo: exactly what the answer replaced (Estimated, Needs you with its two, or another person's answer).
  const undo = async () => {
    const res = await connectCall('/connect/page-types/site-type-undo', { method: 'POST', body: { ws } });
    if (res.status !== 200 || !res.body?.siteType) { setNote({ text: undoFailure(res), undo: false }); return; }
    setHeld(res.body.siteType);
    setNote({ text: PUT_BACK, undo: false });
    retry();
  };
  return { siteType: held ?? data?.siteType ?? null, loaded: Boolean(data), failed: Boolean(error) && !data, set, undo, note };
}

/** Focus `selector` inside `box` once the state it belongs to is drawn (an effect, not a timer that races the re-read). */
function useFocusAfter(box, deps) {
  const [focusTo, setFocusTo] = React.useState(null);
  React.useEffect(() => {
    if (!focusTo) return;
    const el = box.current?.querySelector(focusTo);
    if (el) { el.focus(); setFocusTo(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTo, ...deps]);
  return setFocusTo;
}

/** The Page types room's headline area. */
export default function SiteTypeLine({ ws, team }) {
  const { siteType, set, undo, note } = useSiteType(ws);
  const box = React.useRef(null);
  // The pressed button goes with the state it answered: once the new state is drawn, focus moves to the
  // line's first control — Change after an answer — never the page.
  const setFocusTo = useFocusAfter(box, [siteType, note]);
  const answer = async (type) => { await set(type); setFocusTo('button[aria-haspopup="menu"]'); };
  const takeBack = async () => { await undo(); setFocusTo('[data-site-type] button'); };
  return <div ref={box}><SiteTypeView siteType={siteType} team={team} onSet={answer} note={note} onUndo={takeBack} /></div>;
}

SiteTypeLine.propTypes = { team: PropTypes.object, ws: PropTypes.string };

/** Settings → This site → Site type. */
export function SiteTypeSetting({ ws, team }) {
  const { siteType, loaded, failed, set, undo, note } = useSiteType(ws);
  const box = React.useRef(null);
  // Yes and Undo leave with the state they answered: focus goes back to the select.
  const setFocusTo = useFocusAfter(box, [siteType, note]);
  if (failed && !siteType) return <CantLoad>{SITE_TYPE_CANT_LOAD}</CantLoad>;
  if (!loaded && !siteType) return <RowSkeleton lines={1} />;
  const answer = async (type) => { await set(type); setFocusTo('select'); };
  const takeBack = async () => { await undo(); setFocusTo('select'); };
  return <div ref={box}><SiteTypeSelectView siteType={siteType} team={team} onSet={answer} note={note} onUndo={takeBack} /></div>;
}

SiteTypeSetting.propTypes = SiteTypeLine.propTypes;
