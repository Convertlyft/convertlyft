import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import Snackbar from '@mui/material/Snackbar';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { AnalyticsCard, MONO_SX, PX } from './AnalyticsCard';
import TypeChip from './page-types/TypeChip';
import { CONNECT_BASE } from '../internals/channels-logic';
import { connectCall } from '../internals/connect-call';
import { useLiveJson } from '../internals/useLiveJson';
import { mayActOf } from '../internals/pageTypesPage';
import {
  CHANGE_WORD, MEANINGS_LABEL, MEANINGS_TITLE, MEANING_ORDER, NO_RIGHT_TO_SET_MEANINGS,
  changeFor, countLine, markAs, meaningNames, meaningSetFailure, meaningSetLine, meaningsCaption, needsYouQuestion, windowLine,
} from '../internals/eventMeaningCopy';
import { PUT_BACK, SET_BY_TEAMMATE, SET_BY_YOU, UNDO_WORD, setByName, undoFailure } from '../internals/pageTypesCopy';

/**
 * WHAT YOUR OWN EVENTS MEAN (Page types epic, slice PT26), in the Analytics room beside "What people did":
 * each event the site sends of its own (scan_requested, wishlist_added) with what it means — Counts as a sale
 * (the word by site type), A step toward it, Shows interest, Not counted — its status in the owner's four words, the why line (measured facts
 * only), how many visits sent it, and who set it.
 *
 * ONE CLICK CORRECTS IT: Change opens the 4 meanings; a needs-you event offers its readings as buttons
 * first. The write is sent at once (POST /connect/events/meaning); Undo on the toast puts back what it was.
 * A seat without the Tasks right sees every meaning and no button. A site that sends none: not drawn.
 *
 * Its own chunk: AnalyticsPage loads it lazily, so the room's entry stays inside its budget.
 */
const UNDO_MS = 8_000;
const ID = 'an-meanings';
/** The toast's band (its height and margin), kept clear of the focused control (WCAG 2.4.11). */
export const TOAST_BAND = 96;

/**
 * Focus a row's Change button, and keep it clear of the toast: the toast sits at the top on a phone and at
 * the bottom from sm up, so the control is scrolled out of that band when it would sit under it.
 */
export function focusClear(el, toastAtTop) {
  if (!el) return;
  el.focus({ preventScroll: true });
  const r = el.getBoundingClientRect();
  const h = globalThis.innerHeight || 0;
  if (toastAtTop && r.top < TOAST_BAND) globalThis.scrollBy?.(0, r.top - TOAST_BAND - 8);
  else if (!toastAtTop && h && r.bottom > h - TOAST_BAND) globalThis.scrollBy?.(0, r.bottom - (h - TOAST_BAND) + 8);
  else if (r.top < 0 || (h && r.bottom > h)) el.scrollIntoView?.({ block: 'center' });
}

function setByLine(e) {
  if (e.setBy === 'you') return SET_BY_YOU;
  if (e.setBy === 'teammate') return SET_BY_TEAMMATE;
  if (e.setBy === 'app' && e.setByName) return setByName(e.setByName);
  return null;
}

