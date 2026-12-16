// The funnel limits the browser needs to enforce in the UI (a maxLength, a
// disabled "Add step"), duplicated here because the page cannot import
// packages/db — that module pulls the Postgres driver, which has no business
// in a browser bundle.
//
// DUPLICATED, NOT GUESSED, AND HELD IN SYNC BY A TEST. These numbers exist in
// three places on purpose: `buildFunnelSql` (apps/web/explore-sql.mjs) refuses
// anything past them, `funnels.ts` and migration 0115 refuse to store it, and
// this file only ever stops the owner typing something that would be refused.
// apps/web/tests/funnelLimits.test.ts fails if any of them drift apart.
export const MAX_FUNNEL_STEPS = 6;
export const MAX_FUNNEL_NAME = 80;
export const MAX_PATH_CONTAINS = 200;
// CVL-770 5a: what an event name and a contact step's way of getting in touch may be (funnels.ts EVENT_KEY_RE and
// CONTACT_METHODS), so the room can re-check a funnel Ask drafted before it fills the form. Same test holds them.
export const EVENT_KEY_PATTERN = /^[A-Za-z0-9_]{1,40}$/;
export const CONTACT_METHODS = ['whatsapp', 'tel', 'mailto', 'sms', 'messenger'];
// The longest window a funnel is counted over (fix batch m3–4): /funnel and
// /funnel-keys refuse more (apps/web/funnel-keys-sql.mjs FUNNEL_MAX_DAYS), so
// the page keeps the last this-many days of a longer range and says so.
// apps/web/tests/funnel-keys.test.ts holds the two together.
export const MAX_FUNNEL_DAYS = 90;
