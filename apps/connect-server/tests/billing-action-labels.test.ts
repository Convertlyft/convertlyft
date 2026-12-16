import { describe, expect, it } from 'vitest';
import { actionLabel, OTHER_USAGE_LABEL, RAW_PRICES } from '../lib/billing-payload.ts';
import { PRICED_ACTIONS } from '../../../packages/db/src/plans.ts';
import { publicLedgerAction } from '../../../packages/db/src/public-names.ts';
// @ts-expect-error -- plain JS module, no types
import { actionLabel as usageActionLabel } from '../../web/src/dashboard/internals/usage-logic.js';

// Every credit_ledger.action the code writes or prod holds (SELECT DISTINCT, 2026-10-14),
// as the reads send it (publicLedgerAction).
const SPENDS = [
  'run:seo_manual_pull', 'run:seo_rank_batch', 'run:seo_research', 'run:seo_flow_auto',
  'run:jev_crawl', 'run:error_owner_jev', 'crawl-pages', 'ask', 'content-draft',
  'error-fix-draft', 'swap-propose', 'replay-summary',
].map(publicLedgerAction);
const OTHERS = [
  'monthly-grant', 'monthly-reset', 'auto-topup', 'credit-topup', 'admin-grant', 'admin-clawback',
  'promo-code', 'plan-trial', 'trial-ended', ...PRICED_ACTIONS,
];
const BANNED = /jev|model|classifier|dataforseo|openrouter|typesafe|pipedream|run:|_/i;

describe('billing action labels', () => {
  it('every known key has a plain label in the billing payload and the usage panel', () => {
    for (const key of [...SPENDS, ...OTHERS]) {
      expect(actionLabel(key), key).not.toBe(OTHER_USAGE_LABEL);
      expect(actionLabel(key), key).not.toMatch(BANNED);
    }
    for (const key of SPENDS) {
      expect(usageActionLabel(key), key).not.toBe('Other usage');
      expect(usageActionLabel(key), key).not.toMatch(BANNED);
    }
    expect(actionLabel('run:crawl_estimates')).toBe('Crawl estimates');
  });

  it('an unknown key is "Other usage", never the key made readable', () => {
    expect(actionLabel('run:something_new')).toBe('Other usage');
    expect(usageActionLabel('run:something_new')).toBe('Other usage');
  });

  // guard: CVL-448 (a) — the receipts wire shape (rawCreditLedger) is gone with GET /connect/billing/ledger; what stays
  // is that no label says credit (credits are a hidden cost meter).
  it('no label says credit', () => {
    for (const key of [...SPENDS, ...OTHERS]) expect(actionLabel(key), key).not.toMatch(/credit/i);
  });

  it('the published price list (billing room and /pricing/credits) never names a model', () => {
    for (const p of RAW_PRICES) expect(`${p.name} ${p.what}`, p.key).not.toMatch(/model|classifier|roster|frontier|dearest/i);
  });
});
