// WHAT TO DO, the room's decisions (CVL-388 S9). Pure: no fetch, no JSX. The list itself is the
// to-do engine's (packages/db/src/todos-read.ts, read through /connect/todos); this says how a row
// reads, which buttons a to-do offers, and where "Show me" goes. Pinned by tests/what-to-do-room.test.ts and
// tests/todo-show-me-s9-1.test.ts.
import { CRAWL_CHECK, WEEKLY_CHECK, doFor } from '../../../../../packages/db/src/todo-do';
import { SHELL, SOURCES, TODO_GROUPS, TODO_WORDS as W } from '../../../../../packages/db/src/owner-words';
import { errorWhere } from '../../../../../packages/db/src/error-name';
import { siteClock, siteDay } from './reportZone';
import { rateText } from '../../../../../packages/db/src/rate-text';

export const TABS = [
  { key: 'to_do', label: W.toDo },
  { key: 'good_news', label: W.goodNews },
  { key: 'fixed', label: W.fixed },
  { key: 'hidden', label: W.hidden },
];
export const tabOf = (v) => (TABS.some((t) => t.key === v) ? v : 'to_do');
/** QA-028: the tab a to-do sits in, by its status and tag (todos-read.ts WHERE), so a link to any to-do can open it. */
export const tabOfTodo = (t) => (t.status === 'later' || t.status === 'not_a_problem' ? 'hidden'
  : t.status === 'fix_claimed' || t.status === 'confirmed_fixed' ? 'fixed'
  : t.tag === 'good' ? 'good_news' : 'to_do');

/** The state a row says, where the tab alone does not (Fixed and Hidden hold two each). */
export function stateLine(todo) {
  switch (todo.status) {
    case 'came_back': return W.cameBack;
    case 'fix_claimed': return W.fixChecking;
    case 'confirmed_fixed': return W.confirmedFixed;
    case 'not_a_problem': return W.notAProblem;
    case 'later': return todo.snooze_until ? `${W.later} · until ${String(todo.snooze_until).slice(0, 10)}` : W.later;
    default: return null;
  }
}

/** The owner's marks a to-do offers, in button order. Confirmed fixed and Came back are never a press. */
export function marksFor(status) {
  if (status === 'to_do' || status === 'came_back') {
    return [
      { mark: 'fix_claimed', label: W.fixClaimed },
      { mark: 'later', label: W.later },
      { mark: 'not_a_problem', label: W.notAProblem },
    ];
  }
  if (status === 'later' || status === 'not_a_problem' || status === 'fix_claimed') return [{ mark: 'to_do', label: W.backToDo }];
  return [];
}

// ── "Show me" (CVL-388 S9-1, S9-4) ───────────────────────────────────────────────────────────────
// Each to-do lands on the screen that shows THAT item, with it open, and its button says where it goes.
// Where no screen can open the one item, "Open <room>" says what on that screen to look at — a line that is
// really there (QA-027) — or, where nothing elsewhere shows more than the panel does, there is no button.
const ROOM_WORDS = {
  seo: 'SEO', errors: 'Errors', health: 'Site health', friction: 'Stuck spots', funnels: 'Funnels', paths: 'Traffic › Pages',
  analytics: 'Traffic', install: 'Install', heatmaps: 'Heatmaps', sessions: 'Recordings', replays: 'Recordings', home: 'Home',
};
// An insight's surface → the room it lives in (rules-acquisition files Traffic's findings under 'channels').
const SURFACE_ROOM = { channels: 'analytics' };
const roomOf = (area) => (ROOM_WORDS[area] ? area : ROOM_WORDS[SURFACE_ROOM[area]] ? SURFACE_ROOM[area] : null);
// The SEO room's current form for Site audit › Issues (room/nav.js roomViewOf), not the old area/view pair.
const CRAWL = { view: 'audit', tab: 'issues' };
const WATCH_EVENT = { rage_clicks: 'rageclick', dead_clicks: 'dead_click' };
const WATCH_ROOM = { page_slow: 'health', tag_quiet: 'install', bot_storm: 'analytics' };
// Rooms with no item view for one page: a page finding there opens that page's visits instead.
const NO_ITEM_VIEW = ['funnels', 'friction', 'health', 'analytics', 'home'];

