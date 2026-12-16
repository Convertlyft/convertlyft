/**
 * WHAT AN EVIDENCE CLASS MEANS — said once.
 *
 * Four copies of this vocabulary shipped and they did not agree about the
 * THING, not the phrasing. `indexed` was "read from our records for this site"
 * in the Ask card and on the public share page, and "read from what the search
 * index reports" in the chat answer and the fix prompt. An owner reading the
 * same class in two rooms was told two different things about where a number
 * came from.
 *
 * PLAIN JAVASCRIPT, AND THAT IS DELIBERATE. Three surfaces read it: the
 * dashboard bundle, the fix prompt, and the public share page — which is a
 * Vercel function under `staging/` that imports a VENDORED copy of this exact
 * file (`scripts/build-staging.mjs`, beside the `locations.js` precedent). A
 * TypeScript module could not be vendored into that function, and a hand-kept
 * literal on the share page is what produced the disagreement in the first
 * place.
 *
 * NOT MOVED TO `packages/tools`, though the MCP server and the digest also
 * name this closed list. That would be the better home and it is a real gap:
 * `apps/mcp-server/lib/registry.ts` and `packages/db/src/insight/external.ts`
 * each re-declare the three names. Moving it needs the TS/JS boundary above
 * resolved first, and doing it under an SEO ticket would put a shared package
 * in the staging bundle's path with nothing testing that.
 *
 * THE LIST IS CLOSED. `measured` / `indexed` / `modelled`, and `CLAUDE.md`
 * keeps it closed: a fourth class is a change to the product's claim
 * vocabulary, not a copy edit. Surfaces that can produce something outside it
 * (the Ask card's `exploratory`, the digest's `platform-reported`) keep those
 * definitions next to the code that produces them.
 *
 * THE WORDING HAS TO BE TRUE OF EVERY PRODUCER, and the first attempt was not.
 * It said `indexed` meant "not from your visitors", which is true of a crawl
 * and a search index and FALSE of `cvl_replays_list`, `cvl_funnels_list`,
 * `cvl_sessions_search` and every other tool that reads back our own record of
 * what visitors did — twenty-two of the twenty-five live producers of this
 * class. What all of them share is not where the record came from; it is that
 * the answer was READ BACK from something already written down, rather than
 * counted for the question asked.
 *
 * The words are LOWERCASE FRAGMENTS, because most consumers set them
 * mid-sentence. `evidenceSentence` is the standalone form, derived rather than
 * written twice.
 */

/** The closed list, in the order the honesty rules give it. */
export const EVIDENCE_CLASSES = ['measured', 'indexed', 'modelled'];

export const EVIDENCE_WORDS = Object.freeze({
  measured: "counted from this site's own events",
  indexed: 'read back from a record that already existed, not counted for this question',
  modelled: 'estimated, not counted',
});

/** The same definition as a standalone sentence, for the surfaces that show it
 *  on its own line rather than inside one. */
export function evidenceSentence(cls) {
  const words = EVIDENCE_WORDS[cls];
  if (!words) return '';
  return `${words[0].toUpperCase()}${words.slice(1)}.`;
}

/**
 * The ONE-WORD chip beside a figure.
 *
 * `indexed` is deliberately not the word "indexed". Decision 10 (G2-Q6): to an
 * owner "indexed" means Google has the page, which is exactly the claim none of
 * these producers can make. The class keeps its name in the payload, where the
 * reader is a machine; the chip says what a person can act on.
 */
export const EVIDENCE_CHIP = Object.freeze({
  measured: 'measured',
  indexed: 'on record',
  modelled: 'estimated',
});

/**
 * The chip on a crawl fact.
 *
 * "crawled ‹date›", never "indexed ‹date›" (G2-Q6). A crawl fact IS the
 * `indexed` class, and the chip is still not that word. Takes whatever the
 * read path hands it: an ISO string, Postgres's `2026-09-23 15:29:57+00`, or a
 * Date. Anything it cannot read a day out of says "crawled" and no date,
 * rather than a date it guessed.
 */
export function crawlChip(isoDate) {
  const day =
    typeof isoDate === 'string'
      ? isoDate.slice(0, 10)
      : isoDate instanceof Date
        ? isoDate.toISOString().slice(0, 10)
        : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'crawled';
  // The SEO room's one date format: "crawled 7 Oct 2026".
  const [y, m, d] = day.split('-').map(Number);
  return `crawled ${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
}

/** The chip on a model answer. No vendor name: the owner is being told how sure
 *  we are, not who we bought it from. Rendered by S12 and S25, which are the
 *  tickets that give the model a surface; it is defined here so those tickets take
 *  the wording rather than inventing a second one. */
export const CLASSIFIER_CHIP = 'estimated';
