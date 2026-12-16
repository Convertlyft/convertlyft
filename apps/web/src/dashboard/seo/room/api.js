// SEO room rebuild — the room's reads and actions. Reads are stored rows only
// (no GET ever buys anything); actions go through /seo/action like the old room.
//
// L5 (docs/design/SPEED-SCALE-BUILD.md): reads live in the shared in-memory
// cache (C8, liveCache.js), so two readers of one read cost one request and a
// revisit paints what was read. No `&t=` cache-buster: the server drops its own
// cache on every write, and /seo/* answers `max-age=0, must-revalidate` with no
// ETag, so the browser never reuses a stale answer. An action names the reads it
// changes (ROOM_WRITES) and only those are read again; the room-wide `tick`
// (refresh()) still re-reads everything.
import { useQuery } from '@tanstack/react-query';
import { LIVE_API_VERSION, liveQueryClient } from '../../internals/liveCache';
import { seoAction } from '../seoApi';
import { optimistic, showToast as showAnyToast } from '../../internals/undoToasts';
/** CVL-482 3.4 review 11: the room's toasts say they are the SEO room's (its tap rule applies to them only). */
const showToast = (t) => showAnyToast({ ...t, scope: 'seo' });
import { connectCall } from '../../internals/connect-call';
import { refreshUsage } from '../../internals/useUsage';
import { DAILY_LIMIT } from '../../../../../../packages/db/src/owner-words';
import { nextStepOf, showRefusal } from './action';

/** Query string from an object, skipping empty values. */
export function qs(params = {}) {
  const out = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') out.set(k, String(v));
  const s = out.toString();
  return s ? `&${s}` : '';
}

const roomKey = (ws, path, query, tick) => ['seo-room', LIVE_API_VERSION, ws, path, query, tick];

/** One read, straight from the server (no cache): `query` is qs()'s string. */
export async function readRoom(path, ws, query) {
  const res = await fetch(`/seo/${path}?ws=${ws}${query}`);
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Error(res.status === 403 ? 'Your seat cannot read this.' : 'This did not load. Try again.');
  return body;
}

/** One room read: { data, error, loading, refetch }. `tick` bumps (refresh()) to read every room read again;
 *  `refetch` reads this one again under the same key (CVL-536: a poll, without a new cache entry each time). */
export function useRoomRead(path, ws, params = {}, tick = 0) {
  const query = qs(params);
  const q = useQuery(
    {
      queryKey: roomKey(ws, path, query, tick),
      queryFn: () => readRoom(path, ws, query),
      enabled: Boolean(ws && path),
      // Read again on every mount, behind what was read (as before, every mount read).
      staleTime: 0,
      // A new key (a refresh, a filter, the room's `since`) keeps what is on screen while it
      // reads, as the old hook did. Without it the room drops to its skeleton and remounts the
      // screen — every 20 s during a crawl (CrawlLive's refresh).
      placeholderData: (previous) => previous,
      refetchOnWindowFocus: false,
    },
    liveQueryClient,
  );
  if (q.isError) return { data: null, error: q.error?.message ?? 'This did not load. Try again.', loading: false, refetch: q.refetch };
  return { data: q.data ?? null, error: null, loading: Boolean(ws && path) && q.isFetching, refetch: q.refetch };
}

/** The room reads each action changes (seo-room-reads.mjs / seo-room-dashboard.mjs):
 *  `flow` counts keywords, money keywords and opportunities; `room` badges new opportunities. */
export const ROOM_WRITES = {
  // L8: Rank tracking, the keyword page and Opportunities show what is tracked too.
  'track-keywords': ['keywords', 'rank', 'keyword', 'opportunities'],
  'untrack-keywords': ['keywords', 'rank', 'keyword', 'opportunities'],
  'set-keyword-money': ['keywords', 'flow'],
  'add-keywords': ['keywords', 'flow'],
  'add-opportunity': ['keywords', 'flow', 'room', 'opportunities', 'briefs'], // CVL-532: the add starts its brief
  'remove-opportunity': ['keywords', 'flow', 'room', 'opportunities'],
};

/** Read again what `action` changed in `ws` (every room read when the action is not in ROOM_WRITES). */
export function refreshAfter(action, ws) {
  const reads = ROOM_WRITES[action];
  return liveQueryClient.invalidateQueries({
    predicate: (query) => {
      const [kind, , qWs, qPath] = query.queryKey;
      return kind === 'seo-room' && qWs === ws && (!reads || reads.includes(qPath));
    },
  });
}

/** CVL-482 1.12: drop what is cached for one read in `ws`, so the next screen to open it reads it fresh (no stale flash). */
export function forgetRead(ws, path) {
  liveQueryClient.removeQueries({ predicate: (query) => query.queryKey[0] === 'seo-room' && query.queryKey[2] === ws && query.queryKey[3] === path });
}

const succeeded = (r) => r.status >= 200 && r.status < 300;

