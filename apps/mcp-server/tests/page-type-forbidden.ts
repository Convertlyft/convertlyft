/**
 * PT18 — the keys no answer may carry (Page types epic; GLOBAL-CONSTRAINTS): how a type was
 * reached, and the store's internal columns and ids. Shared by every suite that scans an answer
 * or a refusal from the readings that carry a page type.
 */
export const FORBIDDEN = /^(source|method|confidence|score|model|rule_id|platform_certain|basis|asked_type|rules_type|set_by_token|set_by_user|set_by_rule|fingerprint)$/;

/** Every path in `value` whose key is forbidden, at any depth. Empty means clean. */
export function forbiddenKeys(value: unknown, at = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => forbiddenKeys(v, `${at}[${i}]`));
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => [...(FORBIDDEN.test(k) ? [`${at}.${k}`] : []), ...forbiddenKeys(v, `${at}.${k}`)]);
}