// The panel's evidence button says where it goes (the row's own button is "Show me", which opens the panel).
const SEE = { seo: W.seeSiteAudit, errors: W.seeError, heatmaps: W.seeHeatmap, sessions: W.watchVisits, replays: W.watchRecording };
const exact = (page, params, label = SEE[page] ?? SHELL.showMe) => ({ page, params, exact: true, label, hint: null });
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
// A finding's window as a link's `range`: two days, in order; anything else and the link keeps the picked dates.
const rangeOf = (w) => (w && DAY_RE.test(w.from) && DAY_RE.test(w.to) && w.from <= w.to ? { range: { from: w.from, to: w.to } } : {});

/** The route fields a Show me link sets (formatRoute / Dashboard's navigate): its page and params, and its dates when it
 *  carries them. */
export const linkRoute = (to) => ({ page: to.page, params: to.params, ...(to.range ? { rangeKey: 'custom', fromIso: to.range.from, toIso: to.range.to } : {}) });
const roomOnly = (page, hint, params = {}) => ({
  page, params, exact: false, label: `Open ${ROOM_WORDS[page]}`,
  hint: hint ?? `${ROOM_WORDS[page]} shows this area; it cannot open this one item yet.`,
});
// What the room shows of a finding it cannot open one by one — each line names something on that screen.
const LOOK = {
  'acq:unattributed': () => roomOnly('analytics', `In Traffic, the “${SOURCES.unknown.label}” row is these visits.`),
  'errors:browser-noise': () => roomOnly('errors', 'In Errors, the “Set aside” tab lists them.'),
  'behavior:scroll': () => roomOnly('heatmaps', 'In Heatmaps, pick a page: it opens on how far down visits got.'),
  // QA-114 (owner, phone): the visits that hit an error, the newest one open, on a phone as on a computer.
  'sessions:crashed': () => exact('sessions', { view: 'error', open: 'first' }),
};
// QA-114: a page finding of these kinds opens that page's visits filtered to the problem, the newest one open.
const PAGE_VIEW = { 'friction:dead': 'deadOrRage', 'friction:rage': 'deadOrRage' };
// The evidence row by its name (a regex: these are the engine's keys, not words an owner reads).
const evidence = (f, re) => (f?.evidence ?? []).find((e) => re.test(String(e?.name ?? '')))?.value ?? null;
const ERROR_REF = /^CVL-E[0-9a-f]{8}$/i;
// An error's own page needs the `tasks` right (error-brief-routes); a seat without it is told so, not sent to a refusal.
const errorPage = (issue, mayTasks) => (mayTasks ? exact('errors', { issue })
  : { page: null, params: {}, exact: false, label: null, hint: 'Only the site’s owner, or someone they let manage to-dos, can open an error’s details.' });

/**
 * Where a to-do's evidence button goes: `{ page, params, exact, label, hint }`; `page` null = the hint only
 * (the seat cannot open it); null = nothing elsewhere shows more than the panel (an owner's own to-do).
 */
export function showMe(todo, { mayTasks = true } = {}) {
  const key = String(todo.problem_key ?? '');
  // CVL-388 What to do rework: the site's errors are one to-do, which opens Errors with all of them.
  if (key === 'errors:site') return exact('errors', {}, W.seeErrors);
  if (key.startsWith('error:')) return errorPage(key.slice('error:'.length), mayTasks);
  if (key.startsWith('watch:')) return watchLink(key, mayTasks, todo);
  if (key.startsWith('board:')) return null;
  if (key.startsWith('insight:')) {
    const to = insightLink(key.slice('insight:'.length), todo.finding ?? null, mayTasks);
    if (to !== undefined) return to;
  }
  const room = roomOf(todo.finding?.surface) ?? roomOf(todo.area) ?? 'home';
  return roomOnly(room);
}

