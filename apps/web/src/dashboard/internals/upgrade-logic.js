// [removed when published: a note that named a real site or a private business detail]
// Pure: no fetch, no JSX. Every number comes off `/connect/usage` (packages/db/src/usage.ts readShownUsage):
// `allowances`, `meters.visits`, `plan`, `next` and `upgrade`. A prompt shows only at a true limit, with its number;
// the words are GLOSSARY.md "UPGRADE" (owner-words.ts).
import { PRICING, UPGRADE, upgradeWords } from '../../../../../packages/db/src/owner-words';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Where Upgrade goes: Billing (with the site), or the URL as given (Shopify's plan page). Null: the seat may not. */
export function upgradeHref(usage, ws) {
  const url = usage?.upgrade?.url;
  if (!url) return null;
  if (url.startsWith('#/')) return { href: `${url}?ws=${encodeURIComponent(ws ?? '')}`, external: false };
  return { href: url, external: true };
}

const track = (usage, prompt, used, limit) => ({ prompt, plan: usage?.plan?.name ?? null, used, limit, to: usage?.upgrade?.to ?? null });

/** The prompt's way on: a button to Upgrade, or (no billing right) the line that says to ask the owner. */
function action(usage, ws, button) {
  const to = upgradeHref(usage, ws);
  return to ? { button, href: to.href, external: to.external, ask: null } : { button: null, href: null, external: false, ask: UPGRADE.askOwner };
}

/** plan_chip: the plan's name, muted, and Upgrade (none on the top step). No number. */
export function planChip(usage, ws) {
  if (!usage?.plan?.name) return null;
  const to = usage.next ? upgradeHref(usage, ws) : null;
  return {
    name: usage.plan.name,
    link: to ? { label: UPGRADE.upgrade, ...to } : null,
    ask: usage.next && !to ? UPGRADE.askOwnerChip : null,
    track: track(usage, 'plan_chip', null, null),
  };
}

/** kw_limit: "{used} of {limit} keywords tracked" always; at the limit, the line and "Track N more". */
export function keywordPrompt(usage, ws) {
  const k = usage?.allowances?.keywords;
  if (!k || !isNum(k.limit)) return null;
  const count = upgradeWords(UPGRADE.kwCount, { used: k.used, limit: k.limit });
  const next = usage.next;
  if (k.left !== 0 || !next) return { count, limit: null };
  const more = next.keywords - k.limit;
  return {
    count,
    limit: {
      line: upgradeWords(UPGRADE.kwLimit, { limit: k.limit, next: next.keywords }),
      ...action(usage, ws, more > 0 ? upgradeWords(UPGRADE.kwButton, { more }) : PRICING.moveUp),
      track: track(usage, 'kw_limit', k.used, k.limit),
    },
  };
}

/** brief_limit: at 0 left, the month's briefs are used; they refill on the 1st, or more on the next step. */
export function briefPrompt(usage, ws) {
  const p = usage?.allowances?.page_plans;
  const next = usage?.next;
  if (!p || !isNum(p.limit) || p.left !== 0 || !next) return null;
  const month = MONTHS[Number(String(usage.month ?? '').slice(5, 7)) - 1] ?? 'this month';
  return {
    line: upgradeWords(UPGRADE.briefLimit, { limit: p.limit, month, next: next.briefs }),
    ...action(usage, ws, upgradeWords(UPGRADE.briefButton, { next: next.briefs })),
    track: track(usage, 'brief_limit', p.used, p.limit),
  };
}

const paused = (usage) => usage?.meters?.replays?.policy?.state === 'paused';

/** The day recording starts again: the 1st of the month after `usage.month` ("2026-10" → "1 November"). */
function restartDay(month) {
  const m = Number(String(month ?? '').slice(5, 7));
  return m >= 1 && m <= 12 ? `1 ${MONTHS[m % 12]}` : 'the 1st';
}

function pausedLine(usage, v) {
  return upgradeWords(UPGRADE.recordingPaused, { restart: restartDay(usage.month), used: v.used, quota: v.quota });
}

/**
 * visits_limit: Home only, past the account's visits (over or twice; the meter is every site's together, so the line
 * names the account). Every visit is still counted; recording carries on
 * up to twice the plan's visits, and once it pauses (CVL-447) the card says so and when it starts again.
 */
export function visitsCard(usage, ws) {
  const v = usage?.meters?.visits;
  if (!v || !isNum(v.quota) || !isNum(v.used) || !['over', 'double'].includes(v.state)) return null;
  const next = usage.next;
  const line = (paused(usage) ? pausedLine(usage, v) : upgradeWords(UPGRADE.visitsOver, { used: v.used, quota: v.quota, twice: 2 * v.quota }))
    + (next ? ` ${upgradeWords(UPGRADE.visitsNext, { next: next.visits })}` : '');
  return {
    line,
    ...(next ? action(usage, ws, PRICING.moveUp) : { button: null, href: null, external: false, ask: null }),
    track: track(usage, 'visits_limit', v.used, v.quota),
  };
}

/** recording_paused (CVL-447, owner 2026-10-22): the Recordings room's note while recording is paused past twice the plan. */
export function recordingPausedPrompt(usage, ws) {
  const v = usage?.meters?.visits;
  if (!paused(usage) || !v || !isNum(v.quota) || !isNum(v.used)) return null;
  const next = usage.next;
  return {
    line: pausedLine(usage, v) + (next ? ` ${upgradeWords(UPGRADE.visitsNext, { next: next.visits })}` : ''),
    ...(next ? action(usage, ws, PRICING.moveUp) : { button: null, href: null, external: false, ask: null }),
    track: track(usage, 'recording_paused', v.used, v.quota),
  };
}
