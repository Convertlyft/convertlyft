import type { CredentialStore, StepLease } from './ask-step-credential';
import { argsDigest, writesOf } from './ask-tool-gate';
import { DATE_ARGS, PRESS_TOOLS, pressShapeOk } from './ask-press';
import { pressFieldWord, pressValueWord } from './ask-press-words';
import { dayInstants } from './behaviour-rules';

/**
 * CVL-770 item 5 (S24) S3b: THE CARD A TURN OFFERS. When the gate holds a change for the owner's press, the loop stores
 * a card for it (0560's ask_record_press_card) only if the owner could press it and it would run exactly as shown:
 *   - the tool is on the press allow-list, and its args are in the tool's exact shape (ask-press.ts PRESS_SHAPES);
 *   - a day-only date becomes that day's instants in the site's zone, so the card shows what runs (M3: the door would
 *     refuse a day, and rewrite one after its check);
 *   - every field the card shows has an owner word, and every fixed value its word (fail closed: no argument name or
 *     internal value reaches an owner's screen), and no text holds a character the owner cannot see (hidden_text);
 *   - M3's caps: no more than 2 blank lines in a row in a field, a funnel of at most 10 steps (0560 caps each field at
 * [removed when published: a note that named a real site or a private business detail]
 * Anything else is not stored: the change stays "not changed", with no Apply.
 */
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * Orch's pass on #2159 (MEDIUM 1, design §1.2 hidden_text): a character the owner cannot see (controls but tab and
 * newline, format such as U+202E and U+200B, private use, unassigned, lone surrogates), by class as #2142's funnelDraft.
 */
const HIDDEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}]/u;
const HIDDEN_ALL = /(?![\t\n])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu;
const MAX_FUNNEL_STEPS = 10;

export type PressDraft =
  | { ok: true; tool: string; args: Record<string, unknown>; writes: Array<{ field: string; text: string }>; digest: string }
  | { ok: false; reason: string };

/** The card's args, writes and digest, or why no card is offered. */
export function pressDraft(tool: string, sent: Record<string, unknown>, zone: string): PressDraft {
  if (!PRESS_TOOLS.has(tool)) return { ok: false, reason: 'not_pressable' };
  if (!pressShapeOk(tool, sent)) return { ok: false, reason: 'unknown_argument' };
  const args: Record<string, unknown> = { ...sent };
  for (const k of DATE_ARGS) {
    const v = args[k];
    if (typeof v !== 'string' || !DAY_ONLY.test(v)) continue;
    const day = dayInstants(v, v, zone);
    args[k] = k === 'to' || k === 'until' ? day.to : day.from;
  }
  if (tool === 'cvl_create_funnel' && Array.isArray(args.steps) && args.steps.length > MAX_FUNNEL_STEPS) return { ok: false, reason: 'too_many_steps' };
  const writes = writesOf(args);
  for (const w of writes) {
    if (pressFieldWord(tool, w.field) === null || pressValueWord(tool, w.field, w.text) === null) return { ok: false, reason: 'no_word' };
    if (HIDDEN.test(w.text)) return { ok: false, reason: 'hidden_text' };
    // A line is blank when nothing visible is on it (the hidden characters removed first).
    if (/\n[ \t]*\n[ \t]*\n[ \t]*\n/.test(w.text.replace(HIDDEN_ALL, ''))) return { ok: false, reason: 'blank_lines' };
  }
  return { ok: true, tool, args, writes, digest: argsDigest(tool, args) };
}

export type PressRecorded = { ok: true; cardId: string } | { ok: false; reason: string };

/** Stores the card on the step's lease (0560 refuses a lost lease, a press step, or a tool off its allow-list). */
export async function recordPressCard(
  db: CredentialStore,
  lease: StepLease,
  callNo: number,
  card: { tool: string; args: Record<string, unknown>; why: 'always' | 'untrusted' },
  zone: string,
): Promise<PressRecorded> {
  const draft = pressDraft(card.tool, card.args, zone);
  if (!draft.ok) return draft;
  const [row] = await db.query<{ card_id: string | null; refused: string | null }>(
    'select card_id, refused from ask_record_press_card($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9)',
    [lease.stepId, lease.leaseOwner, lease.attempt, callNo, draft.tool, JSON.stringify(draft.args), draft.digest,
      JSON.stringify(draft.writes), card.why],
  );
  return row?.card_id ? { ok: true, cardId: row.card_id } : { ok: false, reason: row?.refused ?? 'no_answer' };
}
