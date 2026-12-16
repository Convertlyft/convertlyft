import { EVIDENCE } from '../../../../../packages/db/src/owner-words';
import { wholeRateText } from '../../../../../packages/db/src/rate-text';
// What to do: the strength chip on a finding, and every line about what the
// weekly check held back or stopped raising (touch-ups 2026-10-11, items #4
// and #5, migration 0271). Pure: no fetch, no JSX. Pinned by
// apps/web/tests/what-to-do-held.test.ts.
//
// The rules, from the owner's decisions and the review:
//   - A chip says "Likely real" or "Early signal" with the rule's REAL
//     denominator ("18 of 22 visits"). Never green: strength is not a win.
//     The interval is never the headline.
//   - One line per owner-visible reason, nothing when it is zero, never one
//     blended number. Internal guards are not shown.
//   - Only what is true now. The weekly job does re-run every Monday, so
//     "The list is rebuilt every Monday" is a fact; "we're checking it" is not
//     (and scripts/banned-copy.txt bans re-check promises outright).
//   - "No longer raised" rows are neutral: the reason and the current reading.

const full = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many) => (n === 1 ? one : many);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** "18 of 22 visits", "3 sessions", "1,869 page views", or '' when the rule
 *  stated no unit. */
export function strengthCount(basis) {
  if (!basis || basis.n == null || !basis.unit) return '';
  return basis.of != null ? `${full(basis.n)} of ${full(basis.of)} ${basis.unit}` : `${full(basis.n)} ${basis.unit}`;
}

const TIER_WORDS = { likely: 'Likely real', early: EVIDENCE.earlySignal };
const TIER_TIPS = {
  likely: 'Likely real: it holds at 95%, after allowing for how many things we checked.',
  early: `${EVIDENCE.earlySignal}: it holds at 80%, so it is worth a look.`,
};

/**
 * The chip under a finding, or null on a row written without tiers on (the
 * engine sets `strength` only then; `strengthBasis` alone is shadow's record).
 * @returns {{ tier: string, label: string, tip: string } | null}
 */
export function strengthChip(item) {
  const tier = item?.strength;
  if (tier !== 'likely' && tier !== 'early') return null;
  const basis = item.strengthBasis ?? null;
  const count = strengthCount(basis);
  const window = basis?.window ? ` Measured ${basis.window === 'this week' ? 'this week' : basis.window.startsWith('this week') ? basis.window : `over the ${basis.window}`}.` : '';
  return { tier, label: count ? `${TIER_WORDS[tier]} · ${count}` : TIER_WORDS[tier], tip: `${TIER_TIPS[tier]}${window}` };
}

/** The run's breakdown, or null on a run written before 0271 — which then says
 *  nothing rather than the old blended "too small to trust" count. */
const breakdownOf = (run) => {
  const b = run?.suppressedBreakdown;
  return b && typeof b === 'object' && Object.keys(b).length > 0 ? b : null;
};

/** How many the header counts as held back: chance-level only (tiers on), or
 *  under the old floor (tiers off / shadow). */
export function chanceCount(run) {
  const b = breakdownOf(run);
  return b ? (Number(b.chance) || 0) + (Number(b.small) || 0) : 0;
}

/** The one caption line under the heading, or null. */
export function heldBackLine(run) {
  const b = breakdownOf(run);
  if (!b) return null;
  const chance = Number(b.chance) || 0;
  const small = Number(b.small) || 0;
  if (chance > 0) return `${full(chance)} more we couldn’t tell apart from chance, so we held ${plural(chance, 'it', 'them')} back.`;
  if (small > 0) return `${full(small)} more ${plural(small, 'was', 'were')} too small to trust, so we held ${plural(small, 'it', 'them')} back.`;
  return null;
}

/**
 * The lines at the TOP of the page: a check that did not run. Its findings stay
 * open, marked "Not rechecked this week" (rowTags).
 * @param {any} run @param {(key: string) => string} [areaName]
 * @returns {string[]}
 */
export function failedCheckLines(run, areaName = (k) => k) {
  const b = breakdownOf(run);
  const seen = new Set();
  const out = [];
  for (const f of b?.failed ?? []) {
    const area = f?.surface ? areaName(f.surface) : null;
    const key = area ?? f?.ruleId;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`The ${area ? `${String(area).toLowerCase()} check` : 'weekly check'} didn’t run this week. That’s on us, not your site.`);
  }
  return out;
}

/**
 * The footer under the findings: one line per owner-visible reason, nothing
 * when it is zero. A muted line carries the rule to unmute.
 * @returns {{ kind: string, text: string, ruleId?: string, pages?: string[], more?: number }[]}
 */
