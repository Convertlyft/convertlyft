import { describe, expect, it } from 'vitest';
import { resolveOne } from '../lib/ask-resolve.ts';

/**
 * NAMING A RECORD WITHOUT SHOWING AN OWNER A UUID.
 *
 * The alternative — projecting ids as citations — puts our debugger in the
 * owner's evidence panel, which is the rule the gate's own refusal copy already
 * obeys when it names a label instead of `funnels.0_name`. See
 * `docs/design/AGENTIC-ASK-AND-EXPERIMENTS.md` §13.
 */

const rows = [
  { id: 'f-1', name: 'Checkout' },
  { id: 'f-2', name: 'Checkout (old)' },
  { id: 'f-3', name: 'Newsletter signup' },
];

describe('an exact name wins outright', () => {
  it('resolves it even when another name contains it', () => {
    expect(resolveOne(rows, 'Checkout', 'funnel').id).toBe('f-1');
  });

  it('does not care about case or surrounding space', () => {
    expect(resolveOne(rows, '  cHeCkOuT ', 'funnel').id).toBe('f-1');
  });
});

describe('a partial name resolves only when it is unambiguous', () => {
  it('resolves a unique containment match', () => {
    expect(resolveOne(rows, 'newsletter', 'funnel').id).toBe('f-3');
  });

  /* AMBIGUITY IS A REFUSAL, NEVER A BEST MATCH. Returning "the closest one" is
     how an agent renames the wrong funnel and the owner finds out from the row
     that changed. */
  it('refuses when several match, and names them so the next turn can ask', () => {
    expect(() => resolveOne(rows, 'check', 'funnel')).toThrow(/Several match/);
    try {
      resolveOne(rows, 'check', 'funnel');
    } catch (error) {
      const message = (error as Error).message;
      expect(message).toContain('“Checkout”');
      expect(message).toContain('“Checkout (old)”');
    }
  });

  it('refuses two rows sharing one name rather than taking the first', () => {
    const twins = [
      { id: 'a', name: 'Hero test' },
      { id: 'b', name: 'Hero test' },
    ];
    expect(() => resolveOne(twins, 'Hero test', 'swap')).toThrow(/cannot tell which/i);
  });
});

describe('the refusals are ones a model can act on', () => {
  it('lists what does exist when the name matches nothing', () => {
    expect(() => resolveOne(rows, 'basket', 'funnel')).toThrow(/no funnel called “basket”/);
    expect(() => resolveOne(rows, 'basket', 'funnel')).toThrow(/“Newsletter signup”/);
  });

  it('says the site has none at all, rather than listing an empty set', () => {
    expect(() => resolveOne([], 'anything', 'swap')).toThrow(/no swap at all yet/i);
  });

  it('asks for a name when given none', () => {
    expect(() => resolveOne(rows, '   ', 'funnel')).toThrow(/Say which funnel/);
  });

  /* The owner's word for the thing rides through, so the sentence reads as
     English rather than as a type name. */
  it('speaks the owner’s word for the record', () => {
    expect(() => resolveOne(rows, 'nope', 'board item')).toThrow(/no board item called/);
  });
});
