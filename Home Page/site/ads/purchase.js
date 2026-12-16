// Purchase conversion (Google Ads 000-000-0000, conversion action 0000000000), valued at what Stripe charged.
// Sends nothing without a session id and a positive value: an unvalued Purchase would be a made-up one.
const q = new URLSearchParams(location.search);
const value = Number(q.get('v'));
if (/^cs_\w+$/.test(q.get('t') || '') && value > 0 && /^[A-Z]{3}$/.test(q.get('c') || '')) {
  gtag('event', 'conversion', {
    send_to: 'AW-20380576739/jybwsDBjqQbgTDELcfEZ',
    value,
    currency: q.get('c'),
    transaction_id: q.get('t'),
    event_callback: () => parent.postMessage('cvl-ads-signup-sent', location.origin),
  });
}
