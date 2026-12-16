// CVL-388 "KEEP YOUR OWN VISITS OUT" (owner story 2026-10-19). Home asks once per browser, in the signed-in app:
// the tag cannot tell the owner from a customer (our cookie never reaches their site, and guessing from an IP
// [removed when published: a note that named a real site or a private business detail]
// (/connect/errors/device-marks, packages/db/src/device-marks.ts) and opens it on the site in a new tab; whether
// it took is what ingest says (last_seen_at), never assumed. Undo is the same Remove as Settings → Kept out.

/** localStorage key: this browser said "not now" for this site. */
export const KEEP_OUT_DISMISSED = (ws) => `cvl-keep-out-dismissed:${ws}`;

/**
 * What the banner shows, or null.
 * @param {{ marks: Array<{ id: string, lastSeenAt: string|null }>, mayMark: boolean,
 *   dismissed: boolean, minted: string|null }} s  minted = the mark this browser just made, if any
 */
export function keepOutBanner({ marks, mayMark, dismissed, minted }) {
  if (!mayMark) return null;
  if (minted) {
    // The list leaves out removed marks, so after Undo this one is simply gone.
    const mark = marks.find((m) => m.id === minted);
    if (!mark) return null;
    return mark.lastSeenAt ? { kind: 'kept', id: minted, lastSeen: mark.lastSeenAt } : { kind: 'waiting', id: minted };
  }
  return dismissed ? null : { kind: 'ask' };
}
