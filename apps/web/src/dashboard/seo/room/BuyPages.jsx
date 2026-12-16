import * as React from 'react';
import PropTypes from 'prop-types';
import { SEO_ROOM as W } from '../../../../../../packages/db/src/owner-words';
import { connectCall } from '../../internals/connect-call';
import { checkoutRefusal } from '../../internals/billing-logic';
import { ActionButton, nextStepOf, showRefusal } from './action';

/**
 * CVL-872 (owner Q-872up1/up2/up3): Buy more pages opens Stripe's checkout for one top-up pack at the account's price
 * version (`pack`, readRoom's; null while packs are not sold, and then there is no button). Paid, Stripe sends the owner
 * to Billing. A refusal says why in the banner, and the room is read again (price_changed says it shows the new price).
 * Its own module, never imported by CrawlPrice.jsx: the free scan page's node bundle carries CrawlPrice (through
 * IssueDrawer), and connect-call reads import.meta.env at load (scripts/tests/staging-web-bundle.test.ts).
 */
export default function BuyPages({ ws, pack = null, refresh = null }) {
  if (!pack) return null;
  const buy = async () => {
    const res = await connectCall('/connect/billing/checkout', { method: 'POST', body: { ws, kind: 'topup', packs: 1, price_version: pack.priceVersion } });
    if (res.status === 200 && res.body?.url) { window.location.href = res.body.url; return true; }
    showRefusal({ what: W.buyPages.toLowerCase(), reason: checkoutRefusal(res.body), next: nextStepOf(res) });
    refresh?.();
    return false;
  };
  return <ActionButton kind="long" label={W.buyPages} run={buy} data-buy-pages="" />;
}
BuyPages.propTypes = { ws: PropTypes.string.isRequired, pack: PropTypes.shape({ priceVersion: PropTypes.number }), refresh: PropTypes.func };