function watchLink(key, mayTasks, todo) {
  const [, kind, ...rest] = key.split(':');
  const subject = rest.join(':');
  const path = subject.split('::')[0];
  if (WATCH_EVENT[kind] && path && path !== '*') return exact('sessions', { path, event: WATCH_EVENT[kind] });
  // CVL-388 name-the-fix (QA-120): Site health opens on the slow page itself, not "this area".
  if (kind === 'page_slow' && path && path.startsWith('/')) return exact('health', { path });
  if (kind === 'checkout_drop') return exact('funnels', { steps: 'add_to_cart>checkout_start' }, W.seeStep);
  if (kind === 'form_abandon') return exact('sessions', { event: 'form_abandon' });
  if (kind === 'new_error_group' && subject) return errorPage(subject, mayTasks);
  // QA-125: a file that failed to load opens its own error (todos-read resource_issue); one not filed as an error yet
  // opens the visits a file failed in.
  if (kind === 'resource_broken') return todo?.resource_issue ? errorPage(todo.resource_issue, mayTasks) : exact('sessions', { event: 'resource_error' });
  if (kind === 'tag_quiet') return roomOnly('install', 'Install shows whether the tag is on your site.');
  return roomOnly(WATCH_ROOM[kind] ?? 'home');
}

// CVL-521 (c): a page's Page detail, on the dates the insight measured, not the ones picked.
const seePage = (page, f) => ({ ...exact('analytics', { tab: 'pages', page }, W.seePage), ...rangeOf(f?.window) });

