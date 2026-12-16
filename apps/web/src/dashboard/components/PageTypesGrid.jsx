import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Snackbar from '@mui/material/Snackbar';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import EmptyState from '../internals/components/EmptyState';
import { CONNECT_BASE } from '../internals/channels-logic';
import { connectCall } from '../internals/connect-call';
import { liveQueryClient } from '../internals/liveCache';
import { useLiveJson } from '../internals/useLiveJson';
import { seoAction } from '../seo/seoApi';
import { CantLoad, RowSkeleton } from './settings/SettingsRow';
import NeedsYouLane from './page-types/NeedsYouLane';
import TypeCards from './page-types/TypeCards';
import TypeTable from './page-types/TypeTable';
import SuggestedRules from './page-types/SuggestedRules';

// Its own chunk: only the Product pages and Category pages tables draw it (PT12).
const TopProducts = React.lazy(() => import('./page-types/TopProducts'));
// Its own chunk too: your site's type under the headline (PT27).
const SiteTypeLine = React.lazy(() => import('./page-types/SiteTypeLine'));
// PT25: what each form is for, below the cards — its own chunk, so the room's entry stays in budget.
const FormsSection = React.lazy(() => import('./page-types/FormsSection'));
const TOP_TYPES = ['product', 'category_listing'];
import {
  ALL_TYPES, CANT_LOAD, LOADING_LABEL, NEVER_READ_WHY, NO_RIGHT_TO_READ, PUT_BACK, READ_FAILED, READ_MY_SITE,
  READ_STARTED, ROOM_TITLE, TRY_AGAIN, UNDO_WORD, DISMISSED, appliedLine, dismissedLine, markedAs, markedAsName, setFailure, undoFailure,
} from '../internals/pageTypesCopy';
import { customIdOf, useCustomTypes } from '../internals/pageTypesCustom';
import { suggestionKey, suggestionsUrl, useHeldDismiss } from '../internals/pageTypesSuggestions';
import { SEE_FORMS, formsNeedYouLine } from '../internals/formPurposeCopy';
import { forgetAnswer, recordAnswer, usePageTypeAnswers } from '../internals/pageTypesAnswers';
import {
  TYPE_ORDER, applyAnswers, applyToRows, headlineOf, mayActOf, mayCrawlOf, stateOf,
} from '../internals/pageTypesPage';

/**
 * THE PAGE TYPES ROOM (Page types epic, slice PT8; UX research "Design C with B's queue as a lane on
 * top"), under Understand. What the site is made of, by type, and what it needs from the owner:
 *
 *   the headline   visit-weighted coverage with its denominator and window (apps/web/page-types-sql.mjs);
 *                  page counts when there were no visits; "Reading your site" mid-crawl, with no %;
 *   Needs you      pages that read two ways, most visited first, one click each; gone at zero;
 *   type cards     the types the site has; each opens its table in the room (`#/page-types?type=`),
 *                  where "Group by folder" (`&group=folder`) groups by the address's first segment.
 *
 * AN ANSWER IS SENT AT ONCE, AND UNDO TAKES IT BACK (POST /connect/page-types/set, then /undo with
 * the batch it returned) — unlike the Errors room, which holds its write for the toast's life, a page
 * type has an exact inverse. The row leaves the lane the moment it is pressed (pageTypesAnswers.js, so
 * the sidebar's badge moves too), and the room reads itself again once the server's short cache has
 * passed. A refused write puts the row back and says why.
 *
 * PT9: A CHANGE CAN BECOME YOUR RULE. When one page changed and its folder or template holds at least
 * two others, the set answers `suggest`, and the room asks "Are all pages under /services/ Service
 * pages?" under its heading (SimilarFlow: Show me → the preview → Apply). Applying is one change with
 * its own Undo; the pages it changed count as answered at once, like a single answer.
 *
 * PT10: SUGGESTED FOLDERS. Below the lane, the room offers "(Suggested) Pages under /collections/ are
 * Category pages" for a folder whose pages already agree (GET /connect/page-types/suggestions, any
 * member). Apply is the same as saying yes to the question; Dismiss is held for its toast's life
 * (pageTypesSuggestions.js), so its Undo means it was never sent.
 *
 * PT24: YOUR OWN PAGE TYPES. Each is a card of its own; its table is `#/page-types?type=custom:<id>`.
 * Every row's menu lists them under the built-in type each sits under (pageTypesCustom.js).
 */

