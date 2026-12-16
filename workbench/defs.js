// The definition file. Every field and every number the workbench knows is one
// entry here. The field list, the query function and the data dictionary all
// read from this list, so a definition is written once and cannot drift.
//
// The unit is the USER: raw events are rolled up to one row per user for the
// dates asked (rollup.js), and every field below describes a user.
//
// The wording is a draft from the code reading of 20 Nov 2026. The owner rules
// on each line before a real build.
//
// `where` says where the value comes from:
//   first  = read from the user's first visit ever, so it never changes
//   period = worked out from the user's events inside the dates asked

export const DIMENSIONS = [
  { key: 'site', label: 'Site', group: 'Site', where: 'first', source: 'events_v2.workspace_id', def: 'The site the user belongs to. A user is known to one site.' },

  { key: 'first_channel', label: 'First channel', group: 'Source', where: 'first', source: 'sessions.entry_channel_detail', def: 'How the user arrived on their first visit ever.' },
  { key: 'last_channel', label: 'Latest channel', group: 'Source', where: 'period', source: 'sessions.entry_channel_detail', def: 'How the user arrived on their latest visit in the period.' },
  { key: 'first_source', label: 'First UTM source', group: 'Source', where: 'first', source: 'sessions.entry_utm_source', def: 'The utm_source of their first visit ever.' },
  { key: 'first_campaign', label: 'First UTM campaign', group: 'Source', where: 'first', source: 'sessions.entry_utm_campaign', def: 'The utm_campaign of their first visit ever.' },
  { key: 'first_referrer', label: 'First referring site', group: 'Source', where: 'first', source: 'sessions.entry_referring_domain', def: 'The site that sent their first visit ever.' },
  { key: 'first_landing', label: 'First landing page', group: 'Source', where: 'first', source: 'sessions.entry_path', def: 'The first page they ever saw.' },

  { key: 'device', label: 'Device', group: 'Device', where: 'first', source: 'sessions.entry_device', def: 'Desktop, mobile or tablet, on their first visit.' },
  { key: 'browser', label: 'Browser', group: 'Device', where: 'first', source: 'events_v2.properties.browser', def: 'The browser of their first visit.' },
  { key: 'os', label: 'Operating system', group: 'Device', where: 'first', source: 'events_v2.properties.os', def: 'The operating system of their first visit.' },
  { key: 'language', label: 'Language', group: 'Device', where: 'first', source: 'events_v2.properties.language', def: 'The language their browser asked for.' },

  { key: 'country', label: 'Country', group: 'Place', where: 'first', source: 'sessions.country', def: 'The country of their first visit.' },
  { key: 'city', label: 'City', group: 'Place', where: 'first', source: 'sessions.city', def: 'The city of their first visit.' },

  { key: 'is_new', label: 'New or seen before', group: 'Activity', where: 'period', source: 'visitors.created_at', def: 'New when their first event ever falls inside the period.' },
  { key: 'visits_band', label: 'Number of visits', group: 'Activity', where: 'period', source: 'events_v2.session_id', def: 'How many visits they made in the period.', order: ['1 visit', '2 visits', '3 to 5 visits', '6 or more visits'] },
  { key: 'step', label: 'Furthest step', group: 'Activity', where: 'period', source: 'events_v2.event_key', def: 'The furthest step they reached in the period.', order: ['Looked only', 'Added to cart', 'Started checkout', 'Converted'] },

  { key: 'converted', label: 'Converted', group: 'Outcome', where: 'period', source: 'events_v2.stage_id', def: 'Yes when any of their events in the period maps to the purchase stage.' },
  { key: 'currency', label: 'Order currency', group: 'Outcome', where: 'period', source: 'events_v2.properties.currency', def: 'The currency of their orders, when they had one.' },
  { key: 'hit_error', label: 'Hit an error', group: 'Outcome', where: 'period', source: 'events_v2.issue_fingerprint', def: 'Yes when an unhandled error reached them in the period.' },
];

/**
 * CVL-1061 (the owner, 2 Dec 2026): a revenue whose currency could not be read (none sent, or not a code by the rule:
 * [removed when published: a note that named a real site or a private business detail]
 * names it alike. It is never a code (a code is three capitals) and never added to one.
 */
export const NO_CURRENCY = 'currency unknown';

export const MEASURES = [
  { key: 'users', label: 'Users', def: 'People with at least one event in the period, each counted once.' },
  { key: 'visits', label: 'Visits', def: 'The visits those users made in the period.' },
  { key: 'events', label: 'Events', def: 'Every tracked event from those users in the period.' },
  { key: 'converted', label: 'Converted users', def: 'Users with at least one event mapped to the purchase stage in the period.' },
  { key: 'rate', label: 'Conversion rate', def: 'Converted users divided by users.' },
  { key: 'revenue', label: 'Revenue', def: 'The sum of order value from their purchase events. Never added across currencies. An order whose currency could not be read is shown as “currency unknown”, on its own.' },
  { key: 'aov', label: 'Average order', def: 'Revenue divided by the purchase events that carry it, per currency. Never added across currencies.' },
];

export const WHERE = {
  first: 'Read from their first visit ever, so it does not change with the dates.',
  period: 'Worked out from their events inside the dates.',
};

export const DIM = Object.fromEntries(DIMENSIONS.map((d) => [d.key, d]));
export const MEASURE = Object.fromEntries(MEASURES.map((m) => [m.key, m]));