// By the insight's stable key, which the to-do keeps even when its finding is gone; undefined = not known here.
function insightLink(sk, f, mayTasks) {
  if (sk.startsWith('seo:defect:')) return exact('seo', { ...CRAWL, focus: sk.slice('seo:defect:'.length) });
  if (sk === 'seo:crawl:more') {
    const ids = evidence(f, /^Problem ids$/);
    return exact('seo', { ...CRAWL, ...(ids ? { only: String(ids) } : {}) }, W.seeThemSiteAudit);
  }
  if (sk.startsWith('seo:crawl')) return exact('seo', { ...CRAWL });
  if (sk === 'seo:no-structured-data') return exact('seo', { ...CRAWL, focus: 'missing-structured-data' });
  if (sk.startsWith('ecom:step:')) return exact('funnels', { steps: sk.slice('ecom:step:'.length).replace('->', '>') }, W.seeStep);
  if (sk === 'form:abandon') return exact('sessions', { event: 'form_abandon' });
  // S14: results stopped being recorded — the visits that took the step since are the evidence (the Do names the fix).
  if (sk.startsWith('health:results-stopped:')) {
    const step = String(evidence(f, /^Step$/) ?? '');
    return /^[a-z_]+$/.test(step) ? exact('sessions', { event: step }) : roomOnly('sessions');
  }
  if (sk.startsWith('paths:exit:')) {
    const page = sk.slice('paths:exit:'.length);
    // CVL-388 S15b: Journeys is Traffic › Pages; one page opens its Page detail there.
    return page.startsWith('/') ? seePage(page, f) : exact('analytics', { tab: 'pages' }, W.seeEnds);
  }
  // CVL-521 (c): one source's visits landing on a page: the finding is about that page (cro:source-landing:<source>:<path>).
  if (sk.startsWith('cro:source-landing:') && sk.includes(':/')) return seePage(sk.slice(sk.indexOf(':/') + 1), f);
  if (sk.startsWith('acq:source-win:')) {
    const source = sk.slice('acq:source-win:'.length);
    return roomOnly('analytics', `In Traffic › Sources, look for “${source}”.`, { tab: 'sources' });
  }
  // Third-party ad tags failing: the panel's evidence (which hosts, how often) is all there is to see.
  if (sk === 'health:ad-blocked') return null;
  // CVL-388 (owner bug): "nothing people follow is a way to act" is an absence, so the map opens on the device the
  // finding names with the page's ways to act outlined and their clicks said (ClickMap `actions`).
  if (sk.startsWith('cro:cold-cta:') && f?.subject) {
    const dev = String(evidence(f, /^Device with the most of it$/) ?? '');
    return exact('heatmaps', { path: f.subject, show: 'actions', ...(dev === 'mobile' || dev === 'desktop' ? { device: dev } : {}) });
  }
  if (f?.surface === 'heatmaps' && f.subject_kind === 'page' && f.subject) return exact('heatmaps', { path: f.subject });
  const look = Object.keys(LOOK).find((k) => sk === k || sk.startsWith(`${k}-`) || sk.startsWith(`${k}:`));
  if (look) return LOOK[look]();
  if (!f) return undefined;
  const ref = evidence(f, /^Reference$/);
  if (f.surface === 'errors' && ref && ERROR_REF.test(String(ref))) return errorPage(String(ref), mayTasks);
  const recording = evidence(f, /^Session 1$/);
  if (f.surface === 'replays' && recording) {
    // CVL-399: distinct visits — one stored twice (Session 1 = Session 2) is one recording.
    const many = new Set((f.evidence ?? []).filter((e) => /^Session \d+$/.test(String(e?.name ?? ''))).map((e) => String(e.value))).size > 1;
    return exact('replays', { session: String(recording), finding: sk }, many ? W.watchRecordings : W.watchRecording);
  }
  if (f.subject_kind === 'page' && typeof f.subject === 'string' && f.subject.startsWith('/') && NO_ITEM_VIEW.includes(roomOf(f.surface))) {
    const view = Object.entries(PAGE_VIEW).find(([k]) => sk.startsWith(`${k}:`))?.[1];
    return exact('sessions', { path: f.subject, ...(view ? { view } : {}), open: 'first' });
  }
  // pp1006 QA-078: Errors lists an error by its message, never by the to-do's title; no message, no hint.
  const message = f.surface === 'errors' ? evidence(f, /^Message$/) : null;
  if (message) return roomOnly('errors', `In Errors, look for “${message}”.`);
  return undefined;
}

// ── The to-do in plain words (S9-1) ──────────────────────────────────────────────────────────────
// What is wrong (the finding's own sentence), where (its evidence rows), the one change (the finding's
// fix, or the reviewed SEO copy table's how-to-fix), and how we will check (the producer's cadence).
// A field the to-do does not have is null: the room says less, never filler. S11 adds its contract fields here.
// CVL-388 name-the-fix: true to syncTodos — a to-do its check no longer finds goes to Fixed only after "I fixed it".
const CHECK = {
  crawl: CRAWL_CHECK,
  weekly: WEEKLY_CHECK,
  live: 'We check every few minutes. When this stops, it leaves your list (under Fixed, if you pressed “I fixed it”).',
  own: 'This is your own to-do: it moves to Fixed when you mark it.',
};
const shown = (v) => (v == null ? '' : typeof v === 'number' ? v.toLocaleString('en-US') : String(v));

/** @param {any} todo @param {{ howToFix?: (id: string) => (string | null), mayTasks?: boolean }} [opts] */
export function detailSections(todo, opts) {
  const s = baseSections(todo, opts);
  return { ...s, check: withRecord(s.check, todo) };
}

