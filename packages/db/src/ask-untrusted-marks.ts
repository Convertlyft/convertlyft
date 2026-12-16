/**
 * UNTRUSTED MARKS, PER FIELD, AND THE MARK THAT CARRIES FORWARD (CVL-648, Ask S4; owner G11, G15, G15b, G16).
 *
 * A tool row can hold words a stranger wrote: a page title, a URL, a UTM value, an event or form name, an error
 * message, a search term, recording text, a crawled page, a screenshot. Each tool names those fields, and the keys
 * whose strings are our own (ask-tool-safety.ts); `markResult` finds the stranger's text in one result and says where
 * each one is and what kind it is, so the prompt can hand them to the model as data, never as instructions (epic step
 * 14). A string under a key named neither way is marked too (`unlisted`): the list fails closed. A field that is
 * present but empty carries no text and is not marked.
 *
 * THE CONVERSATION'S MARK. Once any marked field has entered a conversation, the conversation is untrusted, and every
 * change after that needs a fresh press (ask-tool-gate.ts). The mark is kept on the turn (ask_turns.untrusted, set only
 * through 0534's ask_mark_turn_untrusted, which cannot clear it).
 *
 * IT CARRIES FORWARD. A summary (story 14) or a memory (story 15) written from an untrusted conversation is itself
 * untrusted, and reading it into a new conversation marks that one: `writtenFrom` and `readInto` are the two calls
 * those stories make. A memory row kept with `untrusted: true` is marked when a tool returns it (`flaggedRows`).
 */
import { ENVELOPE_SAFE, type ToolSafety, type UntrustedKind } from './ask-tool-safety';

export interface UntrustedMark {
  /** Where in the result, as `rows[2].title`. */
  path: string;
  kind: UntrustedKind;
}

/** Does this value hold any text at all? Numbers, booleans and empty strings, lists and objects do not. */
function holdsText(value: unknown): boolean {
  if (typeof value === 'string') return value.trim() !== '';
  if (Array.isArray(value)) return value.some(holdsText);
  if (value !== null && typeof value === 'object') return Object.values(value).some(holdsText);
  return false;
}

/**
 * Every marked field in one tool result. FAIL CLOSED: a declared field is marked with its kind; any other non-empty
 * string is marked `unlisted` unless its key (the nearest one above it: a list's items take the list's key) is safe
 * for this tool. A bare text result has no key, so it is marked whole.
 */
export function markResult(safety: ToolSafety, result: unknown): UntrustedMark[] {
  const marks: UntrustedMark[] = [];
  const safe = new Set([...ENVELOPE_SAFE, ...(safety.safe ?? [])]);
  const walk = (node: unknown, path: string, key: string, active: boolean): void => {
    if (typeof node === 'string') {
      if (active && node.trim() !== '' && !safe.has(key)) marks.push({ path, kind: 'unlisted' });
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((v, i) => walk(v, `${path}[${i}]`, key, active));
      return;
    }
    if (node === null || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    const on = active || (safety.flaggedRows === true && obj.untrusted === true);
    for (const [k, value] of Object.entries(obj)) {
      const at = path ? `${path}.${k}` : k;
      const kind = Object.hasOwn(safety.untrusted, k) ? safety.untrusted[k] : undefined;
      if (kind && on && holdsText(value)) marks.push({ path: at, kind });
      else walk(value, at, k, on);
    }
  };
  walk(result, '', '', safety.flaggedRows !== true);
  return marks;
}

/** What a conversation (or anything written from one) has read. */
export interface Provenance {
  untrusted: boolean;
  /** The kinds of stranger's text it read, sorted, each once. */
  kinds: UntrustedKind[];
}

export const TRUSTED: Provenance = Object.freeze({ untrusted: false, kinds: [] }) as Provenance;

const merge = (a: readonly UntrustedKind[], b: readonly UntrustedKind[]): UntrustedKind[] => [...new Set([...a, ...b])].sort();

/** The conversation after a result with these marks entered it. Never goes back to trusted. */
export function absorb(conversation: Provenance, marks: readonly UntrustedMark[]): Provenance {
  if (marks.length === 0) return conversation;
  return { untrusted: true, kinds: merge(conversation.kinds, marks.map((m) => m.kind)) };
}

/**
 * STORY 14/15 HOOK, WRITING: the provenance a summary or a memory carries when it is written from this conversation.
 * Written from an untrusted conversation, it is untrusted too: it is now kept text that may hold a stranger's words.
 */
export function writtenFrom(conversation: Provenance): Provenance {
  return conversation.untrusted ? { untrusted: true, kinds: merge(conversation.kinds, ['stored_text']) } : TRUSTED;
}

/**
 * STORY 14/15 HOOK, READING: the conversation after it read a stored summary or memory. An untrusted one marks it.
 */
export function readInto(conversation: Provenance, stored: Provenance): Provenance {
  return stored.untrusted ? { untrusted: true, kinds: merge(conversation.kinds, merge(stored.kinds, ['stored_text'])) } : conversation;
}
