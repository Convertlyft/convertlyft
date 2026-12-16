// The one opener of the "What counts as your result?" panel (components/what-counts/WhatCountsHost.jsx, mounted once
// by RoomSwitch.jsx). Any line can open it — Home's note, Setup's line, Settings' row — without importing the panel:
// it is its own chunk, loaded the first time it opens.
export const WHAT_COUNTS_EVENT = 'cvl:what-counts';

export function openWhatCounts() {
  window.dispatchEvent(new Event(WHAT_COUNTS_EVENT));
}
