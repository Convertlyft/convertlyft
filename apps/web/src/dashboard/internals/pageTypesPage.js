/**
 * THE PAGE TYPES ROOM, PURE (Page types epic, slice PT8). What the room draws from the /page-types
 * payload (apps/web/page-types-sql.mjs): the headline, the cards and their fold, the folders of a
 * table, who set a page, and the answers the owner gave before the next read caught up. No fetch,
 * no React; apps/web/tests/page-types-room.test.ts pins it. Every word is pageTypesCopy.js.
 *
 * EVERY NUMBER IS THE PAYLOAD'S. The one exception is an answer the owner just gave: until the next
 * read has it, the page counts as Confirmed for the chosen type (applyAnswers), so the lane, the
 * cards and the headline move with the click — and the moment the read has caught up (the page is no
 * longer in its lane) the payload's own numbers are shown, never the answer added on top.
 */
import {
  ALL_VISITS, EVERY_PAGE, NO_VISITS_CAPTION, SET_BY_APP, SET_BY_TEAMMATE, SET_BY_YOU, SET_BY_YOUR_RULE, SORTING,
  TOP_LEVEL, UNDER_ONE, UNDER_ONE_SHARE, NEVER_READ, coverageLine, needYouLine, pagesLine, readingLine,
  setByName, shareOfVisits, windowCaption,
} from './pageTypesCopy';

/** The 17 types in their fixed order (packages/db/src/page-types/types.ts PAGE_TYPES). */
export const TYPE_ORDER = [
  'home', 'category_listing', 'product', 'cart', 'checkout', 'pricing', 'signup', 'contact', 'booking', 'service',
  'blog_post', 'blog_index', 'about', 'legal', 'thank_you', 'search', 'other',
];

/** At most this many cards show; past it, the least visited fold under "Other types (N)". */
export const MAX_CARDS = 10;

const seat = (team) => team?.you ?? null;
/** May this seat answer and change types? The owner, or a seat with the Tasks right. */
export const mayActOf = (team) => Boolean(seat(team) && (seat(team).role === 'owner' || (seat(team).rights ?? []).includes('tasks')));
/** May it start a read of the site (a paid scan)? The owner, or a seat with that right. */
export const mayCrawlOf = (team) => Boolean(seat(team) && (seat(team).role === 'owner' || (seat(team).rights ?? []).includes('ai_spend')));

/** A visit share, floored so it never rounds up to a claim; null when there were no visits. */
export function visitShare(visits, total) {
  if (!(total > 0)) return null;
  const pct = Math.floor((visits * 100) / total);
  if (pct === 0) return visits > 0 ? UNDER_ONE_SHARE : shareOfVisits(0);
  return shareOfVisits(pct);
}

/** The room's state: never read, reading, read but not sorted yet, or ready. */
export function stateOf(data) {
  const s = data?.crawl?.state;
  return s === 'never' || s === 'reading' || s === 'sorting' ? s : 'ready';
}

/** The headline, its to-do and the line that says what it was counted over. */
export function headlineOf(data) {
  const state = stateOf(data);
  const c = data?.counts ?? { pages: 0, confirmed: 0, estimated: 0, needs_you: 0, not_sorted: 0 };
  if (state === 'never') return { text: NEVER_READ, sub: null, caption: null };
  if (state === 'sorting') return { text: SORTING, sub: null, caption: null };
  if (state === 'reading') return { text: readingLine(data?.crawl?.pagesSoFar), sub: null, caption: null };
  if (!(data.views > 0)) {
    const typed = c.confirmed + c.estimated;
    // The lane, when drawn, says how many need you; the line says it only when it is not.
    const needs = (data.lane?.length ?? 0) > 0 ? 0 : c.needs_you;
    return { text: pagesLine(typed, c.pages, needs), sub: null, caption: NO_VISITS_CAPTION };
  }
  if (c.needs_you === 0 && c.not_sorted === 0 && c.pages > 0) {
    return { text: EVERY_PAGE, sub: null, caption: windowCaption(data.window, data.views) };
  }
  const sub = c.needs_you > 0 ? needYouLine(c.needs_you) : null;
  const pct = Math.floor((data.typedViews * 100) / data.views);
  let text = coverageLine(pct);
  if (data.typedViews >= data.views) text = ALL_VISITS;
  else if (pct === 0) text = data.typedViews > 0 ? UNDER_ONE : coverageLine(0);
  return { text, sub, caption: windowCaption(data.window, data.views) };
}