function baseSections(todo, { howToFix = () => null, mayTasks = true } = {}) {
  const key = String(todo.problem_key ?? '');
  const f = todo.finding ?? null;
  // CVL-388 name-the-fix: an error or a live alert has no finding; its change and check are the server's (todo-do.ts,
  // the same words cvl_todo_detail answers), with this read's own as the fallback.
  const named = todo.do ?? doFor(todo);
  if (key === 'errors:site') return withDo(errorsSections(todo.errors ?? [], mayTasks), named, mayTasks);
  if (key.startsWith('error:')) return withDo(errorSections(todo.error, mayTasks), named, mayTasks);
  if (key.startsWith('watch:')) return withDo(watchSections(key), named, true);
  if (key.startsWith('board:')) return { problem: null, where: [], change: null, check: CHECK.own };
  const crawl = f?.rule_id?.startsWith('seo.crawl');
  const where = (f?.evidence ?? [])
    .filter((e) => e && e.name && e.value != null && !/^(Reference|Session \d+)$/.test(e.name))
    .slice(0, 6)
    .map((e) => ({ label: String(e.name), value: shown(e.value) }));
  // CVL-388 S11: the insight contract fills What's wrong (lever, rate with counts, comparison, stake, early
  // signal) and its Do line is The change.
  const c = f?.contract ?? null;
  return {
    problem: f?.body || null,
    problemLines: contractLines(c, { withDo: false }),
    where,
    change: c?.do || f?.fix || (crawl ? howToFix(String(f.subject)) : null) || null,
    // name-the-fix PR 2: the prediction the finding stored, as the owner's sentence (check-line.ts).
    check: f ? named?.check ?? (crawl ? CHECK.crawl : CHECK.weekly) : null,
  };
}

/** The named change and check over a section's own; a seat that cannot act keeps its "ask the owner" line. */
function withDo(sec, named, mayTasks) {
  if (!named) return sec;
  return { ...sec, change: mayTasks ? named.change : sec.change, check: named.check };
}

// CVL-388 S13a: the check record (packages/db/src/todos-check.ts) after the plain sentence — when the check last
// ran and what it found, or that it didn't run; what Confirmed fixed and Came back rest on; when it runs next. In
// the site's own time (S7 time rule: no zone suffix).
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayOf = (at) => { const d = siteDay(at); return `${MON[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`; };
const when = (at) => `${dayOf(at)}, ${siteClock(at)}`;
function withRecord(sentence, todo) {
  const c = todo?.check;
  if (!sentence || !c) return sentence;
  const lines = [sentence];
  if (todo.status === 'confirmed_fixed' && c.confirmed_fixed_at) {
    lines.push(`${W.confirmedFixed} ${when(c.confirmed_fixed_at)}: ${W.confirmedNote}.`);
    const w = workedLine(c);
    if (w) lines.push(w);
  }
  else if (todo.status === 'came_back' && c.came_back_at) lines.push(`${W.cameBack} ${when(c.came_back_at)}: ${W.cameBackNote}.`);
  else if (todo.status === 'fix_claimed') lines.push(c.method === 'crawl' ? W.crawlClaimedNote : W.fixClaimedNote);
  if (c.delayed && c.last_failed_at) lines.push(`${W.checkDidntRun} (${when(c.last_failed_at)}). ${W.tryAgain}`);
  else if (c.last_run_at && c.found && !['confirmed_fixed', 'came_back'].includes(todo.status)) {
    lines.push(`${W.lastChecked} ${when(c.last_run_at)}: ${c.found === 'still_there' ? W.stillThere : W.notFound}.`);
  }
  if (c.next_run_at) lines.push(`${W.nextCheck}: ${when(c.next_run_at)}.`);
  return lines.join(' ');
}

// CVL-388 S13b: Worked, after Confirmed fixed (packages/db/src/todos-worked.ts): the rate before and after with its
// counts, as rose or fell, never "the fix caused it"; too few visits says so; while the 28 days run, when it is read.
const STATE = { worked: 'worked', no_change: 'noClearChange', worse: 'gotWorse' };
export function workedLine(c) {
  const w = c?.worked;
  if (!w) return c?.worked_from ? `${W.worked}: ${W.workedOn} ${when(c.worked_from)}.` : null;
  if (!STATE[w.state]) return `${W.tooFewToTell}.`;
  const side = (x) => `${pct(x.rate)} (${x.results.toLocaleString('en-US')} of ${x.visits.toLocaleString('en-US')})`;
  const moved = w.after.rate >= w.before.rate ? W.rateRose : W.rateFell;
  return `${W[STATE[w.state]]}: ${moved} ${side(w.before)} to ${side(w.after)} ${W.afterTheFix}. ${W.workedNotATest}`;
}