/** The server keeps /page-types for 15 s (apps/web/server.mjs); a re-read after that has the change. */
const REREAD_MS = 16_000;
// The question after a change is fetched the first time there is one: most visits never ask it.
const SimilarFlow = React.lazy(() => import('./page-types/SimilarFlow'));
const UNDO_MS = 8_000;
const validType = (t) => (t === 'not_sorted' || TYPE_ORDER.includes(t) || customIdOf(t) ? t : null);

function RoomSkeleton() {
  return (
    <Box role="status" aria-busy="true" aria-label={LOADING_LABEL} sx={{ mt: 2 }}>
      <Skeleton variant="text" width="52%" height={28} />
      <Skeleton variant="text" width="30%" />
      <Skeleton variant="text" width={120} height={24} sx={{ mt: 3 }} />
      <RowSkeleton lines={4} />
      <Box sx={{ display: 'grid', gap: 1.5, mt: 3, gridTemplateColumns: { xs: '1fr', sm: 'repeat(auto-fill, minmax(260px, 1fr))' } }}>
        {[0, 1, 2].map((i) => <Skeleton key={i} variant="rounded" height={132} />)}
      </Box>
    </Box>
  );
}

/** The room's overview: the headline, then the lane, then the cards — or the state the site is in. */
export function RoomBody({
  data, team, rightsFailed, onRetryRights, onOpenType, onAnswer, onReadSite, readNote, onEmptied,
  ws = '', suggestions = [], onApplied, onDismiss, formsNeedYou = 0,
}) {
  const state = stateOf(data);
  const h = headlineOf(data);
  const mayAct = mayActOf(team);
  const laneShown = state !== 'never' && state !== 'sorting' && (data.lane?.length ?? 0) > 0;
  return (
    <>
      <Box data-headline={state} sx={{ mt: 2 }}>
        {state === 'never' ? (
          <EmptyState align="left">
            <Typography variant="subtitle1" component="p" sx={{ fontWeight: 700 }}>{h.text}</Typography>
            <Typography variant="body2" sx={{ mt: 0.5 }}>{NEVER_READ_WHY}</Typography>
            {mayCrawlOf(team) && onReadSite && (
              <Button variant="outlined" size="small" onClick={onReadSite} sx={{ mt: 1.5, minHeight: { xs: 44, sm: 0 } }}>{READ_MY_SITE}</Button>
            )}
          </EmptyState>
        ) : (
          <>
            <Typography variant="subtitle1" component="p" sx={{ fontWeight: 700, fontSize: { xs: 16, sm: 18 } }}>{h.text}</Typography>
            {/* The lane says how many need you; the headline says it only when the lane is not drawn. */}
            {h.sub && !laneShown && <Typography variant="body2" sx={{ mt: 0.25 }}>{h.sub}</Typography>}
          </>
        )}
        {h.caption && <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 0.5 }}>{h.caption}</Typography>}
        {readNote && <Typography variant="body2" role="status" sx={{ mt: 1 }}>{readNote}</Typography>}
        {state !== 'never' && ws && (
          <React.Suspense fallback={null}>
            <SiteTypeLine ws={ws} team={team} />
          </React.Suspense>
        )}
      </Box>
      {laneShown && (
        <NeedsYouLane
          rows={data.lane ?? []}
          total={data.counts?.needs_you ?? 0}
          mayAct={mayAct}
          rightsKnown={Boolean(team)}
          rightsFailed={Boolean(rightsFailed)}
          onRetryRights={onRetryRights}
          onAnswer={onAnswer}
          onEmptied={onEmptied}
          showVisits={data.views > 0}
        />
      )}
      {state !== 'never' && formsNeedYou > 0 && (
        // PT25: forms that need you live in the Forms section below the cards; this line points there.
        <Stack direction="row" useFlexGap data-forms-need-you sx={{ alignItems: 'baseline', columnGap: 1, flexWrap: 'wrap', mt: 2 }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>{formsNeedYouLine(formsNeedYou)}</Typography>
          <Button
            size="small"
            onClick={() => {
              const title = document.getElementById('pt-forms-title');
              title?.scrollIntoView?.({ block: 'start' });
              title?.focus({ preventScroll: true });
            }}
            sx={{ minHeight: { xs: 40, sm: 0 } }}
          >
            {SEE_FORMS}
          </Button>
        </Stack>
      )}
      {state === 'ready' && onApplied && onDismiss && (
        <SuggestedRules
          ws={ws}
          suggestions={suggestions}
          mayAct={mayAct}
          rightsKnown={Boolean(team)}
          onApplied={onApplied}
          onDismiss={onDismiss}
          onEmptied={onEmptied}
        />
      )}
      {state !== 'never' && <TypeCards data={data} onOpen={onOpenType} shares={state === 'ready'} />}
      {state !== 'never' && ws && (
        <React.Suspense fallback={null}>
          <FormsSection ws={ws} mayAct={mayAct} rightsKnown={Boolean(team)} />
        </React.Suspense>
      )}
    </>
  );
}

