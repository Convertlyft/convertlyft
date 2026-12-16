import { describe, expect, it } from 'vitest';
import { NOTHING_ON_FILE, usedFrom, usedReceipt } from '../lib/ask-used.ts';

/**
 * D17 — WHAT AN ANSWER DREW ON, AS A RECEIPT RATHER THAN A QUOTE.
 *
 * An answer that used a note used to quote it word for word. The answer got
 * longer without getting more informative, and an old note's numbers were
 * re-published as though this turn had just read them.
 */
const rows = [
  { id: 'n1', kind: 'decision', statement: 'We never discount.', author: 'owner' as const },
  { id: 'n2', kind: 'preference', statement: 'Short answers.', author: 'ask' as const },
  { id: 'n3', kind: 'finding', statement: 'The tag has not sent since 27 Aug.', author: 'ask' as const },
];

describe('what the turn records', () => {
  it('records ids, not text', () => {
    // Text stored here would re-create the problem one layer down: a turn read
    // back in six months would show the words as they were, beside figures
    // that have moved. An id resolves to what the note says NOW.
    const used = usedFrom(rows);
    expect(used.notes).toEqual(['n1', 'n2', 'n3']);
    expect(JSON.stringify(used)).not.toContain('We never discount');
  });

  it('separates the findings, because a finding carries evidence', () => {
    expect(usedFrom(rows).findings).toEqual(['n3']);
  });

  it('records nothing when it drew on nothing', () => {
    expect(usedFrom([])).toEqual({ notes: [], findings: [] });
  });
});

describe('the receipt the owner reads', () => {
  it('counts what was used and splits it three ways', () => {
    const receipt = usedReceipt(rows);
    expect(receipt.line).toBe('Used 3 notes');
    expect(receipt.groups.map((g) => g.label)).toEqual([
      'What you told Ask',
      'What Ask noted',
      'What this site already concluded',
    ]);
    expect(receipt.groups[0]?.statements).toEqual(['We never discount.']);
  });

  it('says one note in the singular', () => {
    expect(usedReceipt([rows[0]!]).line).toBe('Used 1 note');
  });

  it('drops a group with nothing in it rather than showing it empty', () => {
    const receipt = usedReceipt([rows[0]!]);
    expect(receipt.groups).toHaveLength(1);
    expect(receipt.groups.map((g) => g.label)).not.toContain('What Ask noted');
  });

  it('says plainly when nothing was on file, because nothing is an answer', () => {
    // Saying nothing at all reads as a step that was skipped rather than a
    // step that found nothing.
    const receipt = usedReceipt([]);
    expect(receipt.count).toBe(0);
    expect(receipt.line).toBe(NOTHING_ON_FILE);
    expect(receipt.groups).toEqual([]);
  });

  it('carries no figure of its own', () => {
    // The receipt says WHAT was used, never what it said about numbers. The
    // only numeral in it is the count, which is a count of rows this turn
    // read — not a measurement of the site.
    const receipt = usedReceipt(rows);
    expect(receipt.line).toMatch(/^Used \d+ notes?$/);
  });
});
