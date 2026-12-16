import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Tab from '@mui/material/Tab';
import Tabs from '@mui/material/Tabs';
import TextField from '@mui/material/TextField';
import ToDoRow from '../blocks/ToDoRow';
import EmptyState from '../blocks/EmptyState';
import DetailPanel from '../blocks/DetailPanel';
import { LOOK_C } from '../../shared-theme/lookC';
import { connectCall } from '../internals/connect-call';
import { todosChanged } from '../internals/todoCount';
import { copyText } from '../internals/fixPrompt';
import { useLiveJson } from '../internals/useLiveJson';
import { emptyListLine } from '../internals/insightActions';
import { footerLines } from '../internals/heldBack';
import { plainClick, showToggle, withNotCounted } from '../internals/heldBackNotCounted';
import { formatRoute } from '../internals/route';
import { TABS, aiPrompt, delayedLine, lastCheckedLine, waitingLine, detailSections, groupTodos, marksFor, rowStake, showMe, stateLine, tabOf, tabOfTodo, visitsLine } from '../internals/todoView';
import { useSiteType } from '../internals/useSiteType';
import { connectedApps } from '../internals/connected-apps';
import { copyFor } from '../seo/copy-table';
import { PAGE_NAMES } from './NavbarBreadcrumbs';
import { ROOMS, TODO_WORDS as W } from '../../../../../packages/db/src/owner-words';
import { siteDay } from '../internals/reportZone';
import { dayLabel } from '../internals/errorsCopy'; // S11 walk: the day in the site's zone, as the owner reads it
import { CRAWL_FIX_RULES, sendFunnelStep } from '../internals/fix-funnel-track';
import FirstAuditLine from './LazyFirstAuditLine'; // CVL-500 B: loaded on demand (bundle budget)
import { SEO_FIRST_AUDIT } from '../../../../../packages/db/src/owner-words';

/**
 * WHAT TO DO (CVL-388 S9): the one to-do list, from the to-do engine (packages/db/src/todos.ts),
 * read and marked through /connect/todos. Four tabs; a row opens one to-do in the side panel with
 * Show me, the owner's marks and "Do it with your AI". Marks need the `tasks` right (`canMark`); a
 * seat without it reads the list and sees no buttons it would be refused.
 *
 * The weekly check's honesty stays: an empty To do says whether nothing arrived, the check has not
 * run, or it held things back, and the held-back footer is kept (internals/heldBack*.js).
 */
// A to-do's area as a word: a room's name, or the watch sweep's "urgent" (never the raw key).
// QA-049: the insight engine files Traffic's findings under 'channels', which is the Accounts page's key here.
const AREA_PAGE = { channels: 'analytics', replays: 'sessions' }; // and a recording's finding reads Recordings, the room's name
const OWN = { tasks: W.yourTodo, added_health: W.addedHealth, added_ask: W.addedAsk, added_desk: W.addedDesk };
const areaName = (k) => (k === 'urgent' ? W.urgent : OWN[k] ?? PAGE_NAMES[AREA_PAGE[k] ?? k] ?? k);

// S9-4 (live audit: an empty Fixed or Hidden tab gave no reason): what lands in each tab, said when it is empty.
const EMPTY_WHY = {
  good_news: 'Things going well land here, from the weekly check on Monday.',
  fixed: `A to-do you mark “${W.fixClaimed}” waits here until the next check confirms it is gone.`,
  hidden: `To-dos you mark “${W.later}” or “${W.notAProblem}” wait here.`,
};