const byVisits = (a, b) => (b.visits - a.visits) || (b.pages - a.pages) || (TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));

/**
 * The payload with the owner's answers applied, for the ones the read has not caught up with yet:
 * `answers` is path → { type, visits, candidates }. An answer whose page is no longer in the lane is
 * already in the payload, and changes nothing.
 */
export function applyAnswers(data, answers) {
  if (!data || !answers) return data;
  const stale = (data.lane ?? []).filter((r) => answers[r.path]);
  const inLane = new Set((data.lane ?? []).map((r) => r.path));
  // PT9: pages your new rule took that are not in the lane: each carries what it was (`from`), so its
  // count moves from that card to the rule's type until the next read (PageTypesGrid forgets them then).
  const moved = Object.entries(answers).filter(([path, a]) => a?.rule && a.from && !inLane.has(path));
  if (stale.length === 0 && moved.length === 0) return data;
  const gone = new Set(stale.map((r) => r.path));
  const types = (data.types ?? []).map((t) => ({ ...t }));
  const card = (type) => types.find((t) => t.type === type);
  const counts = { ...data.counts };
  const notSorted = data.notSorted ? { ...data.notSorted } : data.notSorted;
  for (const [, a] of moved) {
    const { status, type: was } = a.from;
    if (status === 'confirmed' && was === a.type) continue;
    if (status === 'estimated' || status === 'confirmed') {
      const from = card(was);
      if (from) {
        from.pages = Math.max(0, from.pages - 1);
        from[status] = Math.max(0, (from[status] ?? 0) - 1);
      }
    } else if (status === 'not_sorted' && notSorted) {
      notSorted.pages = Math.max(0, (notSorted.pages ?? 0) - 1);
    }
    if (Object.hasOwn(counts, status)) counts[status] = Math.max(0, counts[status] - 1);
    let to = card(a.type);
    if (!to) {
      to = { type: a.type, pages: 0, confirmed: 0, estimated: 0, needsYou: 0, visits: 0, top: null };
      types.push(to);
    }
    to.pages += 1;
    to.confirmed += 1;
    counts.confirmed = (counts.confirmed ?? 0) + 1;
  }
  let views = 0;
  let visited = 0;
  for (const row of stale) {
    const { type } = answers[row.path];
    const v = row.visits ?? 0;
    views += v;
    if (v > 0) visited += 1;
    let t = card(type);
    if (!t) {
      t = { type, pages: 0, confirmed: 0, estimated: 0, needsYou: 0, visits: 0, top: { path: row.path, visits: v } };
      types.push(t);
    }
    t.pages += 1;
    t.confirmed += 1;
    t.visits += v;
    if (t.top && v > (t.top.visits ?? 0)) t.top = { path: row.path, visits: v };
    for (const c of row.candidates ?? []) {
      const ct = card(c);
      if (ct && ct.needsYou > 0) ct.needsYou -= 1;
    }
  }
  return {
    ...data,
    lane: (data.lane ?? []).filter((r) => !gone.has(r.path)),
    laneVisited: Math.max(0, (data.laneVisited ?? 0) - visited),
    typedViews: (data.typedViews ?? 0) + views,
    counts: { ...counts, needs_you: counts.needs_you - stale.length, confirmed: counts.confirmed + stale.length },
    notSorted,
    types: types.sort(byVisits),
  };
}

