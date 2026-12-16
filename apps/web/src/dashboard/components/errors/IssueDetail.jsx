import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded';
import Copyright from '../../internals/components/Copyright';
import { signOut } from '../../internals/auth';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { answeredLine, movedTo } from '../../internals/errorsCopy';
import {
  BACK,
  BROUGHT_BACK,
  COPY_FAILED,
  LIVE_DONE,
  VIEW_ONLY_LINE,
  RULE_MADE,
  SET_ASIDE_CHOICES,
  UNMERGED_DONE,
  separatedDone,
  mergedDone,
  ruleHeld,
  ruleMade,
} from '../../internals/errorsDetailCopy';
import { COPIED_TOAST, writeClipboard } from '../../internals/errorsList';
import { SEE_ALL_ERRORS, SIGN_IN, TRY_AGAIN, detailFailure } from '../../internals/errorsDetailWords';
import { useHeldWrites } from '../ErrorsGrid';
import { draftOutcome } from './DoorsBar';
import { dismissFixProposal, openFixProposal } from './FixProposal';
import IssueSkeleton from './IssueSkeleton';
import IssueView from './IssueView';
import { bringBackRequests } from './SetAsidePile';
import { VISITS_LABEL, visitsHref } from '../../internals/replay-inbox';

/**
 * ONE ERROR'S PAGE (Task 19 of the Errors room epic; docs/design/errors-room-2026-09-25.md §9.2, §7,
 * §9.3, §11). `#/errors?issue=<fingerprint>` opens it (internals/route.js); "All errors" goes back. This
 * file reads and writes; IssueView.jsx draws.
 *
 * EVERY NUMBER IS THE PAYLOAD'S. GET /connect/errors/issue (apps/connect-server/lib/error-brief-routes.ts)
 * hands over the counts in their unit, the doors `doorsFor` built, the verdict of a fix on the clock, and
 * a drafted fix waiting for the owner; the words around them are internals/errorsDetailCopy.js and
 * errorsDetailWords.js. The page needs the Tasks right, as every route in the room does. The route checks
 * it itself, so the page asks for the error and for the seat's rights at once (error-detail redesign: it
 * used to wait 2–3 s for /connect/team first), and a failed read says its cause — not found, signed out,
 * not this seat's — in its own words, with the one way out.
 *
 * EVERY ACTION IS THE LIST'S: shown at once, held for the undo toast, sent when it closes
 * (ErrorsGrid.jsx `useHeldWrites`), and the page re-reads itself once a write has landed. A rule says
 * how many open errors it set aside only after the server has counted them. Drafting a fix, opening it as
 * a draft pull request and dismissing it are sent at once — each is its own confirmation — and say the
 * route's own answer.
 */

const DAY = 86_400_000;

/** What the page shows while a write's re-read is in flight: the payload it had, not a skeleton
 *  (useLiveJson empties itself when its url changes). A failed read still shows as one. */
export const keepShowing = (last, data, error) => (error ? null : (data ?? last));

/**
 * The days the page counts: the shell's range, as the Errors list reads it (ErrorsGrid.jsx), so one error
 * reads one number on the list and here (fix batch m3–4, #3). No picker handed in: no window, and the
 * route counts its last 30 days.
 */
export function rangeQuery(cal, rangeKey, custom) {
  if (!cal?.windowOf || !cal?.dateOfIndex) return '';
  const { start, end } = cal.windowOf(rangeKey, custom);
  return `&from=${cal.dateOfIndex(start)}&to=${cal.dateOfIndex(end)}`;
}

/**
 * @param {{ ws?: string, wsName?: string, params?: { issue?: string }, onNavigate: Function,
 *   cal?: object | null, rangeKey?: string | null, custom?: object | null }} props
 */
