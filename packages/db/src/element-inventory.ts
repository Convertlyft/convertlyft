/**
 * WHAT IS ACTUALLY ON THE PAGE — extracted from replay snapshots, not guessed.
 *
 * WHY THIS EXISTS, AND WHY IT IS URGENT RATHER THAN NICE. `cvl_draft_swap` is
 * already shipped: Ask can write a swap. A swap needs a CSS selector, and until
 * this file there was no source of real ones — so the model would have had to
 * INVENT a selector against a page it has never seen. A swap pointed at an
 * element that does not exist lands silently in `missed`, which nothing
 * currently watches. That is the failure D11 was written to prevent, and it is
 * live the moment a verb can write a swap.
 *
 * WHY REPLAY RATHER THAN A NEW BEACON. The tag already captures a full
 * serialized DOM (`packages/tracker/src/replay-serialize.ts`) with masking
 * [removed when published: a note that named a real site or a private business detail]
 * A second collection path would be bytes on the critical path the swap design
 * fights to keep clear, would scale with TRAFFIC rather than with PAGES, and
 * would be a second place to get PII wrong. This scales with pages, costs a
 * visitor nothing, and inherits the masking decisions already made.
 *
 * WHAT IT REFUSES TO OFFER, because a selector that cannot be swapped is worse
 * than none:
 *
 *   - anything inside a `no-capture` container (`skipped: true`) — we were told
 *     not to look at it, and a swap there would be changing what we agreed not
 *     to read;
 *   - MASKED text, which the serializer writes as `▢<length>`. Masked means
 *     personal. A swap must never target it and a sample must never quote it;
 *   - `<script>`, `<style>` and friends, which `refuseSwap` refuses server-side
 *     anyway — offering them would produce a proposal doomed at save;
 *   - anything with no stable handle: no id, no class, and no tag worth naming.
 *
 * See `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` D11 and §6.5.
 */

/** A serialized node, as `replay-serialize.ts` writes it. */
export interface SnapshotNode {
  t?: string;
  tag?: string;
  id?: string;
  class?: string;
  v?: string;
  c?: SnapshotNode[];
  skipped?: boolean;
}

export interface PageElement {
  /** A selector the swap engine can use. */
  readonly selector: string;
  readonly tag: string;
  /** A short, unmasked sample of what a visitor reads there. */
  readonly text: string;
}

/** Elements a swap may never point at — `refuseSwap` refuses these server-side,
 *  so offering one would be proposing something that cannot be saved. */
const NEVER = new Set(['script', 'style', 'noscript', 'svg', 'path', 'head', 'meta', 'link', 'title', 'iframe']);

/** Where words live. A swap changes what a visitor READS, so the inventory is
 *  text-bearing elements and not the boxes around them. */
const WORDY = new Set(['h1', 'h2', 'h3', 'h4', 'p', 'a', 'button', 'span', 'li', 'strong', 'em', 'label']);

/** Masked text is written `▢<length>` by the serializer. */
const MASKED = /^▢\d+$/;

const MAX_TEXT = 80;

/**
 * The selector for a node, or null when it has no stable handle.
 *
 * PREFERS AN ID, then a tag with up to two classes. It deliberately does NOT
 * build an nth-of-type path: a positional selector is stable only until
 * somebody adds a sibling, and a swap that silently starts changing the wrong
 * element is worse than one that never applies. Fewer, sturdier candidates.
 */
export function selectorFor(node: SnapshotNode): string | null {
  const tag = (node.tag ?? '').toLowerCase();
  if (!tag || NEVER.has(tag)) return null;
  if (node.id) {
    // An id starting with a digit, or carrying a colon (Tailwind, Angular), is
    // not a valid bare `#id` selector — skip rather than emit one that throws
    // in querySelector and takes the whole plan down with it.
    return /^[A-Za-z_][\w-]*$/.test(node.id) ? `#${node.id}` : null;
  }
  const classes = (node.class ?? '')
    .split(/\s+/)
    .filter((c) => c !== '' && /^[A-Za-z_][\w-]*$/.test(c))
    .slice(0, 2);
  if (classes.length === 0) return null;
  return `${tag}.${classes.join('.')}`;
}

