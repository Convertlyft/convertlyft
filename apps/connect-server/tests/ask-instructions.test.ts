import { describe, expect, it } from 'vitest';
import { instructionsSection } from '../lib/ask-notes.ts';
import { gateAnswer } from '../lib/ask-gate.ts';

/**
 * D14 — INSTRUCTIONS ARE GUIDANCE, AND NEVER EVIDENCE.
 *
 * The owner can tell Ask what matters and how to word things. What they
 * cannot do — even by accident, even by typing a number into a sentence — is
 * put a figure into an answer. The citation gate is what makes that true, and
 * this pins both halves: the brief says it, and the gate enforces it whatever
 * the brief says.
 */

describe('what the brief carries', () => {
  const rows = [
    { kind: 'decision', statement: 'We never discount.' },
    { kind: 'preference', statement: 'Short answers, no bullet lists.' },
  ];

  it('carries the owner rows, labelled by kind', () => {
    const section = instructionsSection(rows);
    expect(section).toContain('(decision) We never discount.');
    expect(section).toContain('(preference) Short answers, no bullet lists.');
  });

  it('tells the model out loud that none of it is a reading', () => {
    const section = instructionsSection(rows);
    expect(section).toMatch(/NOT a reading/);
    expect(section).toMatch(/not evidence/i);
  });

  it('adds nothing at all when the owner has told Ask nothing', () => {
    // A heading over no rows reads as a list that failed to load.
    expect(instructionsSection([])).toBe('');
  });
});

describe('a number typed into an instruction', () => {
  /** The readings this turn actually took. Nothing else may be cited. */
  const PAYLOAD = {
    'kpi.sessions': {
      id: 'kpi.sessions',
      value: '1,057',
      unit: 'count' as const,
      label: 'Sessions',
      evidence: 'measured' as const,
      tool: 'cvl_kpi',
      window: null,
      delta: null,
    },
  };

  it('is refused when the model echoes it as a figure', () => {
    // The owner wrote "our target is 400 orders a month" into an instruction,
    // and the model repeated the 400 as though it had read it somewhere.
    const out = gateAnswer('Your target of 400 orders is not being met.', PAYLOAD);
    expect(out.status, 'a number from an instruction was published as a figure').toBe('refused');
    expect(out.reason).toMatch(/numeral|digit/i);
  });

  it('still lets a real reading through, cited', () => {
    const out = gateAnswer('You had {{kpi.sessions}} sessions.', PAYLOAD);
    expect(out.status).not.toBe('refused');
  });
});