function ChangeMenu({ event, onSet, buttonRef, names }) {
  const [anchor, setAnchor] = React.useState(null);
  const id = `em-${React.useId()}`;
  return (
    <>
      <Button
        ref={buttonRef}
        size="small"
        variant="outlined"
        color="inherit"
        endIcon={<ExpandMoreIcon />}
        aria-label={changeFor(event)}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        aria-expanded={anchor ? 'true' : undefined}
        onClick={(e) => setAnchor(e.currentTarget)}
        sx={{ textTransform: 'none', fontWeight: 600, minHeight: { xs: 44, sm: 30 } }}
      >
        {CHANGE_WORD}
      </Button>
      <Menu id={id} anchorEl={anchor} open={Boolean(anchor)} onClose={() => setAnchor(null)}>
        {MEANING_ORDER.map((m) => (
          <MenuItem
            key={m}
            selected={m === event.meaning}
            onClick={(e) => { setAnchor(null); if (m !== event.meaning || event.status !== 'confirmed') onSet(event, m, { keyboard: e.detail === 0 }); }}
          >
            {names[m]}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
ChangeMenu.propTypes = { buttonRef: PropTypes.func, event: PropTypes.object.isRequired, names: PropTypes.object.isRequired, onSet: PropTypes.func.isRequired };

function MeaningRow({ event, mayAct, onSet, siteVisits, changeRef, names }) {
  const needs = event.status === 'needs_you';
  const by = setByLine(event);
  return (
    <Box component="li" data-event={event.key} sx={{ listStyle: 'none', px: PX, py: 1.25, borderTop: 1, borderColor: 'divider' }}>
      <Box component="span" sx={{ display: 'block', ...MONO_SX, fontWeight: 600, overflowWrap: 'anywhere' }}>{event.key}</Box>
      <Stack direction="row" useFlexGap sx={{ alignItems: 'center', flexWrap: 'wrap', columnGap: 1, rowGap: 0.5, mt: 0.5 }}>
        <Typography variant="body2" component="span" sx={{ fontWeight: 700 }}>
          {needs ? needsYouQuestion(event.candidates, names) : event.meaning ? names[event.meaning] : '—'}
        </Typography>
        <TypeChip status={event.status} />
        {by && <Typography variant="caption" component="span" sx={{ color: 'text.secondary' }}>{by}</Typography>}
      </Stack>
      {event.why && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, mt: 0.25 }}>{event.why}</Typography>}
      {countLine(event, siteVisits) && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0, mt: 0.25 }}>{countLine(event, siteVisits)}</Typography>}
      {mayAct && (
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', gap: 1, alignItems: 'center', mt: 1 }}>
          {needs && (event.candidates ?? []).map((m) => (
            <Button
              key={m}
              size="small"
              variant="outlined"
              aria-label={markAs(event, m, names)}
              onClick={(e) => onSet(event, m, { keyboard: e.detail === 0 })}
              sx={{ minHeight: { xs: 44, sm: 30 } }}
            >
              {names[m]}
            </Button>
          ))}
          <ChangeMenu event={event} onSet={onSet} buttonRef={changeRef} names={names} />
        </Stack>
      )}
    </Box>
  );
}
MeaningRow.propTypes = {
  changeRef: PropTypes.func, event: PropTypes.object.isRequired, mayAct: PropTypes.bool, names: PropTypes.object.isRequired, onSet: PropTypes.func.isRequired, siteVisits: PropTypes.number,
};

/**
 * The card itself. Pure: the section below feeds it. Nothing to show: not drawn. `focus` ({ key, n }) moves
 * focus to that row's Change button after a change or an Undo (the quick buttons and the toast's Undo go away,
 * so focus must not fall to the page).
 */
/**
 * @param {{ events?: any[], mayAct?: boolean, onSet: Function, rightsKnown?: boolean, windowFrom?: string | null, windowTo?: string | null,
 *   windowDays?: number, siteVisits?: number | null, focus?: { key: string, n: number } | null, toastAtTop?: boolean, siteType?: string | null }} props
 */
export function MeaningsList({ events, mayAct, onSet, rightsKnown = true, windowFrom = null, windowTo = null, windowDays = 30, siteVisits = null, focus = null, toastAtTop = false, siteType = null }) {
  const refs = React.useRef(new Map());
  // Where the toast is, read when focus moves; a resize or a rotate alone never moves focus.
  const atTop = React.useRef(toastAtTop);
  atTop.current = toastAtTop;
  React.useEffect(() => {
    if (focus?.key) focusClear(refs.current.get(focus.key), atTop.current);
  }, [focus]);
  if (!events?.length) return null;
  const when = windowLine(windowFrom, windowTo, windowDays);
  const names = meaningNames(siteType);
  return (
    <AnalyticsCard id={ID} title={MEANINGS_TITLE} caption={`${meaningsCaption(siteType)}${when ? ` ${when}` : ''}${rightsKnown && !mayAct ? ` ${NO_RIGHT_TO_SET_MEANINGS}` : ''}`}>
      <Box component="ul" aria-label={MEANINGS_LABEL} sx={{ p: 0, m: 0, mt: 1.5 }}>
        {events.map((e) => (
          <MeaningRow
            key={e.key}
            event={e}
            mayAct={mayAct}
            onSet={onSet}
            siteVisits={siteVisits}
            names={names}
            changeRef={(el) => { if (el) refs.current.set(e.key, el); else refs.current.delete(e.key); }}
          />
        ))}
      </Box>
    </AnalyticsCard>
  );
}
MeaningsList.propTypes = {
  events: PropTypes.array,
  focus: PropTypes.shape({ key: PropTypes.string, n: PropTypes.number }),
  mayAct: PropTypes.bool,
  onSet: PropTypes.func.isRequired,
  windowFrom: PropTypes.string,
  windowTo: PropTypes.string,
  rightsKnown: PropTypes.bool,
  siteType: PropTypes.string,
  siteVisits: PropTypes.number,
  toastAtTop: PropTypes.bool,
  windowDays: PropTypes.number,
};

export default function EventMeaningsCard({ ws }) {
  const { data, retry } = useLiveJson(ws ? `${CONNECT_BASE}/connect/events/meanings?ws=${ws}` : null);
  const { data: team } = useLiveJson(ws ? `${CONNECT_BASE}/connect/team?ws=${ws}` : null);
  // D19: the conversion meaning is said in the site type's word; a type still asking (needs you) is not known yet.
  const { data: site } = useLiveJson(ws ? `${CONNECT_BASE}/connect/page-types/site-type?ws=${ws}` : null);
  const siteType = site?.siteType && site.siteType.status !== 'needs_you' ? site.siteType.type ?? null : null;
  const names = meaningNames(siteType);
  const [held, setHeld] = React.useState(() => new Map()); // key → what it now reads, until the next read has it
  const [toast, setToast] = React.useState(null); // { message, undo?: { key, was }, keyboard, id }
  const [focus, setFocus] = React.useState(null); // { key, n }: the row whose Change button takes focus
  // On a phone the toast sits at the top, clear of the row controls the thumb is on (WCAG 2.4.11).
  const theme = useTheme();
  const narrow = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const focusRow = (key) => setFocus({ key, n: Date.now() + Math.random() });
  React.useEffect(() => { setHeld(new Map()); setToast(null); }, [ws]);
  React.useEffect(() => { setHeld(new Map()); }, [data]);

  const events = (data?.events ?? []).map((e) => (held.has(e.key) ? { ...e, ...held.get(e.key) } : e));
  const hold = (key, value) => setHeld((m) => { const next = new Map(m); if (value) next.set(key, value); else next.delete(key); return next; });

  const set = async (event, meaning, how = {}) => {
    hold(event.key, { status: 'confirmed', meaning, candidates: null, setBy: 'you', setByName: null });
    focusRow(event.key);
    const res = await connectCall('/connect/events/meaning', { method: 'POST', body: { ws, key: event.key, meaning } });
    if (res.status !== 200) {
      hold(event.key, null);
      setToast({ message: meaningSetFailure(res), id: Date.now() });
      return;
    }
    const was = res.body?.was?.[0] ?? null;
    setToast({ message: meaningSetLine(event.key, meaning, names), undo: was ? { key: event.key, was } : null, keyboard: Boolean(how.keyboard), id: Date.now() });
    retry();
  };
  const undo = async () => {
    const u = toast?.undo;
    setToast(null);
    if (!u) return;
    const back = u.was.status === 'confirmed' ? u.was.meaning : null;
    const res = await connectCall('/connect/events/meaning', { method: 'POST', body: { ws, key: u.key, meaning: back } });
    setToast({ message: res.status === 200 ? PUT_BACK : undoFailure(res), id: Date.now() });
    focusRow(u.key);
    retry();
  };

  return (
    <>
      <MeaningsList
        events={events}
        mayAct={mayActOf(team)}
        rightsKnown={Boolean(team)}
        onSet={set}
        windowFrom={data?.windowFrom ?? null}
        windowTo={data?.windowTo ?? null}
        windowDays={data?.windowDays ?? 30}
        siteVisits={data?.siteVisits ?? null}
        focus={focus}
        toastAtTop={narrow}
        siteType={siteType}
      />
      <Snackbar
        anchorOrigin={{ vertical: narrow ? 'top' : 'bottom', horizontal: 'center' }}
        key={toast?.id}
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

EventMeaningsCard.propTypes = { ws: PropTypes.string };
