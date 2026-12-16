import { afterEach, describe, expect, it, vi } from 'vitest';
import { claimIfEligible, requestReview, shouldAskForReview } from '../app/review-ask';

// CVL-781 (owner grill Q15, 7 Nov): the app home asks only a shop with real data whose theme embed is on; the
// "installed at least 7 days" and "never asked before" gates are the database's claim (packages/db
// shopify-review-ask-cvl781.test.ts), which replaced the week since the first visit.
describe('shouldAskForReview', () => { // guard: the owner's gates (7 Nov) replace "a week since the first visit"; the week is now installed_at's, tested in packages/db shopify-review-ask-cvl781.test.ts
  it('waits for the first tracked visit', () => {
    expect(shouldAskForReview({ embed: 'on', firstEventAt: null })).toBe(false);
    expect(shouldAskForReview({ embed: 'on', firstEventAt: undefined })).toBe(false);
    expect(shouldAskForReview({ embed: 'on', firstEventAt: 'not a date' })).toBe(false);
    expect(shouldAskForReview({ embed: 'on', firstEventAt: '2026-11-03T12:00:00Z' })).toBe(true);
  });

  it('asks only when the theme embed is on in the live theme', () => {
    expect(shouldAskForReview({ embed: 'off', firstEventAt: '2026-11-03T12:00:00Z' })).toBe(false);
    expect(shouldAskForReview({ embed: 'unknown', firstEventAt: '2026-11-03T12:00:00Z' })).toBe(false);
  });
});

describe('claimIfEligible', () => {
  const ready = { embed: 'on' as const, firstEventAt: '2026-11-03T12:00:00Z' };
  it('claims the shop\'s one ask only when the app home may ask, so an early load never uses it up', async () => {
    const claim = vi.fn().mockResolvedValue(true);
    expect(await claimIfEligible({ ...ready, embed: 'off' }, claim)).toBe(false);
    expect(await claimIfEligible({ ...ready, firstEventAt: null }, claim)).toBe(false);
    expect(claim).not.toHaveBeenCalled();
    expect(await claimIfEligible(ready, claim)).toBe(true);
    expect(claim).toHaveBeenCalledOnce();
  });

  it('asks only when the claim is this load\'s, and a failed claim never asks', async () => {
    expect(await claimIfEligible(ready, vi.fn().mockResolvedValue(false))).toBe(false);
    expect(await claimIfEligible(ready, vi.fn().mockRejectedValue(new Error('db down')))).toBe(false);
  });
});

describe('requestReview', () => {
  afterEach(() => {
    delete (globalThis as { shopify?: unknown }).shopify;
  });

  it('calls the App Bridge review modal', async () => {
    const request = vi.fn().mockResolvedValue({ success: true });
    (globalThis as { shopify?: unknown }).shopify = { reviews: { request } };
    await requestReview();
    expect(request).toHaveBeenCalledOnce();
  });

  it('never throws when App Bridge is missing or the modal fails', async () => {
    await expect(requestReview()).resolves.toBeUndefined();
    (globalThis as { shopify?: unknown }).shopify = { reviews: { request: vi.fn().mockRejectedValue(new Error('x')) } };
    await expect(requestReview()).resolves.toBeUndefined();
  });
});
