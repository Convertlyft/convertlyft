/**
 * WHAT COUNTS AS A MENTION — the one answer, read by both sides (S20).
 *
 * The AI visibility pull exists twice on purpose: the owner can press it, and
 * once a month it runs itself. The PRESS lives in `seo-actions-paid.mjs`, which
 * is this service's own `.mjs` client; the SCHEDULE lives in
 * `lib/ai-visibility-run.ts`, because the crons are TypeScript. Neither can
 * import the other.
 *
 * So the rule that decides the only thing worth deciding here lives in this
 * file, which both can import, rather than being written twice. Two copies
 * would agree on the day they were written and disagree on the first day either
 * was touched — and the owner would then read one answer on the screen and the
 * other in the weekly email, with nothing to say which was right.
 *
 * THE RULE ITSELF, AND WHY IT IS NOT THE VENDOR'S. There is no `mentioned` flag
 * on an item. The search matched the domain SOMEWHERE in the record, which is
 * not the same as the brand being visible to whoever asked. A mention is the
 * site named in the answer a person reads, or cited in the sources beside it.
 * Anything weaker is the panel talking about the trade without the brand in it,
 * and that is the finding this lane exists to report — reading it as a mention
 * because the question was relevant reports the exact opposite.
 */

/** Sources kept per answer. The vendor returns more; the room shows a list, not
 *  a corpus, and an unbounded array goes into a jsonb column. */
export const AI_MENTION_SOURCE_CAP = 20;

/** Answer text kept per row, for the room's excerpt. */
export const AI_MENTION_EXCERPT_CHARS = 500;

function strOrNull(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  return s === '' ? null : s;
}

/**
 * One vendor item as the row we store.
 *
 * `query` is the domain as it was sent — lowercased by the caller, because that
 * is the string the vendor was asked about and the one a match must be made
 * against.
 */
export function mentionRow(query, item) {
  const sources = (Array.isArray(item?.sources) ? item.sources : [])
    .slice(0, AI_MENTION_SOURCE_CAP)
    .map((s) => ({ domain: strOrNull(s?.domain), url: strOrNull(s?.url), title: strOrNull(s?.title) }));
  const answer = strOrNull(item?.answer);
  const needle = String(query ?? '').toLowerCase();
  const mentioned =
    needle !== '' &&
    (sources.some((s) => (s.domain ?? '').toLowerCase().includes(needle)) ||
      (answer?.toLowerCase().includes(needle) ?? false));
  return {
    // UNKNOWN, NOT A GUESS. A missing platform is a gap in the vendor's
    // record, and filling it with the one we asked most often would put a
    // name on a row nobody named.
    platform: (strOrNull(item?.platform) ?? 'unknown').toLowerCase(),
    question: strOrNull(item?.question),
    mentioned,
    sources,
    excerpt: answer?.slice(0, AI_MENTION_EXCERPT_CHARS) ?? null,
  };
}

/** Every item across every result block, as rows. The vendor nests items under
 *  `result[].items`, and a block with none contributes none. */
export function mentionRows(query, results) {
  return (Array.isArray(results) ? results : [])
    .flatMap((r) => (Array.isArray(r?.items) ? r.items : []))
    .map((item) => mentionRow(query, item));
}

/**
 * U10 — WHAT THE PROVIDER SENT, KEPT WITH THE PULL (`raw_reply`, 0217).
 *
 * Five paid checks stored no answers and nothing else, so "the panel had no
 * answers" and "our reader dropped them" cannot be told apart without buying
 * another. From now on the pull keeps the task's result blocks as sent and how
 * many tasks came back empty. Stored, never rendered: it is third-party text.
 * A reply larger than the cap keeps its counts and its first row instead, so
 * one huge answer cannot bloat the row, and the question stays answerable.
 */
export const AI_RAW_REPLY_CHARS = 200_000;

export function rawReplyForStorage(posted) {
  const results = Array.isArray(posted?.results) ? posted.results : [];
  const emptyTasks = Array.isArray(posted?.emptyTasks) ? posted.emptyTasks.length : 0;
  const whole = JSON.stringify(results);
  if (whole.length <= AI_RAW_REPLY_CHARS) return { results, emptyTasks };
  const items = results.flatMap((r) => (Array.isArray(r?.items) ? r.items : []));
  const first = items[0] ?? null;
  return {
    truncated: true,
    chars: whole.length,
    emptyTasks,
    counts: results.map((r) => ({
      total_count: r?.total_count ?? null,
      items_count: r?.items_count ?? null,
      items: Array.isArray(r?.items) ? r.items.length : null,
    })),
    firstItem: first && JSON.stringify(first).length <= AI_RAW_REPLY_CHARS ? first : { keys: first ? Object.keys(first) : [] },
  };
}
