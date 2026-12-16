import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Pricing v2 V8 for Shopify: a Shopify-billed account cannot close or delete in Convertlyft's
 * Settings (billed_by_shopify); leaving is removing the app in Shopify. The app home says so where
 * the plan is, in the same words the Settings refusal and the "on Free now" email use.
 */
const home = readFileSync(join(__dirname, '..', 'app', 'routes', 'app._index.tsx'), 'utf8');

describe('app home: how to leave', () => {
  it('the plan card says leaving is removing the app in the Shopify admin', () => {
    const plan = home.slice(home.indexOf('heading="Your plan"'), home.indexOf('</s-section>', home.indexOf('heading="Your plan"')));
    expect(plan).toContain('{PRICING.leaveAnyTime}: remove the Convertlyft app in your Shopify admin.');
  });
});
