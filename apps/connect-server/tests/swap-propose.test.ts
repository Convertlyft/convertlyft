import { describe, expect, it } from 'vitest';
import { parseProposals, proposeBrief, proposeSpine, proposeSwapCopy, screenProposals } from '../lib/swap-propose.ts';

/**
 * G8 (SPEED-SCALE-BUILD) — AI-proposed wording. The model only proposes; every
 * proposal is screened (swap refusals, banned words, invented numbers) and
 * nothing is saved or made live here.
 */

const CTX = { original: 'Start your free trial', selector: '#trial' };

describe('reading and screening proposals', () => {
  it('reads the numbered lines, at most three, without quotes', () => {
    expect(parseProposals('Here you go:\n1. "Try it free"\n2) See how it works\n3. Start today\n4. Extra')).toEqual([
      'Try it free',
      'See how it works',
      'Start today',
    ]);
  });

  it('refuses a price, a banned word and a number the page did not say; keeps the rest', () => {
    const out = screenProposals(['Try it free', 'Now only $9.99', 'The best trial', 'Join 5,000 shops', 'Start your free trial'], CTX);
    expect(out.kept).toEqual(['Try it free']);
    expect(out.refused.map((r) => r.text)).toEqual(['Now only $9.99', 'The best trial', 'Join 5,000 shops']);
    expect(out.refused[2]?.because).toMatch(/number \(5,000\)/);
  });

  it('a number the original already carries may stay', () => {
    const out = screenProposals(['Try all 3 plans'], { original: 'See our 3 plans', selector: '#p' });
    expect(out.kept).toEqual(['Try all 3 plans']);
  });

  it('tells the model the rules and shows it the site\'s own words', () => {
    expect(proposeSpine()).toMatch(/Never mention a price/);
    expect(proposeBrief({ description: 'less pushy', original: 'Buy now', siteWords: ['Our story', 'Contact'] })).toContain('- Our story');
  });
});

describe('proposeSwapCopy', () => {
  it('without a model key, says so and suggests nothing', async () => {
    const out = await proposeSwapCopy({ env: {}, store: {} as never, fetchImpl: fetch }, { ws: 'w', description: 'x', original: 'Buy', selector: '#b', siteWords: [] });
    expect(out).toEqual({ ok: false, status: 503, error: 'No model key is configured on this deployment, so nothing can be suggested.' });
  });
});