/** A table's rows with the owner's changes applied until the read has them. */
export function applyToRows(rows, answers) {
  if (!rows || !answers) return rows;
  return rows.map((r) => {
    const a = answers[r.path];
    // PT24: an answer may name one of your own types (customType), or take it off (null).
    if (!a || (r.status === 'confirmed' && r.type === a.type && (r.customType?.id ?? null) === (a.customType?.id ?? null))) return r;
    const { customType: _was, ...rest } = r;
    return {
      ...rest, status: 'confirmed', type: a.type, candidates: null, reason: null, setBy: a.setBy ?? 'you', setByUser: a.setByUser ?? null, setByLabel: null,
      ...(a.customType ? { customType: a.customType } : {}),
    };
  });
}

/**
 * The cards: the types the site has, most visited first, then Not sorted yet when it holds pages.
 * Past MAX_CARDS, the least visited types fold under "Other types (N)"; Not sorted yet never folds.
 */
export function cardsOf(data) {
  // PT24: each of your own types is a card of its own (`custom:<id>`), its pages not in its parent's.
  const custom = (data?.customTypes ?? []).filter((c) => c.pages > 0).map((c) => ({ ...c, type: `custom:${c.id}`, custom: c }));
  // Each built-in type with types of yours under it says where those pages are, and is drawn even with
  // no pages of its own (its figures are then 0, as they are).
  const builtIn = new Map((data?.types ?? []).map((t) => [t.type, { ...t }]));
  for (const c of custom) {
    const parent = builtIn.get(c.parent) ?? { type: c.parent, pages: 0, confirmed: 0, estimated: 0, needsYou: 0, visits: 0, top: null };
    parent.children = [...(parent.children ?? []), { id: c.id, name: c.name, pages: c.pages }];
    builtIn.set(c.parent, parent);
  }
  const types = [...builtIn.values(), ...custom].filter((t) => t.pages > 0 || t.children?.length).sort(byVisits);
  const ns = data?.notSorted?.pages > 0 ? [{ type: 'not_sorted', ...data.notSorted }] : [];
  if (types.length + ns.length <= MAX_CARDS) return { shown: [...types, ...ns], folded: [] };
  const room = MAX_CARDS - ns.length;
  // A built-in type with types of yours under it never folds: it is where they say they sit.
  const rest = types.slice(room);
  return { shown: [...types.slice(0, room), ...rest.filter((t) => t.children?.length), ...ns], folded: rest.filter((t) => !t.children?.length) };
}

/** A page's folder: the first segment of its address ("/collections/"), or the top level ("/"). */
export function folderOf(path) {
  const parts = String(path ?? '').split('/').filter(Boolean);
  return parts.length > 1 ? `/${parts[0]}/` : '/';
}

/** Rows grouped by folder, most visited group first; each with its count, visits and a label. */
export function groupByFolder(rows) {
  const groups = new Map();
  for (const r of rows ?? []) {
    const key = folderOf(r.path);
    if (!groups.has(key)) groups.set(key, { key, label: key === '/' ? TOP_LEVEL : key, rows: [], n: 0, visits: 0 });
    const g = groups.get(key);
    g.rows.push(r);
    g.n += 1;
    g.visits += r.visits ?? 0;
  }
  return [...groups.values()].sort((a, b) => (b.visits - a.visits) || (b.n - a.n) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Who set a Confirmed page, in the owner's words; null for an estimate. */
export function setByLine(row, team) {
  if (row?.status !== 'confirmed') return null;
  if (row.setBy === 'your_rule') return SET_BY_YOUR_RULE;
  if (row.setBy === 'app') return row.setByLabel ? setByName(row.setByLabel) : SET_BY_APP;
  if (row.setBy !== 'you' && row.setBy !== 'teammate') return null;
  if (row.setByUser && row.setByUser === seat(team)?.user_id) return SET_BY_YOU;
  const member = (team?.members ?? []).find((m) => m.user_id && m.user_id === row.setByUser);
  return member?.email ? setByName(member.email) : SET_BY_TEAMMATE;
}
