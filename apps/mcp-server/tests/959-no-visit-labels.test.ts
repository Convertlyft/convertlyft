import { describe, expect, it } from 'vitest';
import { unstitchedNote } from '../../web/unstitched-orders-sql.mjs';
import { purchaseWords } from '../../../packages/db/src/owner-words';
import { CATALOGUE_OUTPUT_SCHEMAS } from '../../../packages/tools/src/output-schemas';

/**
 * CVL-959 (3), owner "labels ok" (17 Nov): cvl_kpi counted 3 sign-ups with no visit and cvl_attribution 2 over the same
 * days. Both are right. cvl_kpi asks whether the result itself came during a visit; attribution asks whether the
 * person had a visit in the lookback, and credits the earlier visit when there was one (1 of the 3, read on our own
 * workspace). The two texts say so, word for word as the owner approved them.
 */
describe('the two "no visit" counts say what each counts', () => {
  it('cvl_kpi’s note, in the site’s own result word', () => {
    expect(unstitchedNote({ orders: 3, draft: 0 }, purchaseWords('saas'))).toBe(
      '3 sign-ups came with no visit to tie them to. They are in the sign-up count, not in any rate. '
      + 'Attribution still credits a sign-up like this to the same person’s earlier visit when there was one, so its ‘no visit’ count can be lower.');
    expect(unstitchedNote({ orders: 1, draft: 0 }, purchaseWords('shop'))).toBe(
      '1 order came with no visit to tie it to. It is in the order count, not in any rate. '
      + 'Attribution still credits an order like this to the same person’s earlier visit when there was one, so its ‘no visit’ count can be lower.');
    expect(unstitchedNote({ orders: 0, draft: 0 }, purchaseWords('saas'))).toBeNull();
  });
  it('cvl_attribution’s no_tracked_visit description', () => {
    const props = (CATALOGUE_OUTPUT_SCHEMAS.cvl_attribution as { properties: Record<string, { description?: string }> }).properties;
    expect(props.no_tracked_visit!.description).toBe(
      'Results whose person had no visit we counted in the lookback: counted, given to no channel. '
      + 'Can be lower than cvl_kpi’s ‘with no visit’ count, which asks only whether the result itself came during a visit.');
  });
});
