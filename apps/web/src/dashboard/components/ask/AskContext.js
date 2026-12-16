import * as React from 'react';
import { useAuiState } from '@assistant-ui/react';
import { COLUMN_GAP, READINGS_MIN, WIDE_SLAB } from '../../internals/askLayout';

// The ask runtime, reachable from inside a message.
//
// assistant-ui renders our message components itself, from the store, so
// nothing can hand them props. What a message needs beyond its own turn —
// the share call, the "which turn does this card mean" resolver — comes
// through this context, provided by whichever surface mounts the thread
// (the Ask page, the floating launcher, the marketing widget).

export const AskContext = React.createContext(null);

/** The room the readings column and the gap before it take out of the slab.
 *  Both numbers come from the layout contract (R4 / D8a), not from here, so
 *  the CSS and the decision function cannot drift. */
export const READINGS_GUTTER = READINGS_MIN + COLUMN_GAP;

/**
 * WHEN THE TURN IS TWO COLUMNS — asked of the THREAD, not of the window.
 *
 * MEASURED ON PRODUCTION, 2026-08-31. This was `{ lg: … }`, a viewport
 * breakpoint, and the thread does not own the viewport: the floating launcher
 * mounts it in a 420px popover. On a 1440px desktop the window said `lg`, the
 * turn became two columns inside 380px of panel, and the prose column resolved
 * to THIRTY-SIX PIXELS — one word per line, measured. The widget can be narrow
 * the same way.
 *
 * THE NUMBER ITSELF LIVES IN `internals/askLayout.js` (R4 / D8a): a readable
 * measure plus the narrowest useful readings column plus the gap. Re-exported
 * here because every component in this folder already imports it from here.
 */
export { WIDE_SLAB };

/** The runtime the surface provided, or null outside one. */
export function useAsk() {
  return React.useContext(AskContext);
}

/** The turn behind the message being rendered. */
export function useTurn() {
  return useAuiState((s) => s.message?.metadata?.custom?.turn) ?? null;
}

/**
 * Where "Open in <page>" links go. The dashboard is a hash router, so the
 * default is the bare hash; the widget lives at /app/widget.html inside the
 * marketing site and points the link at the app, in the top window.
 */
export const AskLinkContext = React.createContext({ hrefFor: (hash) => hash, target: undefined });