export default function IssueDetail({ ws, wsName, params, onNavigate, cal, rangeKey, custom }) {
  // What the route was asked for — a fingerprint, or the ref What to do links by (fix batch m3–4, #5).
  // Every write uses the fingerprint the route answered, once it has.
  const asked = params?.issue ?? '';
  const { data: team } = useLiveJson(`${CONNECT_BASE}/connect/team?ws=${ws}`);
  const you = team?.you;
  const rights = you?.rights ?? [];
  const owner = you?.role === 'owner';
  const mayAct = owner || rights.includes('tasks');
  // "Draft a fix" spends and ends in a pull request: Task 16's route asks for both of these rights.
  const mayDraft = owner || ['repo_write', 'ai_spend'].every((r) => rights.includes(r));
  // Opening the draft as a pull request (and dismissing it) is the queue's `repo_write` (fix-routes.ts).
  const mayOpen = owner || rights.includes('repo_write');
  const [draft, setDraft] = React.useState(null); // { busy } | { said } | { failed }
  const [opening, setOpening] = React.useState(null); // { busy } | { said, url } | { failed }
  const [version, setVersion] = React.useState(0);
  // Asked at once, beside the seat's rights: the route checks the Tasks right itself (requireRole).
  const url = `${CONNECT_BASE}/connect/errors/issue?ws=${ws}&fingerprint=${encodeURIComponent(asked)}${rangeQuery(cal, rangeKey, custom)}${version ? `&v=${version}` : ''}`;
  const { data: read, error, status, retry } = useLiveJson(url);
  const last = React.useRef(null);
  const data = keepShowing(last.current, read, error);
  last.current = data;
  const fingerprint = data?.issue?.fingerprint ?? asked;
  const reread = () => setVersion((v) => v + 1);
  const writes = useHeldWrites(ws, (write, bodies) => {
    reread();
    if (write.local?.kind !== 'rule') return null;
    const n = bodies[0]?.matchCount;
    return Number.isInteger(n) ? ruleMade(n) : RULE_MADE;
  });
  const pending = writes.holding === fingerprint ? writes.done[fingerprint] ?? null : null;

  const issue = data?.issue;
  const act = (kind, word, calls) => writes.act(fingerprint, { kind, word }, word, calls);
  const body = (extra = {}) => ({ ws, fingerprint, ...extra });
  const onAct = (key, extra) => {
    const form = SET_ASIDE_CHOICES.find((c) => c.form === key);
    if (form) {
      const condition = key === 'until_condition' ? { condition: { until: new Date(Date.now() + 7 * DAY).toISOString() } } : {};
      act('set_aside', form.done, [{ path: '/connect/errors/set-aside', body: body({ form: key, ...condition }) }]);
    } else if (key === 'bring_back') {
      act('back', BROUGHT_BACK, bringBackRequests(ws, issue, extra ?? null));
    } else if (key === 'live') {
      act('live', LIVE_DONE, [{ path: '/connect/errors/live', body: body() }]);
    } else if (key === 'separate') {
      act('unmerge', separatedDone(extra.ref), [{ path: '/connect/errors/unmerge', body: { ws, fingerprint: extra.fingerprint } }]);
    } else if (key === 'unmerge') {
      act('unmerge', UNMERGED_DONE, [{ path: '/connect/errors/unmerge', body: body() }]);
    } else if (key === 'merge') {
      act('merge', mergedDone(extra), [{ path: '/connect/errors/merge', body: body({ into: extra }) }]);
    } else if (key === 'rule') {
      act('rule', ruleHeld(extra.label), [{ path: '/connect/errors/rules', body: { ws, match: extra.match, value: extra.value } }]);
    }
  };
  const onDraft = async () => {
    setDraft({ busy: true });
    const out = draftOutcome(await connectCall('/connect/errors/draft-fix', { method: 'POST', body: { ws, fingerprint } }));
    setDraft(out);
    if (out.said) reread(); // the payload now carries the drafted fix, to look over and open
  };
  const onOpen = async () => {
    if (!data?.fixProposal) return;
    setOpening({ busy: true });
    setOpening(await openFixProposal(ws, data.fixProposal.id));
    setDraft(null);
    reread();
  };
  const onDismiss = async () => {
    if (!data?.fixProposal) return;
    const out = await dismissFixProposal(ws, data.fixProposal.id);
    setOpening(out.failed ? out : null);
    setDraft(null);
    if (out.said) writes.notify(out.said);
    reread();
  };
  const onCopy = async (key) => {
    try {
      await writeClipboard(Promise.resolve(data?.renderings?.[key] ?? ''));
      writes.notify(COPIED_TOAST);
    } catch {
      writes.notify(COPY_FAILED);
    }
  };
  // "Whose code is it?" answered where we say it (change 3): held for the undo toast like every write, then
  // the page reads itself again and the doors follow the new owner. Pressing the current answer confirms it.
  const onAnswer = (owner) =>
    act('answer', issue?.owner === owner ? answeredLine(owner) : movedTo(owner), [
      { path: '/connect/errors/answer', body: body({ owner }) },
    ]);
  // CVL-388 S20-0 (QA-016): a view-only seat reads the page; it is told once why nothing on it can be pressed.
  const viewOnly = Boolean(team) && !mayAct;
  const failure = !data && error ? detailFailure(status, wsName) : null;

  return (
    <Box data-issue-detail={fingerprint} sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Button color="inherit" size="small" startIcon={<ArrowBackRoundedIcon />} onClick={() => onNavigate('errors', {})} sx={{ mb: 1 }}>
        {BACK}
      </Button>
      {viewOnly && issue && (
        <Typography variant="body2" data-view-only sx={{ color: 'text.secondary', mb: 1.5 }}>{VIEW_ONLY_LINE}</Typography>
      )}
      {!data && !error && <IssueSkeleton />}
      {/* CVL-582 S17c: the route refused a window over an archived month; its sentence, and the way back. */}
      {data?.refused === 'archived' && (
        <Box data-archived sx={{ my: 2 }}>
          <Typography variant="body2">{data.line}</Typography>
          <Button size="small" variant="contained" sx={{ mt: 1.5 }} onClick={() => onNavigate('errors', {})}>{SEE_ALL_ERRORS}</Button>
        </Box>
      )}
      {failure && (
        <Box data-failure sx={{ my: 2 }}>
          {failure.title && <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>{failure.title}</Typography>}
          <Typography variant="body2" sx={{ color: failure.title ? 'text.secondary' : 'text.primary' }}>{failure.body}</Typography>
          {failure.action === 'all' && (
            <Button size="small" variant="contained" sx={{ mt: 1.5 }} onClick={() => onNavigate('errors', {})}>{SEE_ALL_ERRORS}</Button>
          )}
          {failure.action === 'sign_in' && (
            <Button size="small" variant="contained" sx={{ mt: 1.5 }} onClick={() => signOut().finally(() => window.location.reload())}>{SIGN_IN}</Button>
          )}
          {failure.action === 'retry' && retry && (
            <Button size="small" variant="outlined" sx={{ mt: 1.5 }} onClick={retry}>{TRY_AGAIN}</Button>
          )}
        </Box>
      )}
      {issue && ws && (
        // E10 (SPEED-SCALE-BUILD): the recorded visits that hit this error, each opened just before it.
        <Button size="small" variant="outlined" href={visitsHref(ws, { fingerprint, at: 'error' })} sx={{ mb: 1.5 }}>
          {VISITS_LABEL}
        </Button>
      )}
      {issue && (
        <IssueView
          data={data}
          ws={ws}
          mayAct={mayAct}
          mayDraft={mayDraft}
          mayOpen={mayOpen}
          pending={pending}
          draft={draft}
          opening={opening}
          onAct={onAct}
          onCopy={onCopy}
          onAnswer={onAnswer}
          onDraft={onDraft}
          onOpen={onOpen}
          onDismiss={onDismiss}
          onNavigate={onNavigate}
        />
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

IssueDetail.propTypes = {
  cal: PropTypes.object,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func.isRequired,
  params: PropTypes.shape({ issue: PropTypes.string }),
  rangeKey: PropTypes.string,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
