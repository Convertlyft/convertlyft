import { useEffect, useState } from 'react';
import { connectCall } from './connect-call';

// CVL-916: whether AI at work is on for a site, asked once per site per page load (GET /connect/desk answers
// { on: true }, or 404 while the site's switch is off). A one-off read, not a live one, as SEO reports' is
// (seoReportsOn.js): the answer changes only when a flag is flipped, the menu is on every page of every site, and a
// live read would ask again on every window focus to hear 404 on all but the sites switched on.
// The room itself keeps its own read (components/desk/DeskPage.jsx), which tells "off" from "the read failed".
const asked = new Map();

/** The shared answer for `ws`. Off (404) is an answer and is kept; a failed read is off now and asked again next time. */
export function probeDeskOn(ws) {
  if (!asked.has(ws)) {
    asked.set(ws, connectCall(`/connect/desk?ws=${ws}`).then((res) => {
      if (res.status === 200) return res.body?.on === true;
      if (res.status === 404) return false;
      throw new Error('desk switch read failed');
    }).catch(() => { asked.delete(ws); return false; }));
  }
  return asked.get(ws);
}

export function resetDeskProbeForTesting() {
  asked.clear();
}

/** true / false once known; null while the first read is in flight. */
export function useDeskOn(ws) {
  const [on, setOn] = useState(null);
  useEffect(() => {
    if (!ws) return undefined;
    let live = true;
    probeDeskOn(ws).then((v) => { if (live) setOn(v); });
    return () => { live = false; };
  }, [ws]);
  return on;
}
