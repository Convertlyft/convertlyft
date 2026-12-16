import * as React from 'react';

// FINDING A THREAD YOU REMEMBER HAVING (T5.1, the client half).
//
// TWO STAGES, AND THE SECOND MAY FAIL WITHOUT TAKING THE FIRST WITH IT. Titles
// come back on every keystroke — one predicate over a small table. The deeper
// read of every turn's question and answer is the expensive half, so it waits
// for a pause in typing, and if it is slow or fails the title matches STAY ON
// SCREEN with a warning rather than the list emptying (story 28).
//
// A RESULT FOR A PHRASE THE PERSON HAS TYPED PAST IS IGNORED, from either
// stage: the list must never flicker back to an older query because its
// answer arrived later. The reducer is pure and holds that rule
// (apps/web/tests/ask-search.test.ts); the hook only schedules.
//
// `rows: null` MEANS NOT SEARCHING — the rail shows the full list. An empty
// array means a search ran and nothing matched, which is a different fact
// and gets a different sentence.

/** A keystroke settles for this long before the deeper read fires. */
export const DEEP_DELAY_MS = 350;

const TITLES_ONLY = 'Showing title matches only — the deeper search did not answer.';

/**
 * THE SHAPE IS DECLARED, NOT INFERRED, and that is the point of writing it out.
 * `initialSearch()` returns `rows: null`, so with no annotation tsc infers the
 * exported shape's `rows` AS `null` — and every caller reading a row off it
 * (`state.rows?.map((r) => r.title)`) loses `r` to an implicit `any`, which is
 * three errors in `ask-search.test.ts`. `useAskSearch` below already declares
 * its boundary; the reducer's is the half that was missing.
 *
 * @typedef {{ id: string, title: string, created_at: string, updated_at: string }} SearchRow
 * @typedef {{ query: string, rows: SearchRow[] | null, capped: boolean, warning: string | null }} SearchState
 * @typedef {{ type: 'typed' | 'titles' | 'deep' | 'deep-failed', query?: string, rows?: SearchRow[], capped?: boolean }} SearchEvent
 */

/** @returns {SearchState} Not searching: the rail shows the full list. */
export function initialSearch() {
  return { query: '', rows: null, capped: false, warning: null };
}

/**
 * @param {SearchState} state
 * @param {SearchEvent} event
 * @returns {SearchState}
 */
export function searchReducer(state, event) {
  switch (event.type) {
    case 'typed': {
      const query = String(event.query ?? '').trim();
      if (query === '') return initialSearch();
      // Keep the last rows until new ones land, so the list does not blank
      // between keystrokes; clear a warning that belonged to the old phrase.
      return { query, rows: state.rows, capped: state.capped, warning: null };
    }
    case 'titles':
    case 'deep': {
      if (event.query !== state.query) return state;
      return { query: state.query, rows: Array.isArray(event.rows) ? event.rows : [], capped: Boolean(event.capped), warning: null };
    }
    case 'deep-failed': {
      if (event.query !== state.query) return state;
      return { ...state, warning: TITLES_ONLY };
    }
    default:
      return state;
  }
}

/**
 * @param {{ ws: string | null, search: (ws: string, q: string, deep: boolean) => Promise<{status:number, body:any}> }} deps
 */
export function useAskSearch({ ws, search }) {
  const [state, dispatch] = React.useReducer(searchReducer, undefined, initialSearch);
  const timer = React.useRef(null);

  const run = React.useCallback(
    async (query, deep) => {
      if (!ws) return;
      let res;
      try {
        res = await search(ws, query, deep);
      } catch {
        res = { status: 0, body: null };
      }
      if (res.status !== 200 || !res.body) {
        if (deep) dispatch({ type: 'deep-failed', query });
        return;
      }
      dispatch({
        type: deep ? 'deep' : 'titles',
        query,
        rows: res.body.conversations ?? [],
        capped: Boolean(res.body.search?.capped),
      });
    },
    [search, ws],
  );

  const onSearch = React.useCallback(
    (text) => {
      const query = String(text ?? '').trim();
      dispatch({ type: 'typed', query });
      if (timer.current) clearTimeout(timer.current);
      if (query === '') return;
      void run(query, false);
      timer.current = setTimeout(() => {
        timer.current = null;
        void run(query, true);
      }, DEEP_DELAY_MS);
    },
    [run],
  );

  React.useEffect(() => () => timer.current && clearTimeout(timer.current), []);

  return { query: state.query, rows: state.rows, capped: state.capped, warning: state.warning, onSearch };
}
