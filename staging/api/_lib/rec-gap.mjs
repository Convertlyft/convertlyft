/**
 * CVL-1075 (owner 4 Dec 2026, Vercel cost fix 2): the session recorder's upload gap trial.
 *
 * Set per workspace in `workspaces.tracker_config.rec_gap` = { "ms": 10000, "pct": 50 }, written only by the
 * Orchestrator's booked UPDATE (a jsonb || merge). /api/replay/rec answers every stored upload of such a site with
 * `gap:<ms>`: the floor under the recorder's timed gap from its second upload on (vendor clarity upload.ts), or `gap:0`
 * for a visit outside the trial's arm, for pct 0 (the rollback, on the very next upload) and for a malformed value.
 * A site with no `rec_gap` gets no line: its answers are exactly as before the trial.
 *
 * The arm: the first byte of the visit's session id (a uuid v4: random) below pct × 2.56. Stable on every page of the
 * visit, and the same test in SQL on the stored id: ('x'||left(session_id,2))::bit(8)::int < pct * 2.56.
 */
export function recGapLine(v, session) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return '';
  const { ms, pct } = v;
  const on = Number.isInteger(ms) && ms >= 1000 && ms <= 30_000 && typeof pct === 'number' && pct > 0 && pct <= 100;
  return `gap:${on && parseInt(String(session ?? '').slice(0, 2), 16) < pct * 2.56 ? ms : 0}`; // not hex: NaN, never below
}