/** The direct, unmasked text of a node — not its descendants'. A swap replaces
 *  an element's text, so what matters is the text it owns. */
function ownText(node: SnapshotNode): string {
  const parts: string[] = [];
  for (const child of node.c ?? []) {
    if (child.t !== 'text') continue;
    const value = (child.v ?? '').trim();
    if (value === '' || MASKED.test(value)) continue;
    parts.push(value);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

/**
 * Walk one snapshot and return the elements a swap could point at, most
 * prominent first (headings before paragraphs), deduplicated by selector.
 */
export function extractElements(root: SnapshotNode | null | undefined, limit = 40): PageElement[] {
  const found = new Map<string, PageElement>();
  const walk = (node: SnapshotNode | null | undefined): void => {
    if (!node || found.size >= limit) return;
    // A no-capture container was excluded from the recording deliberately;
    // walking into it would recover what the site asked us not to keep.
    if (node.skipped) return;
    const tag = (node.tag ?? '').toLowerCase();
    if (NEVER.has(tag)) return;
    if (WORDY.has(tag)) {
      const text = ownText(node);
      const selector = text === '' ? null : selectorFor(node);
      if (selector && !found.has(selector)) found.set(selector, { selector, tag, text });
    }
    for (const child of node.c ?? []) walk(child);
  };
  walk(root);
  const rank = (tag: string): number => (WORDY.has(tag) ? ['h1', 'h2', 'h3', 'h4', 'button', 'a', 'p'].indexOf(tag) : 99);
  return [...found.values()].sort((a, b) => {
    const ra = rank(a.tag);
    const rb = rank(b.tag);
    return (ra === -1 ? 50 : ra) - (rb === -1 ? 50 : rb);
  });
}

/**
 * The elements a workspace's recent recordings show on one path.
 *
 * READ ON DEMAND, FROM THE NEWEST FEW CHUNKS, and deliberately not
 * materialised yet. §6.5's `page_elements` table is the right home once
 * something reads this often — a nightly extraction over 232MB of chunks — but
 * a table maintained by a worker that cannot currently deploy (the Railway
 * credential, §13) would be a table nobody fills. This answers from what is
 * already stored, now, and the extractor moves behind the table unchanged when
 * the worker can run.
 *
 * FIRST FRAME ONLY. A recording's first chunk carries the full snapshot;
 * everything after it is mutations. Reading more chunks would cost far more
 * bytes to learn about a page whose STRUCTURE barely differs between visitors.
 */
export async function elementsOnPath(
  db: { query<T>(sql: string, params?: unknown[]): Promise<T[]> },
  workspaceId: string,
  path: string,
  limit = 25,
): Promise<PageElement[]> {
  const rows = await db.query<{ payload: string }>(
    `SELECT c.payload
       FROM replay_chunks c
      WHERE c.workspace_id = $1
        AND c.seq = 0
        AND ($2::text IS NULL OR c.payload LIKE '%' || $2 || '%')
      ORDER BY c.occurred_at DESC
      LIMIT 8`,
    [workspaceId, path || null],
  );
  const seen = new Map<string, PageElement>();
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.payload);
    } catch {
      // A chunk we cannot parse is a chunk we skip. One malformed payload must
      // not cost the whole inventory.
      continue;
    }
    const dom = (parsed as { dom?: SnapshotNode; events?: Array<{ dom?: SnapshotNode }> })?.dom
      ?? (parsed as { events?: Array<{ dom?: SnapshotNode }> })?.events?.find((e) => e?.dom)?.dom;
    for (const found of extractElements(dom, limit)) {
      if (!seen.has(found.selector)) seen.set(found.selector, found);
      if (seen.size >= limit) break;
    }
    if (seen.size >= limit) break;
  }
  return [...seen.values()];
}
