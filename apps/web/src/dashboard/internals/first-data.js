// HOME'S FIRST-DATA SWITCH (docs/design/HOME-FIRST-DATA-LIVE-2026-10-15.md). Pure; pinned by
// apps/web/tests/first-data.test.ts.
//
// The card's state comes from two things only: whether THIS tab saw the workspace empty, and what
// /install-live just answered (undefined = not yet, null = failed, else { events }). Nothing is
// stored: a first event that arrived while nobody was watching gets no card, because the dashboard
// under it is already full.

import { EVENT_NAMES } from './eventNames';

export const LIVE_POLL_MS = 2_000;

/** 'checking' | 'waiting' | 'live' | 'none' */
export function firstDataState({ sawEmpty, read }) {
  if (read === undefined) return 'checking';
  if (!read || !Array.isArray(read.events)) return 'none';
  if (read.events.length === 0) return 'waiting';
  return sawEmpty ? 'live' : 'none';
}

const ago = (s) => (s < 60 ? `${s} s ago` : `${Math.floor(s / 60)} min ago`);

/** "Viewed any page · /products/agar · 1 s ago" — every part read off the row. */
export function eventLine({ key, path, own, ago_s: s }) {
  const parts = [EVENT_NAMES[key]?.name ?? String(key).replace(/_/g, ' '), path, ago(s)];
  if (own) parts.push('your own visit, left out of reports');
  return parts.join(' · ');
}
