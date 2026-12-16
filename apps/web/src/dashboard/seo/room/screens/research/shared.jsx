// SEO room rebuild (PRD §11) — what the four Research screens share: the press
// (paid, on the owner's click only; a refusal never carries an amount, and no price is said before the press: research is included in the plan), local
// paging over a stored list, and the question filter.
// CVL-482 3.6 (owner Q8): every Research press is a Long + Spend press on the one action standard (room/action.jsx):
// pressed on the click, a waiting card in place while the data source answers, what it uses said before the press
// (today's limit for paid search data, in the server's rounded words; used up: the button says so and sends
// nothing), and a press that did not happen is a refusal in the banner with the server's own reason, never a toast.
import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import MenuItem from '@mui/material/MenuItem';
import TextField from '@mui/material/TextField';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { LOCATIONS } from '../../../locations';
import { roomAction } from '../../api';
import { DAILY_LIMIT, SEO_RESEARCH as RW } from '../../../../../../../../packages/db/src/owner-words';
import { RoomTable } from '../../kit';
import { fmtDate } from '../../format';
import { ActionButton, WaitingCard, nextStepOf, showRefusal } from '../../action';
import { useUsage } from '../../../../internals/useUsage';

// CVL-446 #7: the owner's one at-limit sentence (owner-words DAILY_LIMIT), never a figure.
export const CAP_SENTENCE = DAILY_LIMIT.capReason;

/** A refusal said in words only: a sentence carrying an AMOUNT (a figure in dollars or credits) becomes the cap sentence. */
export function plainReason(reason, body = null) {
  if (body?.error === 'budget_exceeded') return CAP_SENTENCE;
  const r = String(reason ?? '');
  if (!r) return 'That did not work.';
  if (/\$|\busd\b|\bcredits?\b|ceiling/i.test(r)) return CAP_SENTENCE;
  return r;
}

/** The answers that mean the press happened (seo-actions-*.mjs); every other `status` is a refusal with its reason. */
const DONE = new Set(['researched', 'started', 'refreshed', 'looked_up']);

/**
 * One paid press. Resolves { ok, reason, next, body }. A 200 whose status is not a done one (`refused`,
 * `unreadable`, `already_running`, `in_flight`, `already_looked_up`, `not_migrated`, `not_ready`, …) is a refusal too
 * (inventory #5: those used to toast success, even when charged).
 */
export async function press(action, ws, body = {}) {
  const r = await roomAction(action, ws, body);
  const refused = r.ok && r.body?.status != null && !DONE.has(r.body.status);
  if (r.ok && !refused) return { ok: true, reason: null, next: null, body: r.body };
  const reason = plainReason(r.reason ?? r.body?.reason ?? r.body?.note ?? r.body?.error, r.body);
  return { ok: false, reason, next: reason === CAP_SENTENCE ? RW.storedNext : nextStepOf(r), body: r.body };
}

/** Say a refused press in the room's banner (the real reason, one next step). Resolves false for an ActionButton. */
export function refuse(what, r) {
  showRefusal({ what, reason: r.reason, next: r.next ?? null });
  return false;
}

const QUESTION_RE = /^(how|what|why|when|where|which|who|whom|whose|can|could|do|does|did|is|are|was|should|will|would)\b/i;
export const isQuestion = (keyword) => QUESTION_RE.test(String(keyword ?? '').trim()) || String(keyword ?? '').trim().endsWith('?');

const PAGE = 50;

/** A stored list, paged 50 at a time on the screen (the whole list is already here). */
export function LocalTable({ rows, ...rest }) {
  const [offset, setOffset] = React.useState(0);
  React.useEffect(() => setOffset(0), [rows]);
  const shown = rows.slice(offset, offset + PAGE);
  return (
    <RoomTable
      {...rest}
      rows={shown}
      footer={{
        offset, shown: shown.length, total: rows.length,
        hasPrev: offset > 0, hasNext: offset + PAGE < rows.length,
        onPrev: () => setOffset(Math.max(0, offset - PAGE)), onNext: () => setOffset(offset + PAGE),
      }}
    />
  );
}
LocalTable.propTypes = { rows: PropTypes.array.isRequired };