export function footerLines(run, areaName = (k) => k) {
  const b = breakdownOf(run);
  if (!b) return [];
  const out = [];
  const chance = Number(b.chance) || 0;
  if (chance > 0) {
    const basis = b.chanceBasis ?? null;
    out.push({
      kind: 'chance',
      text:
        `${full(chance)} ${plural(chance, 'finding was', 'findings were')} held back because we couldn’t tell ${plural(chance, 'it', 'them')} apart from chance.` +
        // [removed when published: a note that named a real site or a private business detail]
        // nonsense): the held finding closest to being shown, its own count.
        (basis && basis.n > 0
          ? ` The closest one rested on only ${strengthCount(basis) || `${full(basis.n)}${basis.of != null ? ` of ${full(basis.of)}` : ''}`}, too few to compare yet.`
          : '') +
        ' The list is rebuilt every Monday.',
    });
  }
  for (const m of b.muted ?? []) {
    const area = m?.surface ? `${areaName(m.surface)} ` : '';
    const n = Number(m?.n) || 0;
    out.push({
      kind: 'muted',
      ruleId: m.ruleId,
      text:
        (n > 0
          ? `${full(n)} ${area}${plural(n, 'to-do is', 'to-dos are')} muted because you hid this kind before.`
          : `One kind of ${area}to-do is muted because you hid it before.`) +
        // Only the tiered engine measures a muted rule, so only it can bring one back.
        (run?.tiersMode === 'on' ? ' It comes back by itself if it gets twice as big as when it was muted.' : ''),
    });
  }
  // #3/#6: pages, not findings — each line carries its pages for [Show them].
  const deliberate = Number(b.deliberate?.n) || 0;
  if (deliberate > 0) {
    out.push({
      kind: 'deliberate',
      pages: b.deliberate.pages ?? [],
      more: Math.max(0, deliberate - (b.deliberate.pages?.length ?? 0)),
      text:
        `${full(deliberate)} ${plural(deliberate, 'page', 'pages')} set aside from the crawl’s to-dos — ${plural(deliberate, 'it looks', 'they look')} deliberate ` +
        '(cart, checkout, account, thank-you, search). Estimated.',
    });
  }
  const platform = Number(b.platform?.n) || 0;
  if (platform > 0) {
    out.push({
      kind: 'platform',
      text: `${full(platform)} crawl ${plural(platform, 'problem', 'problems')} set aside: the blocked files belong to your site’s platform, so there is nothing for you to change.`,
    });
  }
  const expected = Number(b.expected?.n) || 0;
  if (expected > 0) {
    out.push({
      kind: 'expected',
      pages: b.expected.pages ?? [],
      more: Math.max(0, expected - (b.expected.pages?.length ?? 0)),
      text:
        `${full(expected)} ${plural(expected, 'page', 'pages')} where leaving is expected (thank-you, confirmation, legal, a funnel’s last step) ` +
        `${plural(expected, 'wasn’t', 'weren’t')} flagged.`,
    });
  }
  const disagreed = Number(b.disagreed) || 0;
  if (disagreed > 0) {
    out.push({
      kind: 'disagreed',
      text: `${full(disagreed)} held back because our own numbers disagreed with each other, so we can’t say ${plural(disagreed, 'it', 'them')} out loud.`,
    });
  }
  return out;
}

/** Tags under a finding's title. */
export function rowTags(item) {
  return item?.notRechecked ? ['Not rechecked this week'] : [];
}

// ------------------------------------------------- "No longer raised" rows ---

const REASONS = {
  chance: 'Still seen, but we couldn’t tell it apart from chance this week.',
  muted: 'Muted: you hid this kind of to-do.',
  disagreed: 'Held back: our own numbers disagreed with each other.',
  below_bar: 'Didn’t fire this week.',
  not_measured: 'No reading for it in this week’s data.',
  did_not_fire: 'Didn’t fire this week.',
  expected: 'Not raised: leaving this page is expected.',
  rolled_up: 'Moved into the smaller-problems roll-up.',
  platform: 'Set aside: the blocked files belong to your site’s platform, so there is nothing for you to change.',
};

/** `of` is set exactly when `value` is a rate (packages/db/src/insight/held.ts). */
const said = (v) => {
  if (!v || v.value == null) return null;
  return v.of != null ? `${wholeRateText(v.value)} of ${full(v.of)}` : full(v.value);
};

/**
 * Why a row left the list, and what it reads now. NEUTRAL, always: leaving the
 * list is not a verdict that anything was fixed (DESIGN §3.2).
 * @returns {{ reason: string, reading: string | null }}
 */
/** #6: the site-wide exit row held because only expected pages made it site-wide. */
const SITE_WIDE_EXPECTED = 'Not raised: the pages ending most visits were ones where leaving is expected (thank-you, confirmation, legal).';

export function leftBecause(r) {
  if (r?.resolvedReason === 'expected' && r?.stableKey === 'paths:exit:site-wide') return { reason: SITE_WIDE_EXPECTED, reading: null };
  const reason = REASONS[r?.resolvedReason] ?? 'Not raised by a weekly check.';
  const reading = r?.resolvedReading ?? null;
  const was = said(reading?.was);
  const now = said(reading?.now);
  const metric = reading?.metric ? cap(String(reading.metric)) : null;
  if (r?.resolvedReason === 'below_bar' && was && now && was === now) {
    return { reason: 'Didn’t fire this week; numbers unchanged.', reading: null };
  }
  if (!metric || !now) return { reason, reading: null };
  const unit = reading.unit ? ` ${reading.unit}` : '';
  const over = (d) => (d === 7 ? 'one week' : `${d} days`);
  const a = Number(reading.wasDays) || null;
  const b = Number(reading.nowDays) || null;
  if (!was) return { reason, reading: `${metric} is now ${now}${unit}${b ? `, over ${over(b)}` : ''}.` };
  // Both readings name their window; two different windows are said apart.
  if (a && b && a !== b) {
    return { reason, reading: `${metric} went from ${was}${unit} (over ${over(a)}) to ${now}${unit} (over ${over(b)}).` };
  }
  const both = a || b;
  return { reason, reading: `${metric} went from ${was} to ${now}${unit}${both ? `, both over ${over(both)}` : ''}.` };
}

export const DROP_NOTE =
  'The weekly check stopped raising these. That does not mean they are fixed: each one says why it left ' +
  'and what it reads now. They stay here for 28 days.';
export const DROP_EMPTY = 'Nothing has left the list in the last 28 days.';