/** CVL-388 S38: actions that use an allowance; after one (or any refusal at a limit) the upgrade prompts read usage again. */
const USAGE_ACTIONS = new Set(['track-keywords', 'untrack-keywords', 'add-keywords', 'make-brief', 'brief-retry']);
const usageMoved = (action, ws, r) => {
  if (USAGE_ACTIONS.has(action) || r.status === 429) void refreshUsage(ws);
};

/** What a refused room action says. A 429 that names its reason (pricing v2's allowance_used, the S1 swap_cap)
 *  says that reason; only a bare 429 (the search-data daily cap) is "tomorrow". */
export function roomReason(r) {
  return r.status === 0 ? 'The SEO service did not answer. Try again.'
    : r.status === 429 ? (r.body?.reason ?? DAILY_LIMIT.capReason)
      : r.status === 403 ? 'Your seat in this workspace does not have the right this needs.'
        : r.body?.reason
          // An `error` is a code unless it is a sentence; a code never reaches a person (voice).
          ?? (typeof r.body?.error === 'string' && /\s/.test(r.body.error) ? r.body.error : 'Nothing changed. Try again in a moment.');
}

/**
 * CVL-388 S36b: a refusal that carries the re-offer (seo-allowances.mjs) reads its sentence (the limit first) and
 * gives the toast one button that takes it. Pressing it starts the 14 days (owner only; a seat is told why not).
 */
export function reofferAction(ws, body) {
  const offer = body?.reoffer;
  if (!offer?.available || !offer.start?.path) return null;
  return {
    label: 'Start the free trial',
    run: async () => {
      const r = await connectCall(offer.start.path, { method: offer.start.method ?? 'POST', body: { ws } });
      showToast(r.status === 200
        ? { message: 'Your 14 days of Pro start now. Nothing is charged.' }
        : { message: r.status === 403 ? 'Only the account owner can start the trial.' : 'This offer is not open right now.', tone: 'refused' });
    },
  };
}

/**
 * One room action; resolves { ok, body, reason }. Never throws. A refusal carrying the re-offer (S36b) shows its own
 * toast here, the sentence with its one button, and answers reason null, so a screen's toast(reason) adds nothing.
 */
export async function roomAction(action, ws, body = {}) {
  const r = await seoAction(action, ws, body);
  usageMoved(action, ws, r);
  const ok = succeeded(r);
  const offer = ok ? null : reofferAction(ws, r.body);
  if (offer) showToast({ message: r.body.reoffer.sentence, tone: 'refused', action: offer });
  return { ok, status: r.status, body: r.body, reason: ok || offer ? null : roomReason(r) };
}

/**
 * CVL-482 1.11 (owner Q8): a refused press (roomAction's answer) said in the room's banner — the real reason and one
 * next step — never a generic line. `what` names the press ("make a brief for “linen”"). A re-offer already said its
 * own sentence (reason null), so nothing more is said. Resolves false, so a button's run can return it.
 */
export function sayRefusal(what, r) {
  if (r?.reason) showRefusal({ what, reason: r.reason, next: nextStepOf(r) });
  return false;
}

/**
 * L8 (master plan 7.8): one room action shown before the answer. `patch` maps a read's path to
 * (data) => data, applied to every cached read of that path in `ws` as the action is sent; a
 * refusal puts those reads back and says the reason; a success reads again what the action changed
 * (ROOM_WRITES). `back` is the reverse edit, of the same shape, sent by the toast's Undo.
 *   roomEdit(ws, { action, body, message, what, patch, back })  — `what` names it if refused
 */
export function roomEdit(ws, edit) {
  const step = ({ action, body = {}, message, what = null, patch = {} }, undo = null) => {
    const filter = {
      predicate: (query) => {
        const [kind, , qWs, qPath] = query.queryKey;
        return kind === 'seo-room' && qWs === ws && Object.hasOwn(patch, qPath);
      },
    };
    let saved = [];
    return {
      apply: () => {
        // A read already in flight would land over the patch.
        void liveQueryClient.cancelQueries(filter);
        saved = liveQueryClient.getQueriesData(filter);
        for (const [key, data] of saved) if (data) liveQueryClient.setQueryData(key, patch[key[3]](data));
      },
      revert: () => {
        for (const [key, data] of saved) liveQueryClient.setQueryData(key, data);
      },
      send: async () => {
        const r = await seoAction(action, ws, body, { keepalive: true });
        usageMoved(action, ws, r);
        if (succeeded(r)) void refreshAfter(action, ws);
        return r;
      },
      ok: succeeded,
      refusal: roomReason,
      // CVL-482 1.11: a refusal is the room's banner (the real reason, one next step), not a toast.
      onRefused: (reason, res, about) => showRefusal({ what: about, reason, next: nextStepOf(res) }),
      long: true, // its Undo toast stays 10 s
      scope: 'seo',
      message,
      what,
      undo,
    };
  };
  return optimistic(step(edit, edit.back ? step(edit.back) : null));
}

/** Export link for a list with its current filters (server-side, all rows). */
export function exportHref(list, ws, params = {}, format = 'csv') {
  return `/seo/${list}/export?ws=${ws}${qs({ ...params, cursor: undefined, format })}`;
}
