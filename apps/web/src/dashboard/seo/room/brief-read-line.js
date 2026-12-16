// CVL-461 S16/S8 (seo_queue_lanes) — the Briefs step's words for a brief's read of its ranking pages, from the
// /seo/brief answer's readTime (apps/web/seo-brief-read.mjs; absent while the flag is off, and then nothing is said).

const dur = (s) => {
  const n = Math.max(0, Math.round(s));
  return n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${n % 60} s`;
};

/** While the read waits for a crawler slot: "Waiting for a crawler slot (42 s, 2 ahead)"; otherwise null. */
export function readWaitLine(readTime) {
  if (typeof readTime?.waitingSeconds !== 'number') return null;
  const ahead = typeof readTime.ahead === 'number' && readTime.ahead > 0 ? `, ${readTime.ahead} ahead` : '';
  return `Waiting for a crawler slot (${dur(readTime.waitingSeconds)}${ahead})`;
}

/** Once read: " in 41 s" — and " after 12 s waiting for a crawler slot" when it waited a second or more; '' otherwise. */
export function readDoneNote(readTime) {
  if (typeof readTime?.readSeconds !== 'number') return '';
  const waited = typeof readTime.queuedSeconds === 'number' && readTime.queuedSeconds >= 1
    ? ` after ${dur(readTime.queuedSeconds)} waiting for a crawler slot` : '';
  return ` in ${dur(readTime.readSeconds)}${waited}`;
}