export default function WhatToDo({ ws, wsName = '', onNavigate, sessions = null, params = {}, canMark = false }) {
  const siteType = useSiteType(ws); // Lost is named by what the site sells (TODO_GROUPS)
  const tab = tabOf(params.tab);
  const [list, setList] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [open, setOpen] = React.useState(params.focus ?? null);
  const [busy, setBusy] = React.useState(null);
  const [note, setNote] = React.useState(null);
  const [refused, setRefused] = React.useState(null);
  const [shownPages, setShownPages] = React.useState(false);
  // The weekly run's own account of itself, for the empty line and the held-back footer.
  const { data: insights } = useLiveJson(ws ? `/insights?ws=${ws}` : null);
  const run = insights?.run ?? null;

  const load = React.useCallback(async () => {
    if (!ws) return;
    const res = await connectCall(`/connect/todos?ws=${ws}&tab=${tab}`);
    if (res.status === 200 && res.body) {
      setList(res.body);
      setFailed(false);
    } else setFailed(true);
  }, [ws, tab]);
  React.useEffect(() => { setList(null); void load(); }, [load]);
  // QA-081: closing the panel after a mark changes ?focus, and the mark's own line must survive that; a site switch clears it.
  React.useEffect(() => { setOpen(params.focus ?? null); setRefused(null); }, [ws, params.focus]);
  React.useEffect(() => { setNote(null); }, [ws]);
  // S9-4 (live audit: 57/136 Backs lost the row): the open to-do's row is scrolled into view once the list is in.
  React.useEffect(() => {
    if (!params.focus || !list) return;
    [...document.querySelectorAll('[data-todo]')].find((el) => el.dataset.todo === params.focus)?.scrollIntoView?.({ block: 'center' });
  }, [params.focus, list]);
  // QA-028: a ?focus= to-do that is not in this tab (a Hidden one, say) is read by id and opened in its own tab.
  // Only one that arrived from outside: a to-do seen in this list that then left it (marked here) stays put.
  const seenFocus = React.useRef(null);
  React.useEffect(() => {
    if (!ws || !params.focus || !list) return;
    if ((list.todos ?? []).some((t) => t.id === params.focus)) { seenFocus.current = params.focus; return; }
    if (seenFocus.current === params.focus) return;
    let gone = false;
    connectCall(`/connect/todos?ws=${ws}&id=${encodeURIComponent(params.focus)}`).then((res) => {
      const t = res.status === 200 ? res.body?.todo : null;
      // CVL-575: only while the URL still carries it. The room can remount mid-way through the route change that
      // closes the panel after a mark, and is then handed the old ?focus= with seenFocus forgotten (phone e2e #1739).
      const live = new URLSearchParams(window.location.hash.split('?')[1] ?? '').get('focus');
      if (!gone && t && live === params.focus && tabOfTodo(t) !== tab) onNavigate('insights', { tab: tabOfTodo(t), focus: params.focus });
    });
    return () => { gone = true; };
  }, [ws, params.focus, list, tab, onNavigate]);
  // S9-1 (journey J2): the open to-do lives in the URL (?focus=<id>), so Back from "Show me" returns to it.
  const tabParams = tab === 'to_do' ? {} : { tab };
  const openTodo = (id) => onNavigate('insights', id ? { ...tabParams, focus: id } : tabParams);

  const todo = list?.todos?.find((t) => t.id === open) ?? null;
  const go = (t) => { const to = showMe(t, { mayTasks: canMark }); if (to?.page) onNavigate(to.page, to.params, to.range); };
  // S9-3: "Add a to-do" (the board folded in here); ?add=1 opens the form (the Ctrl+K action does).
  const [adding, setAdding] = React.useState(params.add === '1');
  React.useEffect(() => { if (params.add === '1') setAdding(true); }, [params.add]);
  const [draft, setDraft] = React.useState('');
  // #984 PRE-PASS F5: closing the form (Add or Cancel) drops ?add=1, so a reload or a shared link does not reopen it.
  const closeAdd = () => { setAdding(false); setDraft(''); if (params.add === '1') onNavigate('insights', tabParams); };
  const add = async () => {
    const res = await connectCall('/connect/todos/add', { method: 'POST', body: { ws, title: draft } });
    if (res.status === 200) {
      closeAdd();
      setNote(`${W.yourTodo} added: ${draft.trim()}.`);
      todosChanged();
      await load();
    } else setNote('That did not save. Nothing changed; try again.');
  };
  // S9-1: the AI hand-off is offered only where the site has an AI app connected (GET /api/tokens, any member),
  // read once the first to-do is opened.
  const { data: tokens } = useLiveJson(open && ws ? `/api/tokens?ws=${ws}` : null);
  const hasAiApp = connectedApps(tokens?.tokens).length > 0;
  const mark = async (t, m) => {
    const said = m === 'to_do' ? W.backToDo : marksFor(t.status).find((x) => x.mark === m)?.label;
    setBusy(m);
    const res = await connectCall('/connect/todos/mark', { method: 'POST', body: { ws, id: t.id, mark: m } });
    setBusy(null);
    if (res.status === 200) {
      // CVL-461 S5 — the fix funnel: "I fixed it" on a crawl to-do.
      const rule = t.finding?.rule_id;
      if (m === 'fix_claimed' && CRAWL_FIX_RULES.includes(rule)) void sendFunnelStep('fix_claimed', ws, { rule });
      openTodo(null);
      setNote(`${t.title ?? 'The to-do'}: ${said}.`);
      todosChanged();
      await load();
    } else if (res.status === 409) {
      // CVL-480 item 4: the to-do changed elsewhere (another member, an AI app, a check) and no longer offers this mark.
      // Said in the room's note, which stays when the to-do has moved to another tab; the counts are read again too.
      openTodo(null);
      setNote(W.markChanged);
      todosChanged();
      await load();
    } else setRefused('That did not save. Nothing changed; try again.'); // QA-081: said in the panel, where the press was
  };
  const copyAi = async (t) => {
    const ok = await copyText(aiPrompt(t, wsName));
    setNote(ok ? 'Copied. Paste it into your AI app.' : 'Could not copy here. Your browser blocked it; try again.');
  };

  const counts = list?.counts ?? {};
  const delayed = delayedLine(list);
  const checked = lastCheckedLine(list);
  const waiting = waitingLine(list);
  const footer = withNotCounted(footerLines(run, areaName), run);
  const empty = tab === 'to_do' ? emptyListLine(0, false, { sessions, run, areaName }) : { text: EMPTY_WHY[tab] ?? null };

  return (
    <Box data-room="what-to-do" sx={{ display: 'grid', gap: 2, width: 1 }}>
      <Box component="h1" sx={{ m: 0, fontSize: LOOK_C.type.figure, fontWeight: 650 }}>{ROOMS.insights.heading ?? ROOMS.insights.menu}</Box>
      <Tabs
        value={tab}
        onChange={(_, next) => onNavigate('insights', next === 'to_do' ? {} : { tab: next })}
        variant="scrollable"
        // Live check 2026-10-20 (320 px): "Hidden" was cut at the strip's edge with nothing saying more tabs are there.
        // When the tabs do not fit, arrows show it, on a phone too.
        scrollButtons="auto"
        allowScrollButtonsMobile
        aria-label={ROOMS.insights.menu}
        // Pane 4: an arrow with nowhere to go takes no room (it indented "To do" by ~40 px at 320).
        sx={{ minHeight: LOOK_C.tap, borderBottom: `${LOOK_C.line} solid`, borderColor: 'divider', '& .MuiTabs-scrollButtons.Mui-disabled': { width: 0 } }}
      >
        {TABS.map((t) => (
          <Tab key={t.key} value={t.key} label={`${t.label}${counts[t.key] ? ` ${counts[t.key]}` : ''}`} sx={{ minHeight: LOOK_C.tap, textTransform: 'none', fontSize: LOOK_C.type.body }} />
        ))}
      </Tabs>
      {canMark ? (
        adding ? (
          <Box component="form" data-form="add-todo" onSubmit={(e) => { e.preventDefault(); if (draft.trim()) void add(); }}
            sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, alignItems: 'center' }}>
            <TextField size="small" label={W.addTodoLabel} value={draft} onChange={(e) => setDraft(e.target.value)}
              slotProps={{ htmlInput: { maxLength: 300 } }} autoFocus sx={{ flex: '1 1 260px' }} />
            <Button type="submit" variant="contained" disabled={!draft.trim()} sx={{ minHeight: LOOK_C.tap }}>{W.addTodoSave}</Button>
            <Button color="inherit" onClick={closeAdd} sx={{ minHeight: LOOK_C.tap }}>Cancel</Button>
          </Box>
        ) : (
          <Box><Button variant="outlined" onClick={() => setAdding(true)} sx={{ minHeight: LOOK_C.tap }}>{W.addTodo}</Button></Box>
        )
      ) : null}
      {delayed && <Box role="status" data-note="checks-delayed" sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{delayed}</Box>}
      {checked && <Box data-note="last-checked" sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{checked}</Box>}
      {waiting && <Box data-note="waiting" sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{waiting}</Box>}
      {note && <Box role="status" sx={{ fontSize: LOOK_C.type.small }}>{note}</Box>}
      {failed && (
        <EmptyState title="Could not load the list" action={{ label: 'Try again', onClick: load }}>Nothing you did caused it.</EmptyState>
      )}
      {!failed && list && (list.todos ?? []).length === 0 && (
        <EmptyState title={tab === 'to_do' ? 'Nothing to do' : `Nothing in ${TABS.find((t) => t.key === tab).label}`}>
          {empty ? empty.text : null}
        </EmptyState>
      )}
      {/* CVL-500 B: crawl issues become to-dos at the weekly check (insight-weekly), so until then the first crawl's own
          counts are said here, with when this list takes them in. */}
      {!failed && list && tab === 'to_do' && (list.todos ?? []).length === 0 ? <FirstAuditLine ws={ws} place="todo" note={SEO_FIRST_AUDIT.todoWhen} /> : null}
      {/* CVL-388 What to do rework: To do in the owner's five groups (Lost, Broken, Found on Google, Set-up), each a heading. */}
      {!failed && list && (list.todos ?? []).length > 0 && (tab === 'to_do' ? groupTodos(list.todos, siteType) : [{ group: null, label: null, todos: list.todos }]).map((g) => (
        <Box component="section" key={g.group ?? 'rest'} data-group={g.group ?? 'none'} aria-label={g.label ?? undefined} sx={{ display: 'grid', gap: 1 }}>
          {g.label && <Box component="h2" sx={{ m: 0, fontSize: LOOK_C.type.small, fontWeight: 650, color: 'text.secondary' }}>{g.label}</Box>}
          <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, display: 'grid', gap: 1 }}>
            {g.todos.map((t) => (
              <Box component="li" key={t.id} data-todo={t.id}>
                <ToDoRow
                  tag={t.tag}
                  title={t.title ?? t.problem_key}
                  detail={[visitsLine(t.finding?.contract), rowStake(t.finding?.contract), stateLine(t), areaName(t.area)].filter(Boolean).join(' · ')}
                  {...(String(t.problem_key ?? '').startsWith('board:') ? { actionLabel: 'Open' } : {})}
                  onAction={() => { openTodo(t.id); setNote(null); }}
                />
              </Box>
            ))}
          </Box>
        </Box>
      ))}
      {/* CVL-614 #15: unseen until the list is in: a footer shown under the tabs while the list loads jumped down the
          page when the list landed (an unseen box moving is no layout shift). */}
      {footer.length > 0 && (
        <Box component="footer" sx={{ display: 'grid', gap: 0.5, fontSize: LOOK_C.type.small, color: 'text.secondary', visibility: list || failed ? 'visible' : 'hidden' }}>
          {footer.map((l) => (
            <Box key={l.kind}>
              {l.text}
              {l.action && (
                <>
                  {' '}
                  <a
                    href={formatRoute({ page: l.action.page, ws, params: l.action.params }, { defaultWs: null })}
                    aria-label={l.action.ariaLabel}
                    onClick={(e) => { if (plainClick(e)) { e.preventDefault(); onNavigate(l.action.page, l.action.params); } }}
                  >
                    {l.action.label}
                  </a>
                </>
              )}
              {l.pages?.length > 0 && (
                <>
                  {' '}
                  <Button size="small" onClick={() => setShownPages((v) => !v)} sx={{ minHeight: LOOK_C.tap }}>{showToggle(l.pages.length + (l.more ?? 0), shownPages)}</Button>
                  {shownPages && <Box component="ul" sx={{ m: 0 }}>{l.pages.map((p) => <li key={p}>{p}</li>)}</Box>}
                </>
              )}
            </Box>
          ))}
        </Box>
      )}
      <DetailPanel open={Boolean(todo)} title={todo?.title ?? ''} onClose={() => openTodo(null)}>
        {todo && <TodoBody ws={ws} todo={todo} canMark={canMark} busy={busy} hasAiApp={hasAiApp} onGo={() => go(todo)} onMark={(m) => mark(todo, m)} onAi={() => copyAi(todo)} refused={refused} />}
      </DetailPanel>
    </Box>
  );
}

