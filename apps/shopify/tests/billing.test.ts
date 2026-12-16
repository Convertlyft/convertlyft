import { describe, expect, it } from 'vitest';
import { activePlan, pricingPlansUrl, readActivePlan } from '../app/billing.server';

/**
 * T16 option A: the plan comes from Shopify's own record of the shop's
 * subscription (currentAppInstallation.activeSubscriptions), read on the server.
 * Never from the redirect after plan selection, never from a webhook body.
 */

const sub = (name: string, status: string, interval: string) => ({
  name,
  status,
  lineItems: [{ plan: { pricingDetails: { __typename: 'AppRecurringPricing', interval } } }],
});

describe('activePlan', () => {
  it('an ACTIVE subscription gives its plan name and interval', () => {
    expect(activePlan([sub('Pro 25k visits', 'ACTIVE', 'EVERY_30_DAYS')])).toEqual({ name: 'Pro 25k visits', interval: 'month' });
    expect(activePlan([sub('Pro 50k visits', 'ACTIVE', 'ANNUAL')])).toEqual({ name: 'Pro 50k visits', interval: 'year' });
  });

  it('no active subscription is Free, monthly', () => {
    expect(activePlan([])).toEqual({ name: 'Free', interval: 'month' });
    expect(activePlan([sub('Pro 10k visits', 'CANCELLED', 'EVERY_30_DAYS')])).toEqual({ name: 'Free', interval: 'month' });
  });
});

describe('readActivePlan', () => {
  it('asks Shopify for the installation’s active subscriptions', async () => {
    let query = '';
    const admin = {
      graphql: async (q: string) => {
        query = q;
        return new Response(
          JSON.stringify({ data: { currentAppInstallation: { activeSubscriptions: [sub('Pro 100k visits', 'ACTIVE', 'ANNUAL')] } } }),
        );
      },
    };
    expect(await readActivePlan(admin)).toEqual({ name: 'Pro 100k visits', interval: 'year' });
    expect(query).toMatch(/currentAppInstallation/);
    expect(query).toMatch(/activeSubscriptions/);
  });

  it('throws when Shopify answers with errors, rather than calling the shop Free', async () => {
    const admin = { graphql: async () => new Response(JSON.stringify({ errors: [{ message: 'nope' }] })) };
    await expect(readActivePlan(admin)).rejects.toThrow(/nope/);
  });
});

describe('pricingPlansUrl', () => {
  it('opens Shopify’s plan page for this app in the shop’s admin', () => {
    expect(pricingPlansUrl('acme-store.myshopify.com', 'convertlyft')).toBe(
      'https://admin.shopify.com/store/acme-store/charges/convertlyft/pricing_plans',
    );
  });
});
