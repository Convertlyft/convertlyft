// THE SEAT YOU HOLD ON THE SITE ON SCREEN (CVL-388 S7, QA 2026-10-18). The roster
// (/workspaces) names the caller's role and rights per site, so the shell asks only for
// what this seat may read: a view-only member got a 403 on every billing read and the
// Ask feed, on every page. Same rule as packages/db members.ts hasRight: the owner holds
// every right; anyone else the ones granted.

/** The roster row for `ws`, or null while the roster has not landed. */
export const seatOf = (workspaces, ws) => (Array.isArray(workspaces) ? workspaces.find((w) => w.id === ws) : null) ?? null;

/** Whether this seat may use a read gated on `right`. No row yet: not yet (no guess).
 *  A row with no role is a roster from before this change: behave as before. */
export function mayUse(seat, right) {
  if (!seat) return false;
  if (seat.role === undefined) return true;
  return seat.role === 'owner' || (seat.rights ?? []).includes(right);
}