// The headed sections of one to-do (internals/todoView.js detailSections): only the ones it has.
const Part = ({ head, children }) => (
  <Box component="section">
    <Box component="h3" sx={{ m: 0, mb: 0.5, fontSize: LOOK_C.type.small, fontWeight: 650, color: 'text.secondary' }}>{head}</Box>
    <Box sx={{ fontSize: LOOK_C.type.body }}>{children}</Box>
  </Box>
);
Part.propTypes = { head: PropTypes.string.isRequired, children: PropTypes.node };

/**
 * One to-do, opened (CVL-388 S9-1): in plain words — what's wrong, where, the change, how we'll check —
 * then "Show me" to the exact evidence (or "Open <room>" with where to look there), the owner's marks, and
 * last, only with an AI app connected, the hand-off that copies instructions for it. Never a tool name or an id.
 */
// CVL-388 element crop: the rage and dead-click to-dos show the element people clicked, from the page photo
// (GET /connect/todos/crop: 200 with the picture, 204 when there is none to show). Evidence, so it sits below the check.
const CROP_KEY = /^(insight:friction:(rage|dead):|watch:(rage_clicks|dead_clicks):)/;
/** The element the to-do itself names (its finding's "What was clicked", or a watch alert's path::words), if any. */
const namedElement = (todo) => {
  const ev = (todo.finding?.evidence ?? []).find((e) => e?.name === 'What was clicked')?.value;
  const watch = String(todo.problem_key ?? '').startsWith('watch:') ? String(todo.problem_key).split('::')[1] : null;
  const v = String(ev ?? watch ?? '').trim();
  return v && v !== '—' && v !== 'an element' ? v.toLowerCase() : null;
};
function CropEvidence({ ws, todo }) {
  const [crop, setCrop] = React.useState(null);
  const wanted = Boolean(ws) && CROP_KEY.test(String(todo.problem_key ?? ''));
  React.useEffect(() => {
    setCrop(null);
    if (!wanted) return undefined;
    let live = true;
    connectCall(`/connect/todos/crop?ws=${encodeURIComponent(ws)}&id=${encodeURIComponent(todo.id)}`)
      .then((r) => { if (live && r.status === 200 && r.body?.image) setCrop(r.body); });
    return () => { live = false; };
  }, [ws, todo.id, wanted]);
  if (!crop) return null;
  // The picture must be of the thing the words name: a crop of another element is worse than none.
  const named = namedElement(todo);
  if (named && crop.label && String(crop.label).trim().toLowerCase() !== named) return null;
  const day = crop.photo_at ? dayLabel(siteDay(crop.photo_at)) : null;
  return (
    <Part head={W.evidence}>
      <Box component="img" src={crop.image} width={crop.width} height={crop.height}
        alt={`${crop.label ? `“${crop.label}”` : 'What people clicked'} on ${crop.path}${day ? `, page photo of ${day}` : ''}, marked where people clicked`}
        sx={{ display: 'block', maxWidth: '100%', height: 'auto', borderRadius: 1, border: `${LOOK_C.line} solid`, borderColor: 'divider' }} />
      {day ? <Box sx={{ mt: 0.5, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{W.cropCaption(day, crop.photo_before_clicks === true)}</Box> : null}
    </Part>
  );
}
CropEvidence.propTypes = { ws: PropTypes.string, todo: PropTypes.object.isRequired };

function TodoBody({ ws, todo, canMark, busy, hasAiApp, onGo, onMark, onAi, refused = null }) {
  const d = detailSections(todo, { howToFix: (id) => copyFor(id)?.howToFix ?? null, mayTasks: canMark });
  const to = showMe(todo, { mayTasks: canMark });
  return (
    <Box data-panel="todo" sx={{ display: 'grid', gap: 2, minWidth: 0, overflowWrap: 'anywhere' }}>
      <Box sx={{ fontSize: LOOK_C.type.small, color: 'text.secondary' }}>
        {[stateLine(todo), areaName(todo.area), todo.first_seen_at ? `first seen ${dayLabel(siteDay(todo.first_seen_at))}` : null].filter(Boolean).join(' · ')}
      </Box>
      {d.problem || d.problemLines?.length ? (
        <Part head={W.whatsWrong}>
          {d.problem}
          {(d.problemLines ?? []).map((line) => <Box key={line} sx={{ mt: 0.5 }}>{line}</Box>)}
        </Part>
      ) : null}
      {d.where.length ? (
        <Part head={W.where}>
          {/* QA-120: keyed by position too. Labels repeat (three errors all "In vendor.min.js"), and a duplicate key
              left one row behind in the next to-do's list when the drawer moved to another to-do in place. */}
          <Box component="ul" sx={{ m: 0, pl: 2 }}>{d.where.map((w, i) => <li key={`${i}:${w.label}`}>{`${w.label}: ${w.value}`}</li>)}</Box>
        </Part>
      ) : null}
      {d.change ? <Part head={W.theChange}>{d.change}</Part> : null}
      {d.check ? <Part head={W.howWeCheck}>{d.check}</Part> : null}
      <CropEvidence ws={ws} todo={todo} />
      {to ? (
        <Box>
          {to.page ? <Button variant="contained" onClick={onGo} sx={{ minHeight: LOOK_C.tap, maxWidth: '100%' }}>{to.label}</Button> : null}
          {to.hint ? <Box sx={{ mt: 0.75, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{to.hint}</Box> : null}
        </Box>
      ) : null}
      {refused ? <Box role="alert" sx={{ fontSize: LOOK_C.type.small }}>{refused}</Box> : null}
      {canMark && marksFor(todo.status).length > 0 && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {marksFor(todo.status).map((m) => (
            <Button key={m.mark} variant="text" disabled={busy !== null} onClick={() => onMark(m.mark)} sx={{ minHeight: LOOK_C.tap }}>
              {m.label}
            </Button>
          ))}
        </Box>
      )}
      {hasAiApp ? (
        <Box sx={{ borderTop: `${LOOK_C.line} solid`, borderColor: 'divider', pt: 1.5 }}>
          <Button variant="outlined" size="small" onClick={onAi}>{W.askAi}</Button>
          <Box sx={{ mt: 0.5, fontSize: LOOK_C.type.small, color: 'text.secondary' }}>{W.askAiHelp}</Box>
        </Box>
      ) : null}
    </Box>
  );
}
TodoBody.propTypes = {
  ws: PropTypes.string, todo: PropTypes.object.isRequired, canMark: PropTypes.bool, busy: PropTypes.string, hasAiApp: PropTypes.bool,
  onGo: PropTypes.func.isRequired, onMark: PropTypes.func.isRequired, onAi: PropTypes.func.isRequired, refused: PropTypes.string,
};

WhatToDo.propTypes = {
  ws: PropTypes.string,
  wsName: PropTypes.string,
  onNavigate: PropTypes.func.isRequired,
  sessions: PropTypes.number,
  params: PropTypes.object,
  canMark: PropTypes.bool,
};