RoomBody.propTypes = {
  data: PropTypes.object.isRequired,
  onAnswer: PropTypes.func.isRequired,
  onApplied: PropTypes.func,
  onDismiss: PropTypes.func,
  onEmptied: PropTypes.func,
  formsNeedYou: PropTypes.number,
  onOpenType: PropTypes.func.isRequired,
  onReadSite: PropTypes.func,
  onRetryRights: PropTypes.func,
  readNote: PropTypes.string,
  rightsFailed: PropTypes.bool,
  suggestions: PropTypes.array,
  team: PropTypes.object,
  ws: PropTypes.string,
};

export default function PageTypesGrid({ ws, wsName, params, onNavigate }) {
  const type = validType(params?.type);
  const grouped = params?.group === 'folder';
  const { data: raw, error, retry } = useLiveJson(ws ? `/page-types?ws=${ws}` : null);
  const table = useLiveJson(ws && type ? `/page-types?ws=${ws}&type=${type}` : null);
  // The top list's own read (TopProducts asks the same URL; the cache answers both): which rows it leaves out.
  const topKind = type === 'product' ? 'product' : type === 'category_listing' ? 'category' : null;
  const top = useLiveJson(ws && topKind ? `/top-products?ws=${ws}&kind=${topKind}` : null);
  const uncounted = React.useMemo(() => new Set(top.data?.estimatedPaths ?? []), [top.data]);
  const { data: team, error: teamError, retry: teamRetry } = useLiveJson(ws ? `${CONNECT_BASE}/connect/team?ws=${ws}` : null);
  const suggested = useLiveJson(ws ? suggestionsUrl(ws) : null);
  // PT25: the Forms section's own read (the cache answers both): how many forms need you, for the pointer.
  const formsRead = useLiveJson(ws ? `${CONNECT_BASE}/connect/page-types/forms?ws=${ws}` : null);
  const formsNeedYou = (formsRead.data?.forms ?? []).filter((f) => f.status === 'needs_you').length;
  const answers = usePageTypeAnswers(ws);
  const data = applyAnswers(raw, answers);
  const custom = useCustomTypes(ws);
  // The table of one of your own types: its card's figures, else the list's (a type with no pages yet).
  const openCustomId = customIdOf(type);
  const openCustom = openCustomId
    ? data?.customTypes?.find((c) => c.id === openCustomId) ?? custom.find((c) => c.id === openCustomId) ?? null
    : null;
  const [toast, setToast] = React.useState(null); // { message, undo?: { batchId, paths }, key }
  const [suggest, setSuggest] = React.useState(null); // PT9: the question after a change, or null
  const [taken, setTaken] = React.useState(() => new Set()); // PT10: suggestions applied here, until Undo
  const [readNote, setReadNote] = React.useState(null);
  const headingRef = React.useRef(null);
  const toastNow = React.useRef(null);
  toastNow.current = toast;
  // "Dismissed." while held; once the server has it, what it means — unless another toast took its place.
  const held = useHeldDismiss(ws, {
    // A send under way (a hidden tab, the page going away): "Dismissed." stays, its Undo goes.
    onSending: (s) => setToast((t) => (t?.dismissing === suggestionKey(s) ? { ...t, undo: null } : t)),
    onSent: (s) => {
      suggested.retry();
      const t = toastNow.current;
      if (!t || t.dismissing === suggestionKey(s)) {
        setToast({ message: dismissedLine(s), key: Date.now() });
      }
    },
    onFailed: (message) => setToast({ message, key: Date.now() }),
  });
  // A new toast replaces the one whose Undo could take a dismissal back: send it first.
  const show = (t) => { held.flush(); setToast(t); };
  const reread = React.useRef(null);
  // The pages a rule just took (PT9), forgotten once a read newer than the server's cache lands.
  const ruleAnswers = React.useRef(null);
  React.useEffect(() => {
    const r = ruleAnswers.current;
    if (!r || !raw || raw === r.raw || Date.now() - r.at < REREAD_MS) return;
    for (const path of r.paths) forgetAnswer(ws, path);
    ruleAnswers.current = null;
  }, [raw, ws]);

  React.useEffect(() => () => clearTimeout(reread.current), []);
  React.useEffect(() => { setToast(null); setReadNote(null); setSuggest(null); }, [ws]);
  // Opening a card or going back moves focus to what is now on screen.
  // Back from a table: focus returns to the room's heading. Into one: the table takes it (focusTitle).
  const [opened, setOpened] = React.useState(false);
  const first = React.useRef(true);
  React.useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!type) headingRef.current?.focus();
  }, [type]);

  // A link into the lane (`#/page-types?lane=needs_you`, e.g. from What to do) lands on it once it is drawn.
  const wantsLane = params?.lane === 'needs_you' && !type;
  const laneShown = Boolean(data?.lane?.length);
  React.useEffect(() => {
    if (!wantsLane || !laneShown) return;
    const title = document.getElementById('pt-lane-title');
    title?.scrollIntoView?.({ block: 'start' });
    title?.focus({ preventScroll: true });
  }, [wantsLane, laneShown]);

  const readAgain = () => {
    clearTimeout(reread.current);
    reread.current = setTimeout(() => {
      liveQueryClient.invalidateQueries({ predicate: (q) => String(q.queryKey?.[2] ?? '').startsWith('/page-types') });
    }, REREAD_MS);
  };

  const you = team?.you;
  const set = async (row, to, how = {}) => {
    // PT24: one of your own types (how.custom), or none.
    const c = how.custom ?? null;
    recordAnswer(ws, row.path, {
      type: to, visits: row.visits ?? 0, candidates: row.candidates ?? null,
      setBy: you?.role === 'owner' ? 'you' : 'teammate', setByUser: you?.user_id ?? null,
      customType: c ? { id: c.id, name: c.name } : null,
    });
    const res = await connectCall('/connect/page-types/set', {
      method: 'POST', body: { ws, paths: [row.path], type: to, ...(c ? { custom_type_id: c.id } : {}) },
    });
    if (res.status !== 200 || !res.body?.batch_id) {
      forgetAnswer(ws, row.path);
      show({ message: setFailure(res), key: Date.now() });
      return;
    }
    // Nothing changed (it already was that type, or the page is not held): no "is now", nothing to undo.
    if (!res.body.changed?.length) {
      if (res.body.missing?.length) forgetAnswer(ws, row.path);
      readAgain();
      return;
    }
    // Pressed from the keyboard: the toast waits, so its Undo can be reached however long that takes.
    show({ message: c ? markedAsName(row.path, c.name) : markedAs(row.path, to), undo: { batchId: res.body.batch_id, paths: [row.path] }, keyboard: Boolean(how.keyboard), key: Date.now() });
    setSuggest(res.body.suggest ?? null);
    readAgain();
  };
  // PT9: the owner said yes to "Are all pages …?": its pages count as answered — the cards move at once
  // (each page carries what it was) — until a read that is newer than the server's cache has them.
  const applied = ({ batchId, changed, changes = [], suggest: s }) => {
    const was = new Map(changes.map((c) => [c.path, { status: c.from_status, type: c.from_type }]));
    for (const path of changed) {
      recordAnswer(ws, path, {
        type: s.type, visits: 0, candidates: null, setBy: 'your_rule', setByUser: null, rule: true, from: was.get(path) ?? null,
        customType: s.customType ?? null,
      });
    }
    ruleAnswers.current = { paths: changed, at: Date.now(), raw };
    setSuggest(null);
    // Applied from a suggestion: it leaves the list at once (the next read no longer has it).
    const key = s.pages != null ? suggestionKey(s) : null;
    if (key) setTaken((t) => new Set(t).add(key));
    show({ message: appliedLine(s, changed.length), undo: { batchId, paths: changed, taken: key }, keyboard: true, key: Date.now() });
    // From a suggestion, its list moves focus to the next row (SuggestedRules), once.
    if (!key) headingRef.current?.focus();
    suggested.retry();
    readAgain();
  };
  // PT10: hidden at once, sent when its toast closes; Undo drops it unsent.
  const dismiss = (s, how = {}) => {
    held.hold(s);
    setToast({ message: DISMISSED, undo: { dismissed: s }, dismissing: suggestionKey(s), keyboard: Boolean(how.keyboard), key: Date.now() });
  };
  const undo = async () => {
    const u = toast?.undo;
    if (u?.dismissed) {
      held.undo();
      setToast(null);
      return;
    }
    setToast(null);
    if (!u) return;
    const res = await connectCall('/connect/page-types/undo', { method: 'POST', body: { ws, batch_id: u.batchId } });
    if (res.status === 200) {
      for (const path of u.paths) forgetAnswer(ws, path);
      setSuggest(null);
      if (u.taken) setTaken((t) => { const next = new Set(t); next.delete(u.taken); return next; });
      suggested.retry();
    }
    show({ message: res.status === 200 ? PUT_BACK : undoFailure(res), key: Date.now() });
    readAgain();
  };
  const readSite = async () => {
    setReadNote(null);
    const r = await seoAction('run-audit', ws, {});
    const started = r.status >= 200 && r.status < 300 && r.body?.status === 'started';
    setReadNote(started ? READ_STARTED : r.status === 403 ? NO_RIGHT_TO_READ : READ_FAILED);
    if (started) retry();
  };
  const go = (p) => onNavigate('page-types', p);
  // The top list's "N Estimated pages aren't counted" line: to the type's own pages, where each is confirmed.
  const showPages = () => {
    const pages = document.getElementById('pt-table-pages');
    pages?.scrollIntoView?.({ block: 'start' });
    pages?.focus({ preventScroll: true });
  };

  let body;
  if (!data && !error) body = <RoomSkeleton />;
  else if (!data) {
    body = (
      <Box sx={{ mt: 2 }}>
        <CantLoad>{CANT_LOAD}</CantLoad>
        <Button size="small" variant="outlined" onClick={retry} sx={{ mt: 1.5, minHeight: { xs: 44, sm: 0 } }}>{TRY_AGAIN}</Button>
      </Box>
    );
  } else if (openCustomId && !openCustom) {
    // A type of yours that was retired, or another site's: back to every type.
    body = <Box sx={{ mt: 2 }}><Button size="small" variant="outlined" onClick={() => go({})} sx={{ minHeight: { xs: 44, sm: 0 } }}>{ALL_TYPES}</Button></Box>;
  } else if (type) {
    body = table.data ? (
      <TypeTable
        type={openCustom ? openCustom.parent : type}
        customType={openCustom}
        custom={custom}
        rows={applyToRows(table.data.rows ?? [], answers)}
        total={table.data.rowsTotal ?? 0}
        showVisits={data.views > 0}
        mayAct={mayActOf(team)}
        team={team}
        grouped={grouped}
        onGroup={(on) => go(on ? { type, group: 'folder' } : { type })}
        onSet={set}
        pages={openCustom ? openCustom.pages ?? 0 : type === 'not_sorted' ? data.notSorted?.pages : data.types?.find((t) => t.type === type)?.pages ?? 0}
        needsYou={openCustom || type === 'not_sorted' ? 0 : data.types?.find((t) => t.type === type)?.needsYou ?? 0}
        onBack={() => go({})}
        focusTitle={opened}
        uncounted={uncounted}
        top={TOP_TYPES.includes(type) && !openCustom ? (
          <React.Suspense fallback={<Skeleton variant="rounded" height={160} sx={{ mt: 2 }} />}>
            <TopProducts ws={ws} type={type} onNavigate={onNavigate} onShowPages={showPages} />
          </React.Suspense>
        ) : null}
      />
    ) : table.error ? (
      <Box sx={{ mt: 2 }}>
        <CantLoad>{CANT_LOAD}</CantLoad>
        <Button size="small" variant="outlined" onClick={table.retry} sx={{ mt: 1.5, minHeight: { xs: 44, sm: 0 } }}>{TRY_AGAIN}</Button>
      </Box>
    ) : (
      <Box role="status" aria-busy="true" aria-label={LOADING_LABEL} sx={{ mt: 2 }}><RowSkeleton lines={6} /></Box>
    );
  } else {
    body = (
      <RoomBody
        data={data}
        team={team}
        rightsFailed={Boolean(teamError)}
        onRetryRights={teamRetry}
        onOpenType={(t) => { setOpened(true); go({ type: t }); }}
        onAnswer={set}
        onReadSite={readSite}
        readNote={readNote}
        onEmptied={() => headingRef.current?.focus()}
        ws={ws}
        suggestions={(suggested.data?.suggestions ?? []).filter((x) => !held.hidden.has(suggestionKey(x)) && !taken.has(suggestionKey(x)))}
        onApplied={applied}
        onDismiss={dismiss}
        formsNeedYou={formsNeedYou}
      />
    );
  }

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" ref={headingRef} tabIndex={-1} sx={{ mb: 0.5 }}>
        {ROOM_TITLE} — {wsName}
      </Typography>
      {ws && suggest && (
        <React.Suspense fallback={null}>
          <SimilarFlow ws={ws} suggest={suggest} onApplied={applied} onDismiss={() => setSuggest(null)} />
        </React.Suspense>
      )}
      {body}
      <Snackbar
        key={toast?.key}
        open={Boolean(toast)}
        autoHideDuration={toast?.keyboard ? null : UNDO_MS}
        onClose={(_e, reason) => { if (reason !== 'clickaway') { setToast(null); held.flush(); } }}
        message={toast?.message}
        action={toast?.undo ? (
          // The theme greys a colour="inherit" button (1.8:1 on the toast, measured): this room's Undo takes
          // the toast's own text colour, so it reads at the message's contrast. Local, not a theme change.
          <Button size="small" color="inherit" onClick={undo} sx={{ color: 'inherit', fontWeight: 700, textDecoration: 'underline' }}>{UNDO_WORD}</Button>
        ) : null}
      />
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

PageTypesGrid.propTypes = {
  onNavigate: PropTypes.func.isRequired,
  params: PropTypes.object,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
