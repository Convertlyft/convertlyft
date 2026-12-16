/** Shared funnel bar palette: light-to-deep brand green as stages descend. */
export const STAGE_COLORS = [
  '#7dd3b0',
  '#4fbe93',
  '#27a377',
  '#0b7a55',
  '#086144',
  '#054c35',
] as const;

export function stageColor(index: number): string {
  return STAGE_COLORS[Math.min(index, STAGE_COLORS.length - 1)]!;
}

/** Dot color for a stage key in the live stream; muted = unmapped. An event
 *  with no stage is a category gap, not a leak, so it never wears amber
 *  (BRAND.md §Color — semantic colour marks meaning, never category). The
 *  token, not a hex: muted must follow the theme (dark primary, 2026-08-12). */
export function stageDotColor(stageKey: string | null, stageKeys: string[]): string {
  if (!stageKey) return 'var(--muted)';
  const idx = stageKeys.indexOf(stageKey);
  return stageColor(idx === -1 ? 0 : idx);
}
