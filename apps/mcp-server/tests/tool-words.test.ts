import { describe, expect, it } from 'vitest';
import { CONNECTION_WORDS, PROVIDER_WORDS, TAG_WORDS } from '../lib/tools/core';
import { CHANNEL_WORDS, FUNNEL_KIND_WORDS } from '../lib/tools/data';
import { RANK_WORDS, TIER_WORDS } from '../lib/tools/seo';
import { MEMORY_WORDS, PROPOSAL_WORDS } from '../lib/tools/work';
import { NOT_SORTED_WHY, PAGE_TYPE_NAMES, STATUS_NAMES } from '../lib/tools/page-types';
import { NOT_SORTED_REASONS, PAGE_TYPES, PAGE_TYPE_STATUSES } from '../../../packages/db/src/page-types/types';
import { MEMORY_KINDS } from '../../../packages/db/src/agent-memory';
import { PROPOSAL_STATUSES } from '../../../packages/db/src/proposals';
import { RANK_INTENT_STATUSES } from '../../../packages/db/src/seo-rank-intents';
import { COMPETITOR_TIERS } from '../../../packages/db/src/seo-competitors';
import { SWAP_TERMS } from '../../../packages/db/src/swaps';

/**
 * THE WORDS A READER PUBLISHES FOR A STORED STATE.
 *
 * A tool here returns rows whose state columns are machine tokens —
 * `needs_reauth`, `queued_for_approval`, `fix_in_review`, `not_seen`. Ask
 * cites those rows, and the narration is required to quote a citation
 * VERBATIM, so a token in a citation becomes a token in a sentence. Measured
 * on staging twice: "The tracking tag is **no**" and "so no and disconnected
 * show access".
 *
 * The fix is not a mapping in the projection — that would be the citation
 * layer writing owner-facing copy about a state it did not measure. The reader
 * that read the column publishes the PHRASE beside it, and the projection
 * cites the phrase. These tables are those phrases.
 *
 * TWO PROPERTIES, and this file exists for the first one. A table that has
 * drifted behind its enum does not throw: the phrase comes back undefined, the
 * field is absent, and the citation is silently DROPPED. An owner then reads
 * an answer with a row missing and nothing anywhere says why. So every table
 * is asserted TOTAL over the enum it words, against the enum's own
 * declaration, not against a copy of it.
 */

/** A snake_case machine token: two or more lowercase runs joined by `_`. */
const MACHINE = /^[a-z0-9]+(_[a-z0-9]+)+$/;
/** A word that is an answer to a question nobody asked in the sentence. */
const BARE = /^(yes|no|none|off|on|true|false)$/i;

const TABLES: ReadonlyArray<readonly [string, Record<string, string>]> = [
  ['CONNECTION_WORDS', CONNECTION_WORDS],
  ['PROVIDER_WORDS', PROVIDER_WORDS],
  ['TAG_WORDS', TAG_WORDS],
  ['CHANNEL_WORDS', CHANNEL_WORDS],
  ['FUNNEL_KIND_WORDS', FUNNEL_KIND_WORDS],
  ['RANK_WORDS', RANK_WORDS],
  ['TIER_WORDS', TIER_WORDS],
  ['MEMORY_WORDS', MEMORY_WORDS],
  ['PROPOSAL_WORDS', PROPOSAL_WORDS],
  ['PAGE_TYPE_NAMES', PAGE_TYPE_NAMES],
  ['STATUS_NAMES', STATUS_NAMES],
  ['NOT_SORTED_WHY', NOT_SORTED_WHY],
];

describe('every word table is total over the enum it words', () => {
  const keys = (table: Record<string, string>): string[] => Object.keys(table).sort();

  // guard: CVL-1062 removed cvl_board_list, the one reader of BOARD_WORDS, so the table and its two checks went with it.
  it('PROPOSAL_WORDS words every state of the approval queue', () => {
    expect(keys(PROPOSAL_WORDS)).toEqual([...PROPOSAL_STATUSES].sort());
  });

  it('MEMORY_WORDS words every kind a memory row can be', () => {
    expect(keys(MEMORY_WORDS)).toEqual([...MEMORY_KINDS].sort());
  });

  it('CONNECTION_WORDS words all three connection states', () => {
    expect(keys(CONNECTION_WORDS)).toEqual(['connected', 'disconnected', 'needs_reauth']);
  });

  it('TIER_WORDS words every competitor tier', () => {
    expect(keys(TIER_WORDS)).toEqual([...COMPETITOR_TIERS].sort());
  });

  /**
   * `SEO_RANK_SQL` serves `status in ('ranked', 'not_seen', 'missing')`, so
   * those three are what a positions row can carry. `pending` and `posted` are
   * real members of the enum and are deliberately UNWORDED: they describe a
   * check still in flight, which never reaches this reader, and a phrase for a
   * state the reader cannot observe would be a state we invented.
   */
  it('RANK_WORDS words exactly the standings the stored query can return', () => {
    expect(keys(RANK_WORDS)).toEqual(['missing', 'not_seen', 'ranked']);
    for (const status of Object.keys(RANK_WORDS)) {
      expect(RANK_INTENT_STATUSES as readonly string[]).toContain(status);
    }
  });

  /**
   * The channel vocabulary the swap builder offers is the one the tag writes,
   * so it is the list to be total over. Two more can reach a stored session
   * and are worded here: `ai_referral` (the user-agent branch in
   * packages/tracker/src/channel.ts) and `unknown`, which is this reader's own
   * `COALESCE(entry_channel, 'unknown')` and means the column was never set.
   */
  it('CHANNEL_WORDS words every channel a session can carry', () => {
    for (const channel of SWAP_TERMS.channel.options) expect(CHANNEL_WORDS[channel]).toBeDefined();
    expect(CHANNEL_WORDS.ai_referral).toBeDefined();
    expect(CHANNEL_WORDS.unknown).toBeDefined();
  });

  it('FUNNEL_KIND_WORDS words both kinds a funnel can be', () => {
    expect(keys(FUNNEL_KIND_WORDS)).toEqual(['stage_model', 'steps']);
  });

  it('cvl_page_types words every page type, status and not-sorted reason (PT18)', () => {
    expect(keys(PAGE_TYPE_NAMES)).toEqual([...PAGE_TYPES].sort());
    expect(keys(STATUS_NAMES)).toEqual([...PAGE_TYPE_STATUSES].sort());
    expect(keys(NOT_SORTED_WHY)).toEqual([...NOT_SORTED_REASONS].sort());
  });
});

describe('every phrase a reader publishes can be spoken mid-sentence', () => {
  it.each(TABLES)('%s carries no machine token and no bare yes or no', (_name, table) => {
    for (const [stored, phrase] of Object.entries(table)) {
      expect(phrase, stored).not.toMatch(MACHINE);
      expect(phrase, stored).not.toMatch(BARE);
      expect(phrase.trim(), stored).not.toBe('');
    }
  });

  /** The point of the exercise, stated as the sentence an owner would read. */
  it('the four states that shipped as tokens now read as English', () => {
    expect(`The keyword is ${RANK_WORDS.not_seen}.`).toBe(
      'The keyword is not seen in the results we checked.',
    );
    expect(`Google Search Console ${CONNECTION_WORDS.needs_reauth}.`).toBe(
      'Google Search Console needs reconnecting.',
    );
    expect(`The change is ${PROPOSAL_WORDS.queued_for_approval}.`).toBe(
      'The change is waiting for your approval.',
    );
  });
});