// S9-4 (owner's eyes: a to-do without a finding showed only "How we'll check"). An error says what the
// visitor's browser reported, as evidence; an alert says its page and the one thing to do first.
function errorSections(e, mayTasks = true) {
  const where = e ? [
    { label: 'The error says', value: String(e.message) },
    ...(e.culprit ? [{ label: 'In the code', value: String(e.culprit) }] : []),
    { label: 'First seen', value: String(e.first_seen).slice(0, 10) },
  ] : [];
  return {
    problem: e ? `Visitors' browsers reported this error ${e.count === 1 ? 'once' : `${shown(e.count)} times`}.` : null,
    where,
    // A seat that cannot open the error is told who can, not to open it (#1013 PRE-PASS).
    change: mayTasks ? 'Open the error to see the pages it happens on and what the visitor did just before, then send that to whoever builds your site.'
      : 'Ask the site’s owner to open the error and send it to whoever builds the site.',
    check: CHECK.live,
  };
}
/** The one error to-do: the site's own errors, the three hit most often named with where they happen. */
function errorsSections(top, mayTasks = true) {
  return {
    problem: top.length ? `These come from your site’s own code. The ${top.length === 1 ? 'one' : `${top.length}`} hit most often:` : null,
    where: top.map((e) => ({
      label: errorWhere(e.culprit) ? `In ${errorWhere(e.culprit)}` : 'In your site’s code',
      value: `${String(e.message)} — ${e.count === 1 ? 'once' : `${shown(e.count)} times`}`,
    })),
    change: mayTasks ? 'Open Errors and start with the top one: send its page and what the visitor did just before to whoever builds your site.'
      : 'Ask the site’s owner to open Errors and send the top one to whoever builds the site.',
    check: CHECK.live,
  };
}
function watchSections(key) {
  const [, , ...rest] = key.split(':');
  const [path, element] = rest.join(':').split('::');
  const where = [];
  if (path && path.startsWith('/')) where.push({ label: 'Page', value: path });
  if (element && element !== 'an element') where.push({ label: 'Clicked', value: element });
  return { problem: null, where, change: null, check: CHECK.live };
}

/**
 * "Do it with your AI": what to paste into an assistant connected to Convertlyft (cvl_todo_detail). The owner
 * reads it as they paste (QA-052), so the request is in words; the id and the tool names sit on their own
 * line for the assistant.
 */
export function aiPrompt(todo, siteName) {
  return [
    `Using Convertlyft for ${siteName || 'my site'}, help me with my to-do “${todo.title ?? 'this to-do'}”.`,
    'Read what found it, then tell me the one change to make and how to check it worked. When I say it is done, mark it fixed.',
    '',
    `(For the assistant: to-do ${todo.id}. Read it with cvl_todo_detail; mark it with cvl_todo_mark, mark fix_claimed.)`,
  ].join('\n');
}

/** The note above the list when a check did not run: the list is what it last knew. */
/** IR-2: Found on Google shows a few at a time (todos-read GOOGLE_OPEN_CAP); the rest are said, never silently dropped. */
export function waitingLine(list) {
  const n = Number(list?.waiting?.google ?? 0);
  if (list?.tab !== 'to_do' || !(n > 0)) return null;
  return n === 1
    ? `${TODO_GROUPS.google}: 1 more ${W.waitingTurn}. It shows here as the ones above are done.`
    : `${TODO_GROUPS.google}: ${n} more ${W.waitingTurn.replace('its', 'their')}. They show here as the ones above are done.`;
}

