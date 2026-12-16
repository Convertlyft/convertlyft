// The dashboard's one date-and-time format (Billing, Install). Left from the
// Tasks board's helpers when the board folded into What to do (CVL-388 S9-3).

/** Timestamps arrive from the server as ISO strings; the local activity log
 *  still records epoch milliseconds. Both are real dates — take either. */
export function fmtDate(at) {
  // `new Date(null)` is the epoch, not an error — so a missing timestamp would
  // otherwise render as "Jan 1, 12:00 AM", which looks like a real date.
  if (at === null || at === undefined || at === '') return 'an unknown date';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return 'an unknown date';
  return (
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) +
    ', ' +
    d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
  );
}
