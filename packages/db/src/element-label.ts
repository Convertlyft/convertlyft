/**
 * CVL-388 S11 plain titles: an element's visible label, in quotes, only when it reads whole (40 characters
 * or fewer after its whitespace is folded). Otherwise null, and the sentence names the kind of control
 * instead ("a button or link"). Never a label cut mid-word. Shared by the Home actions (actions.js) and
 * the watch to-do titles.
 */
export const LABEL_MAX = 40;

export function elementLabel(text: unknown, max = LABEL_MAX): string | null {
  const s = String(text ?? '').trim().replace(/\s+/g, ' ');
  return s && s.length <= max ? `“${s}”` : null;
}
