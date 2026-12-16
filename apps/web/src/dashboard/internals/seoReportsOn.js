import { useEffect, useState } from 'react';
import { readJson } from './liveCache';

// CVL-540: whether SEO reports is on, read once per site per page load (/seo/reports?probe=1 answers only `on`).
// A one-off read, not a live one: the answer changes only when the flag is flipped, and a live read re-renders the
// shell. The sidebar shows the item from it; the page tells "off" (the default room) from "on, read failed" (an error).
const asked = new Map();

/** The shared answer for `ws`: one read per site per page load. A failed read is off now and asked again next time. */
export function probeSeoReportsOn(ws) {
  if (!asked.has(ws)) {
    asked.set(ws, readJson(`/seo/reports?ws=${ws}&probe=1`).then((d) => d?.on === true, () => { asked.delete(ws); return false; }));
  }
  return asked.get(ws);
}

export function resetSeoReportsProbeForTesting() {
  asked.clear();
}

/** true / false once known; null while the first read is in flight. */
export function useSeoReportsOn(ws) {
  const [on, setOn] = useState(null);
  useEffect(() => {
    if (!ws) return undefined;
    let live = true;
    probeSeoReportsOn(ws).then((v) => { if (live) setOn(v); });
    return () => { live = false; };
  }, [ws]);
  return on;
}
