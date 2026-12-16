import * as React from 'react';
import ConfirmDialog from './ConfirmDialog';
import { refreshAfter, roomAction, sayRefusal } from './api';
import { useAllowances } from './store';
import { countOf } from './format';
import { SEO_ACTION as A } from '../../../../../../packages/db/src/owner-words';

/**
 * CVL-532 review 1: briefs the gate would still let start this month. The gate (seo-allowances.mjs allowanceLeft) also
 * holds a place for every brief still building across the account, so this never shows more than it allows.
 */
export function briefsLeft(pagePlans) {
  // Review round 3: the room's allowances read sends no `building` yet (seo-room-dashboard.mjs, after #1679), and limit −
  // used alone can be more than the gate allows, so with no building count there is no number to show.
  if (!pagePlans || pagePlans.limit == null || pagePlans.building == null) return null;
  return Math.max(0, Number(pagePlans.limit) - Number(pagePlans.used ?? 0) - Number(pagePlans.building));
}

/** A seat that may add ideas but not spend (make-brief's "Use AI & paid scans" right). */
export const NO_SPEND = 'Added, but your seat cannot start briefs. Ask an owner to start them.';
/** After the month's briefs ran out, the rest of a bulk add is added without asking for a brief again. */
export const NO_BRIEFS_LEFT = 'Added, but no brief was started: this month’s briefs are used up.';
/** Review round 4: a second press while one run is going says so, never nothing. */
export const STILL_ADDING = 'Searches are still being added to Content briefs. Wait for that to finish, then try again.';

/**
 * CVL-532 (owner 2026-10-27): "Add to Content briefs" adds each search (free), then starts its brief through make-brief,
 * the paid action: the seat's right and the month's briefs are checked there. One search at a time; every refusal is
 * kept. A brief already made or updated in the last 7 days is kept (`existing`) and counts as no start. After the first
 * allowance refusal (or a seat that cannot spend) the rest are only added, so one bulk press asks once, not 25 times.
 */
export async function addToBriefs(ws, keywords, { market, onProgress } = {}) {
  const out = { added: [], started: [], kept: [], refused: [] };
  let stop = null;
  for (const [i, keyword] of keywords.entries()) {
    const a = await roomAction('add-opportunity', ws, { keyword, market });
    if (!a.ok) out.refused.push({ keyword, reason: a.reason, status: a.status });
    else {
      out.added.push(keyword);
      if (stop) out.refused.push({ keyword, reason: stop, status: stop === NO_SPEND ? 403 : 429 });
      else {
        const b = await roomAction('make-brief', ws, { keyword, market });
        if (b.ok) (b.body?.existing ? out.kept : out.started).push(keyword);
        else {
          const reason = b.status === 403 ? NO_SPEND : b.reason;
          out.refused.push({ keyword, reason, status: b.status });
          if (b.status === 403) stop = NO_SPEND;
          else if (b.body?.error === 'allowance_used') stop = NO_BRIEFS_LEFT;
        }
      }
    }
    onProgress?.(i + 1, keywords.length);
  }
  void refreshAfter('add-opportunity', ws);
  return out;
}

/** Every refusal, grouped by its reason: “a”, “b”: reason. A null reason (a re-offer said its own) is left out. */
export function refusalLines(refused) {
  const by = new Map();
  for (const r of refused) if (r.reason) by.set(r.reason, [...(by.get(r.reason) ?? []), r.keyword]);
  return [...by].map(([reason, ks]) => `${ks.map((k) => `“${k}”`).join(', ')}: ${reason}`).join(' ');
}

// CVL-532 review 6: the run's progress lives here, per workspace, not in a component, so a drawer closed and opened
// again, or another screen with the same press, stays locked until the run ends.
const running = new Map();
const listeners = new Set();
export function setRunning(ws, progress) {
  if (progress) running.set(ws, progress); else running.delete(ws);
  for (const f of listeners) f();
}
const subscribe = (f) => { listeners.add(f); return () => listeners.delete(f); };
export function useRunning(ws) {
  return React.useSyncExternalStore(subscribe, () => running.get(ws) ?? null, () => null);
}

/**
 * The press behind every "Add to Content briefs": more than one asks first (the count and the briefs left), the button
 * shows "Adding 3 of 27…" and is locked while it runs, and a started brief has no Undo (it stays, and is counted).
 * Returns { run(keywords), busy, label, dialog }; render `dialog` once.
 */
export function useBriefAdds(ws, { market, toast, onDone } = {}) {
  const left = briefsLeft(useAllowances()?.page_plans);
  const progress = useRunning(ws);
  const [asking, setAsking] = React.useState(null);
  const go = async (keywords) => {
    setAsking(null);
    if (running.has(ws)) return sayRefusal('add to Content briefs', { reason: STILL_ADDING });
    setRunning(ws, { done: 0, total: keywords.length });
    const out = await addToBriefs(ws, keywords, { market, onProgress: (done, total) => setRunning(ws, { done, total }) })
      .finally(() => setRunning(ws, null));
    // The first refusal's status picks the banner's one next step (a 403: ask the account owner for the right).
    if (out.refused.length) sayRefusal(`add ${countOf(keywords.length, 'keyword')} to Content briefs`, { reason: refusalLines(out.refused), status: out.refused[0].status });
    if (out.added.length) {
      const undo = out.started.length ? undefined : async () => {
        for (const keyword of out.added) await roomAction('remove-opportunity', ws, { keyword, market });
        void refreshAfter('remove-opportunity', ws);
      };
      toast?.(out.started.length ? 'Briefs started' : A.addedToBriefs, undo);
    }
    onDone?.(out);
    return out.refused.length === 0;
  };
  const run = (keywords) => (running.has(ws) ? sayRefusal('add to Content briefs', { reason: STILL_ADDING })
    : keywords.length > 1 ? (setAsking(keywords), true) : go(keywords));
  const n = asking?.length ?? 0;
  const dialog = (
    <ConfirmDialog
      open={Boolean(asking)}
      title={`Add ${countOf(n, 'keyword')} to Content briefs?`}
      text={`Each starts its SEO content brief now and uses one of this month’s briefs${left == null ? '' : ` (${left.toLocaleString('en-US')} left)`}. A search whose brief was made or updated in the last 7 days (ready, still building, or with too little to go on) keeps it and uses none.`}
      confirmLabel={`Add and start up to ${countOf(n, 'brief')}`}
      onConfirm={() => go(asking).catch(() => { setRunning(ws, null); return sayRefusal(`add ${countOf(n, 'keyword')} to Content briefs`, { reason: 'Something went wrong part-way. Check Content briefs for what was added, then try again.' }); })}
      onClose={() => setAsking(null)}
    />
  );
  return { run, busy: Boolean(progress), label: progress ? `Adding ${progress.done} of ${progress.total}…` : null, dialog };
}
