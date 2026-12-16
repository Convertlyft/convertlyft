// Pure math behind the Paths and Sessions pages: pogo-stick pairs, the share
// of a move, session filters and timeline times. The rest of the Paths page is
// pathsPage.js (redesign, app audit 2026-09-30).
// No fetches, no JSX — seam-tested in tests/pathInsights.test.ts.

// ---- Paths ----------------------------------------------------------------

// WHEN BACK-AND-FORTH IS A LEAK. The line is amber, and amber means leak, so a
// pair seen both ways is only called bouncing when both of these hold. Read-only
// production query, 60 days to 2026-10-05, every pair seen both ways:
// - POGO_MIN_MOVES: each way, at least this many moves. One session made at most
//   4 moves one way between the same two pages, so 20 is at least 5 sessions
// [removed when published: a note that named a real site or a private business detail]
//   and 2 + 1 pairs, which drew the amber line before.
// - POGO_RETURN_SHARE: of ALL moves leaving the page people go back from, at
//   least this share go back to the other page. Ordinary browsing returns a lot:
// [removed when published: a note that named a real site or a private business detail]
//   page's moves back to the collection (10 pairs with 20+ moves each way), and
// [removed when published: a note that named a real site or a private business detail]
//   25 of 41 (61%), has a 95% interval up to 74%, so the line sits above it.
export const POGO_MIN_MOVES = 20;
export const POGO_RETURN_SHARE = 0.75;

// Pairs where A→B and B→A both appear and pass the rule above. `a` is the
// heavier direction, so B→A is the return; `outB` is every move leaving B in
// the range (the server's movesOut). No total for B → no claim. By total desc.
export function pogoPairs(transitions, movesOut) {
  const byKey = new Map();
  for (const t of transitions ?? []) byKey.set(`${t.from}\u0000${t.to}`, t.n);
  const seen = new Set();
  const pairs = [];
  for (const t of transitions ?? []) {
    const back = byKey.get(`${t.to}\u0000${t.from}`);
    if (back == null) continue;
    const key = [t.from, t.to].sort().join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    const [a, b, n1, n2] = t.n >= back ? [t.from, t.to, t.n, back] : [t.to, t.from, back, t.n];
    const outB = movesOut?.[b];
    if (!(outB > 0) || n2 < POGO_MIN_MOVES || n2 / outB < POGO_RETURN_SHARE) continue;
    pairs.push({ a, b, n1, n2, outB, retPct: Math.round((n2 / outB) * 100), total: n1 + n2 });
  }
  return pairs.sort((x, y) => y.total - x.total);
}

const full = (n) => n.toLocaleString('en-US');

// One back-and-forth pair, in words, with the numbers it rests on.
export function pogoText(p) {
  return `${p.a} ↔ ${p.b}: ${full(p.n2)} of the ${full(p.outB)} moves leaving ${p.b} go to ${p.a} (${p.retPct}%)`;
}

// Each transition plus its share of ALL moves leaving its From page in the
// range: `movesOut` from the server. The 25 rows shown are not the
// denominator (that read 87% where the truth was 65%). No total → null.
export function withSourceShare(transitions, movesOut) {
  return (transitions ?? []).map((t) => {
    const outbound = movesOut?.[t.from] > 0 ? movesOut[t.from] : null;
    return { ...t, outbound, sharePct: outbound ? Math.round((t.n / outbound) * 100) : null };
  });
}

// The counts behind one row's share, for its hover text; null without a total.
export function shareText(t) {
  if (t.sharePct == null) return null;
  return `${full(t.n)} of the ${full(t.outbound)} moves leaving ${t.from} go to ${t.to} (${t.sharePct}%)`;
}

// ---- Sessions -------------------------------------------------------------

// Humanized engaged time; '—' when unknown.
export function fmtEngagedMs(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}

// The Sessions list's filters, sort and marks run on the server now, across the
// whole range (sessions-sql.mjs, internals/sessionsPage.js, internals/visitSteps.js).

// Factual platform label for a click-id kind (packages/db ENTRY_CLICK_ID_KINDS).
const CLICK_ID_LABELS = {
  gclid: 'Google ads click',
  gbraid: 'Google ads click',
  wbraid: 'Google ads click',
  fbclid: 'Meta ads click',
  msclkid: 'Microsoft ads click',
  ttclid: 'TikTok ads click',
};
export function clickIdLabel(kind) {
  if (!kind) return null;
  return CLICK_ID_LABELS[kind] ?? 'Paid click';
}


// ---- Timeline times -------------------------------------------------------

const toSec = (t) => {
  const m = /^(\d{2}):(\d{2}):(\d{2})$/.exec(t ?? '');
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
};

const fmtElapsed = (sec) => {
  if (sec < 60) return `+${sec}s`;
  if (sec < 3600) return `+${Math.floor(sec / 60)}m ${sec % 60}s`;
  return `+${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
};

// Elapsed-since-first-event label per event, plus the event's date when the
// session crosses midnight (times only carry HH:MM:SS — a clock that goes
// backwards means the next day). `startedAt` is 'YYYY-MM-DD HH:MM'; without
// it the date is unknowable and stays null.
export function timelineTimes(events, startedAt) {
  const startDate = /^(\d{4})-(\d{2})-(\d{2})/.exec(startedAt ?? '');
  let dayOffset = 0;
  let prev = null;
  let base = null;
  return (events ?? []).map((e) => {
    const sec = toSec(e.t);
    if (sec == null) return { elapsed: null, day: null };
    if (prev != null && sec < prev) dayOffset += 1;
    prev = sec;
    const abs = sec + dayOffset * 86400;
    if (base == null) base = abs;
    let day = null;
    if (dayOffset > 0 && startDate) {
      const d = new Date(Date.UTC(Number(startDate[1]), Number(startDate[2]) - 1, Number(startDate[3]) + dayOffset));
      day = d.toISOString().slice(0, 10);
    }
    return { elapsed: fmtElapsed(abs - base), day };
  });
}