const todayUtc = () => new Date().toISOString().slice(0, 10);
const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** Today's limit for paid search data, from /connect/usage: { usedUp, words } (words null until it answers). */
export function useDailyLimit(ws) {
  const dl = useUsage(ws)?.daily_limit ?? null;
  return { usedUp: dl?.used_step === 'used_up', words: typeof dl?.used_words === 'string' ? dl.used_words : null };
}

/** What a Research press uses, said before the press (Spend): no price, the server's own rounded words. */
export function SpendNote({ ws }) {
  const { usedUp, words } = useDailyLimit(ws);
  return (
    <Typography variant="caption" data-spend-note="" sx={{ display: 'block', color: 'text.secondary', overflowWrap: 'anywhere' }}>
      {usedUp ? `${DAILY_LIMIT.used_up} ${DAILY_LIMIT.comesBack}` : `${RW.uses}${words ? ` ${words}` : ''}`}
    </Typography>
  );
}
SpendNote.propTypes = { ws: PropTypes.string };

/**
 * A Research press: a Long ActionButton (pressed on the click, then `busyLabel` and locked). `run` resolves false
 * when it did not happen (it said why in the banner). `refreshedOn` (the day the stored reading was taken): on that
 * same UTC day the server refuses a second press, so the button is disabled, says "Refreshed {date}", and its
 * tooltip names the next day. With today's limit used up (`ws` given) it is disabled and sends nothing.
 */
export function PressButton({ label, busyLabel = 'Working…', run, variant = 'contained', disabled = false, refreshedOn = null, ws = null }) {
  const { usedUp } = useDailyLimit(ws);
  const done = refreshedOn != null && String(refreshedOn).slice(0, 10) === todayUtc();
  const button = (
    <ActionButton kind="long" label={label} busyLabel={busyLabel} run={run} variant={variant} disabled={disabled || done || (ws != null && usedUp)} />
  );
  // Research is included (fair use), so no price is said before the press (CVL-448: never credits).
  if (!done) return button;
  const note = `Refreshed ${fmtDate(refreshedOn)}`;
  return (
    <Box sx={{ display: 'inline-flex', flexDirection: 'column', alignItems: 'flex-end', gap: 0.5 }}>
      <Tooltip title={`Next refresh available ${fmtDate(nextDay(String(refreshedOn).slice(0, 10)))}`}><span>{button}</span></Tooltip>
      <Typography variant="caption" sx={{ color: 'text.secondary' }}>{note}</Typography>
    </Box>
  );
}
PressButton.propTypes = {
  label: PropTypes.string.isRequired, busyLabel: PropTypes.string, run: PropTypes.func.isRequired, variant: PropTypes.string,
  disabled: PropTypes.bool, refreshedOn: PropTypes.string, ws: PropTypes.string,
};

/**
 * The Long press's card in place while the data source answers: `waiting` is its title (null: none). Two named steps;
 * no usual time (none is measured for these presses), and no "you can leave" line: the answer lands on this page.
 */
export function ResearchWaiting({ waiting }) {
  if (!waiting) return null;
  return <WaitingCard title={waiting} leave={false} steps={[{ key: 'ask', label: RW.asking, state: 'now' }, { key: 'store', label: RW.storing, state: 'todo' }]} />;
}
ResearchWaiting.propTypes = { waiting: PropTypes.string };

/** [waiting title, wrap]: wrap(title, fn) shows the card while fn runs, and hands fn's answer back. */
export function useWaiting() {
  const [waiting, setWaiting] = React.useState(null);
  const wrap = React.useCallback((title, fn) => async () => {
    // The button's pressed state paints on its own first (inside 100 ms); the card, which redraws the whole screen,
    // and the request follow one task later.
    await new Promise((r) => { setTimeout(r, 0); });
    setWaiting(title);
    try { return await fn(); } finally { setWaiting(null); }
  }, []);
  return [waiting, wrap];
}

/** The countries the keyword data serves (not the ads-only ones). */
export function CountrySelect({ value, onChange, label = 'Country' }) {
  return (
    <TextField select size="small" label={label} value={value} onChange={(e) => onChange(Number(e.target.value))} sx={{ minWidth: 200 }}>
      {LOCATIONS.filter((l) => !l.adsOnly).map((l) => <MenuItem key={l.code} value={l.code}>{l.label}</MenuItem>)}
    </TextField>
  );
}
CountrySelect.propTypes = { value: PropTypes.number.isRequired, onChange: PropTypes.func.isRequired, label: PropTypes.string };
