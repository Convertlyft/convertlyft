import { describe, expect, it } from 'vitest';
import { OPERATOR_MODEL_ROUTING, resolveRunModel, type OperatorRunClass } from '../../db/src/operator-routing';
import { asUntrustedData } from '../../db/src/untrusted';
import { NARRATE_USD_PER_TOKEN, narrateWorstUsd } from '../src/operator-narrate';

/**
 * CVL-712 (review finding 5, closes Q13): a run's narration costs at most two attempts, each at most the class's
 * output budget (max_tokens; OpenRouter counts reasoning inside it) plus its prompt (system spine + the payload in its
 * untrusted envelope; a token is never smaller than a byte), at the routed model's price.
 */
describe('narrateWorstUsd', () => {
  it('2 × (the class output budget × output price + the prompt bytes × input price)', () => {
    const spine = 'ś'.repeat(100);
    const payload = { results: { visits: 12 }, note: 'é' };
    const bytes = Buffer.byteLength(spine) + Buffer.byteLength(asUntrustedData('the computed run payload', JSON.stringify(payload)));
    for (const cls of ['seo_weekly_report', 'replay_summary', 'site_review'] as OperatorRunClass[]) {
      const cfg = resolveRunModel(cls);
      const p = NARRATE_USD_PER_TOKEN[cfg.model]!;
      expect(narrateWorstUsd(cls, spine, payload), cls).toBeCloseTo(2 * (cfg.minOutputTokens * p.completion + bytes * p.prompt), 12);
    }
  });

  it('every routed model has a price (OpenRouter, 2026-11-01), so no run is refused for want of one', () => {
    for (const [cls, cfg] of Object.entries(OPERATOR_MODEL_ROUTING)) expect(NARRATE_USD_PER_TOKEN[cfg.model], `${cls}: ${cfg.model}`).toBeDefined();
    expect(NARRATE_USD_PER_TOKEN).toEqual({
      'openai/gpt-5': { prompt: 1.25e-6, completion: 10e-6 },
      'deepseek/deepseek-chat-v3.1': { prompt: 0.25e-6, completion: 0.95e-6 },
      'google/gemini-2.5-flash': { prompt: 0.3e-6, completion: 2.5e-6 },
      'anthropic/claude-fable-5': { prompt: 10e-6, completion: 50e-6 },
    });
  });

  it('a class it cannot price (unknown, or premium without the tier) is NaN: the pipeline refuses it', () => {
    expect(narrateWorstUsd('nope' as OperatorRunClass, '', {})).toBeNaN();
    expect(narrateWorstUsd('premium', '', {})).toBeNaN();
  });
});