export function delayedLine(list) {
  if (!list?.checks_delayed) return null;
  // CVL-921 S7: the weekly check is overdue (todos-read.ts weekly_overdue): a run that skipped the site failed nothing.
  if (list.weekly_overdue) {
    return list.last_checked_at
      ? `${W.checksDelayed}: last checked on ${dayOf(list.last_checked_at)}. The weekly check has not run since, so this list shows what it knew then.`
      : `${W.checksDelayed}: the weekly check has not run on this site yet.`;
  }
  return `${W.checksDelayed}: the last check did not run, so this list shows what it last knew.`;
}

/** CVL-921 S7: the day the weekly check last ran, in the site's own time. Null before the first one, and when delayedLine says the day itself. */
export function lastCheckedLine(list) {
  if (!list?.last_checked_at || list.weekly_overdue) return null;
  return `${W.lastChecked} on ${dayOf(list.last_checked_at)}.`;
}

/** A screen's sentence as an owner's own to-do's title (POST /connect/todos/add takes at most 300 characters
 *  once its whitespace is folded): a longer one ends at the last whole word that fits, with "…". */
export const TODO_TITLE_MAX = 300;
export function todoTitle(text) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (t.length <= TODO_TITLE_MAX) return t;
  const cut = t.slice(0, TODO_TITLE_MAX - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 1))}…`;
}

const pct = (v) => rateText(v).replace(/\.0%$/, '%');

/** CVL-846 S20: the rate's unit (a stake in another word carries it as rate_unit; a stored row has no rate.unit). */
const rateUnit = (c) => c.rate?.unit ?? c.at_stake?.rate_unit ?? c.at_stake?.unit ?? 'visits';

/** CVL-846 S20: a stake in the rule's own words when it is not a flow ("7 sales from visits that started on this page"),
 *  else the count of what went through it ("400 page views went through it"). */
const stakeSaid = (s, n) => (s.says ? `${n(s.count)} ${s.says}` : `${n(s.count)} ${s.unit ?? 'visits'} went through it`);

/**
 * CVL-388 S11: the insight contract of the finding behind a to-do (todoDetail's `contract`), one line
 * per part. A rate is never said without its counts; a modelled stake says so.
 */
export function contractLines(c, { withDo = true } = {}) {
  if (!c) return [];
  // CVL-846 S20: the rate and its comparisons are in the rate's unit; the stake says what its own number counts.
  const unit = rateUnit(c);
  const days = c.at_stake?.days ?? null;
  const cmp = c.comparison;
  const n = (x) => Number(x).toLocaleString('en-US');
  // pp1006 QA-083: the site's N is the whole site, so it is "your whole site", not "the rest".
  const against = cmp?.basis === 'site' ? 'your whole site' : cmp?.basis === 'source' && cmp.label ? cmp.label : null;
  return [
    // pp1006 QA-079: the window, and a rate always says what it counts and carries its counts.
    days && `Over the last ${days} days.`,
    c.rate && `${c.rate.what ?? 'Rate'}: ${pct(c.rate.value)} of ${unit}${c.rate.numerator != null ? ` (${n(c.rate.numerator)} of ${n(c.rate.denominator)})` : ` (of ${n(c.rate.denominator)})`}`,
    cmp?.basis === 'site' && cmp.n != null && `Your whole site: ${pct(cmp.value)} (of ${n(cmp.n)} ${unit})`,
    // CVL-388 S14: the same source's other landing pages (cro.source-landing), named.
    cmp?.basis === 'source' && cmp.label && cmp.n != null && `${cmp.label[0].toUpperCase()}${cmp.label.slice(1)}: ${pct(cmp.value)} (of ${n(cmp.n)} ${unit})`,
    cmp?.basis === 'bar' && `The bar for this: ${pct(cmp.value)}`,
    cmp?.basis === 'previous_period' && `The period before: ${pct(cmp.value)} (of ${n(cmp.n)} ${unit})`,
    // A shortfall is a model and says so; anything else is a count of what went through it.
    c.at_stake && (c.at_stake.estimated && c.at_stake.what && against
      ? `At stake: about ${n(c.at_stake.count)} more ${c.at_stake.what}, if it did as well as ${against} (an estimate)`
      : stakeSaid(c.at_stake, n)),
    // pp1006 QA-080: plain words, not "early signal".
    c.early_signal && 'Not proven yet: worth a look before you act on it',
    withDo && c.do && `Do: ${c.do}`,
  ].filter(Boolean);
}

/**
 * S7-2 (owner, Look C): a list row's count and what is at stake, from the finding's contract (the list carries it,
 * todos-read.ts). No new number: the rate's counts and the stake contractLines says in full. Null with no contract.
 */
export function rowStake(c) {
  if (!c) return null;
  const unit = rateUnit(c);
  const n = (x) => Number(x).toLocaleString('en-US');
  const days = c.at_stake?.days ? ` in ${c.at_stake.days} days` : '';
  return [
    c.rate?.numerator != null && `${n(c.rate.numerator)} of ${n(c.rate.denominator)} ${unit}`,
    // CVL-921 S13: a stake of nothing is not said (a site row whose problem is no count: "0 visits went through it").
    c.at_stake && (c.at_stake.estimated || Number(c.at_stake.count) > 0) && (c.at_stake.estimated && c.at_stake.what
      ? `At stake: about ${n(c.at_stake.count)} more ${c.at_stake.what}${days} (an estimate)`
      : `${stakeSaid(c.at_stake, n)}${days}`),
  ].filter(Boolean).join(' · ') || null;
}

/**
 * CVL-889 S9: the visits the row's problem touched over its own window (at_stake.visits, the weekly run's count; To do
 * is ordered by it in each group). Always visits, never people. A row with no count says nothing about visits (CVL-921
 * S13, owner 15 Nov: "visits not counted" opened every such row and read as broken): a rule whose problem is not a set
 * of visits, a finding stored before S9, or a to-do with no finding (watch, errors, board). Null then.
 */
export function visitsLine(c) {
  const v = c?.at_stake?.visits;
  if (typeof v !== 'number') return null;
  return `${v.toLocaleString('en-US')} ${v === 1 ? 'visit' : 'visits'} affected`;
}

/** A group's heading (TODO_GROUPS): Lost is named by the site's type; null for a to-do placed in no group. */
export function groupLabel(group, siteType) {
  if (group === 'lost') return TODO_GROUPS.lost[siteType] ?? TODO_GROUPS.lost.unknown;
  return group && typeof TODO_GROUPS[group] === 'string' ? TODO_GROUPS[group] : null;
}

/**
 * CVL-388 What to do rework (owner 2026-10-19): the list in its groups, in the order the server sends (todos.place),
 * one section each time the group changes. The owner's own (added: board:you:*) come FIRST under "Yours" — not a
 * group, their own list (owner 2026-10-19). Any other to-do with no group yet sits last, with no heading.
 * @template {{ group?: string | null, problem_key?: string | null }} T
 * @param {T[]} todos @param {string | null} siteType
 * @returns {Array<{ group: string | null, label: string | null, todos: T[] }>}
 */
export function groupTodos(todos, siteType) {
  const own = (t) => String(t.problem_key ?? '').startsWith('board:you:');
  const mine = todos.filter(own);
  const grouped = todos.filter((t) => t.group && !own(t));
  const loose = todos.filter((t) => !t.group && !own(t));
  /** @type {Array<{ group: string | null, label: string | null, todos: T[] }>} */
  const out = mine.length ? [{ group: 'yours', label: TODO_GROUPS.yours, todos: mine }] : [];
  for (const t of grouped) {
    const last = out.at(-1);
    if (last && last.group === t.group) last.todos.push(t);
    else out.push({ group: t.group ?? null, label: groupLabel(t.group, siteType), todos: [t] });
  }
  if (loose.length) out.push({ group: null, label: null, todos: loose });
  return out;
}
