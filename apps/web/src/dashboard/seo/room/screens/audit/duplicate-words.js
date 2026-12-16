// CVL-461 S32 — a duplicate group as one fix, in the owner's words: the crawler's duplicateFixes (kept on the run's
// summary by seo-run-facts.mjs). The address to point at is named only when the crawler named it.

const pathOf = (url) => { try { const u = new URL(url); return u.pathname + u.search; } catch { return url; } };

/**
 * [removed when published: a note that named a real site or a private business detail]
 * src/audit/duplicate-groups.ts NOT_A_PAGE_PARAM; s32-duplicate-fixes.test.ts pins the copy): tracking, click ids,
 * sessions, Shopify's recommendation and search tags. The card hides them; any other parameter can be another page
 * and still shows.
 */
export const NOT_A_PAGE_PARAM = /^(?:utm_[a-z0-9_]+|gclid|gbraid|wbraid|dclid|fbclid|msclkid|yclid|twclid|ttclid|li_fat_id|mc_cid|mc_eid|_ga|_gl|_hsenc|_hsmi|hsctatracking|igshid|srsltid|ref_src|sessionid|session_id|phpsessid|jsessionid|aspsessionid[a-z]*|cfid|cftoken|pr_prod_strat|pr_rec_id|pr_rec_pid|pr_ref_pid|pr_seq|_pos|_sid|_ss|_psq)$/i;

/** An address as the card shows it: its path, without the parameters that never make another page. */
export function shownPath(url) {
  try {
    const u = new URL(url);
    for (const k of [...u.searchParams.keys()]) if (NOT_A_PAGE_PARAM.test(k)) u.searchParams.delete(k);
    return u.pathname + u.search;
  } catch { return url; }
}

/** The groups on the card's first screen; the rest open with More. */
export const GROUPS_FIRST = 3;
const addressesIn = (fix) => (fix?.members?.length ?? 0) + (fix?.more ?? 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
/** "10 groups · 25 addresses": every group's addresses, those past the kept members included. */
export const countLine = (fixes) => `${plural(fixes.length, 'group', 'groups')} · ${plural(addressCount(fixes), 'address', 'addresses')}`;
/** The address a group's line names: the one to point at, else its first. */
export const shownAddress = (fix) => fix.main ?? fix.members[0];
/** "+4 other addresses": the group's addresses beyond the one its line names; all of them when that is a main address
 * [removed when published: a note that named a real site or a private business detail] */
export const othersLine = (fix) => {
  const named = fix.main && !(fix.members ?? []).includes(fix.main) ? 0 : 1;
  return `+${plural(addressesIn(fix) - named, 'other address', 'other addresses')}`;
};
/** The card's addresses, every group's: the {n} of its More ({n}). */
export const addressCount = (fixes) => fixes.reduce((a, f) => a + addressesIn(f), 0);
/** A group's addresses as the opened card lists them: each shown path once, with the addresses behind it (several
 *  when they differ only by tracking tags), in the order first seen. */
export function distinctPaths(members) {
  const by = new Map();
  for (const m of members) { const p = shownPath(m); by.set(p, [...(by.get(p) ?? []), m]); }
  return [...by].map(([path, urls]) => ({ path, urls }));
}
/** "4 addresses with tracking tags": the addresses one shown path stands for, when it stands for several. */
export const taggedLine = (urls) => (urls.length > 1 ? `${urls.length} addresses with tracking tags` : null);
/** A shown path's tooltip: its address in full, or the first of several and "and {n} more". */
export const pathTitle = (urls) => (urls.length > 1 ? `${urls[0]} and ${urls.length - 1} more` : urls[0]);
const originOf = (url) => { try { return new URL(url).origin; } catch { return null; } };
/** The address to point at: its path when every address shares its scheme and host, else in full (an http/https or
 *  www twin's path alone does not say which address to keep). */
const pointAt = (fix) => {
  const o = originOf(fix.main);
  return (fix.members ?? []).every((m) => originOf(m) === o) ? pathOf(fix.main) : fix.main;
};

/** "These 3 addresses are one page: point them at /p/ring", or, with no main address known, ask the owner to choose. */
export function fixLine(fix) {
  const n = (fix?.members?.length ?? 0) + (fix?.more ?? 0);
  if (n < 2) return null;
  return fix.main
    ? `These ${n} addresses are one page: point them at ${pointAt(fix)}`
    : `These ${n} addresses are one page: choose the main address and point the others at it`;
}

/** The fixes the card lists, or null when the crawler sent none (before S32, or off). */
export function duplicateFixesShown(summary) {
  const d = summary?.duplicates;
  return d && Array.isArray(d.fixes) && d.fixes.length > 0 ? d.fixes.filter((f) => fixLine(f)) : null;
}
