// Sign-up conversion (Google Ads 000-000-0000, conversion action 0000000000). Tells the framing
// app when Google has it, so the app can reload without losing the hit.
gtag('event', 'conversion', {
  send_to: 'AW-20380576739/cdPXQBEnNYcMRbQEJBFp',
  event_callback: () => parent.postMessage('cvl-ads-signup-sent', location.origin),
});
