import { buildTools } from './consent';
import { NAV_PAGES } from '../../components/MenuContent';
import { RANGE_KEYS } from '../route';

/**
 * WHAT A TAB OF THE DASHBOARD ANSWERS (docs/DESIGN.md §10d.4).
 *
 * EVERY TOOL IS A THIN WRAPPER OVER SOMETHING THE UI ALREADY DOES — the §10d.6
 * law, and it is what makes the degrade case free: with no WebMCP in the
 * browser nothing here registers, every button still works, and no capability
 * is missing, because no capability is reachable only from here.
 *
 * THE FIVE REGISTERED HERE ARE THE UNIVERSAL ONES. `web-tools.ts` declares
 * nineteen; the other fourteen are either per-room reads this shell does not
 * hold the data for, or writes and spends that need an approval tray this build
 * does not have (see `consent.js`). A declared tool with no executor never
 * reaches a browser, which is the designed way to ship a subset.
 *
 * NOTHING HERE READS A WORKSPACE SCOPE. The session cookie already decided what
 * this browser may see, and a second vocabulary in the tab would be a second
 * answer to a question the server already answered.
 */

/** The rooms, from the same list the sidebar and the Ctrl+K palette build from.
 *  A room added to the nav is answerable here the same day, with no second
 *  list to remember. */
export function roomCatalogue() {
  return NAV_PAGES.map(({ label, page }) => ({
    room: page,
    name: label,
    url: `/app/#/${page}`,
  }));
}

/**
 * The reading on screen right now — in the SAME WORDS the person is looking at.
 *
 * `view` is whatever the shell already fetched for this page; nothing is
 * fetched that the page has not already read, which is both the §10d.4 promise
 * and the reason this tool cannot be used to pull data a viewer cannot see.
 */
function readRoom({ page, ws, wsName, rangeKey, cal, view }) {
  return {
    room: page,
    site: wsName ?? null,
    workspace_id: ws ?? null,
    window:
      cal?.fromIso && cal?.toIso
        ? { from: cal.fromIso, to: cal.toIso, range: rangeKey ?? null }
        : { range: rangeKey ?? null },
    // The shell's own summary object, unedited. A room that re-described its
    // numbers here would be a second vocabulary for the same figures.
    showing: view?.summary ?? view?.name ?? null,
    // SAID OUT LOUD rather than implied: a model that cannot tell "no data" from
    // "not loaded yet" will report a zero that is not one.
    loaded: view !== null && view !== undefined,
    note:
      'These are the figures already on screen in this tab. Nothing was fetched to answer this, ' +
      'and nothing here is a claim that any change caused any number.',
  };
}

/**
 * Build the tab's tools for the page currently on screen.
 *
 * `deps` are the shell's own handlers — `onNavigate` and `onRange` are the same
 * functions the sidebar and the date picker call. That is the §10d.6 wrapper
 * rule in its most literal form.
 */
export function toolsForRoom(deps) {
  return buildTools({
    'convertlyft-read-room': () => readRoom(deps),

    'convertlyft-list-rooms': () => ({
      rooms: roomCatalogue(),
      note: 'Open one with convertlyft-open-room.',
    }),

    // THE QUEUE IS EMPTY AND SAYS SO, rather than being absent. A model that
    // gets no answer assumes the tab cannot queue; this says the true thing —
    // this build queues nothing because it registers no tool that would.
    'convertlyft-queued-changes': () => ({
      queued: [],
      note:
        'Nothing is waiting for a press in this tab. This build registers read-only tools only, ' +
        'so no agent can queue a change here — changes are made in the app by a person.',
    }),

    'convertlyft-open-room': (args) => {
      const room = String(args?.room ?? '').trim() || 'home';
      const known = roomCatalogue().some((r) => r.room === room);
      if (!known) {
        // A refusal a model can act on, naming what IS available.
        throw new Error(
          `There is no room called "${room}". Call convertlyft-list-rooms for the ones there are.`,
        );
      }
      deps.onNavigate?.(room);
      return { opened: room, url: `/app/#/${room}` };
    },

    'convertlyft-set-range': (args) => {
      const from = String(args?.from ?? '').trim();
      const to = String(args?.to ?? '').trim();
      const iso = /^\d{4}-\d{2}-\d{2}$/;
      if (!iso.test(from) || !iso.test(to)) {
        throw new Error('Both from and to are needed, each as YYYY-MM-DD.');
      }
      if (from > to) throw new Error('The first day has to come before the last.');
      if (typeof deps.onRange !== 'function') {
        throw new Error('This room does not carry a date range, so there is none to change.');
      }
      deps.onRange(from, to);
      return { window: { from, to, range: 'custom' }, ranges_available: RANGE_KEYS };
    },
  });
}
