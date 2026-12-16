/**
 * CVL-583 v6 — the editor (Orch 30 Oct, r2 #1): one call per draft that repairs the writer's sentences the checks would
 * refuse, each sent with the reason it fails and the facts it may say. Nothing is called when every sentence passes.
 * A repair is checked like any sentence (verify.ts: every number bound to its fact), the repair first and the writer's
 * own sentence if the repair fails (`fill(…, alt)`), so an edit can only help. A developer's fix step, the labels and
 * the skills' rows are not edited.
 */
import type { FactBook } from './facts';
import { parseJson, type Call } from './writer';

const SPINE = [
  'You repair sentences of a website owner’s site review that failed the review’s checks. Each comes with "fails": the reason. Rewrite it so it passes, keeping its meaning: plain, natural English a busy owner reads once.',
  'Numbers only as "facts" give them, in digits, with the word each counts and whose it is beside it ("200 visits on Phones"); a percent may be rounded, a count never. Dates only as the windows are written. No number of your own.',
  'Never a vague count ("many people", "some people": give the number), an effort or time ("in an afternoon"), a relative time ("this week"), a raw error message or file, or a word like CTR.',
  'Reply with JSON only: {"k": "your sentence"} for every k you were given.',
].join('\n');

/** Fields that are words, not a sentence an owner reads, or a developer's text: never edited. */
const SKIP = /(?:^|\.)(?:stage|kind|who|size|skill|status|type|label|eyebrow|name|applied|step)$|^skills\./;

/** Every string leaf of a draft, by its path ("pages.0.blocks.1.items.0.seen"). */
function leaves(x: unknown, path = '', out: Array<[string, string]> = []): Array<[string, string]> {
  if (typeof x === 'string') { if (x.trim() && !SKIP.test(path)) out.push([path, x]); }
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) leaves(v, path ? `${path}.${k}` : k, out);
  return out;
}

/** The draft with each failing sentence the editor repaired; the rest as the writer wrote them. */
export async function editDraft<T>(draft: T, book: FactBook, call: Call, fails: (path: string, text: string) => string | null): Promise<T> {
  const failing = leaves(draft).map(([p, t]) => [p, t, fails(p, t)] as const).filter(([, , why]) => why);
  if (!failing.length) return draft;
  const facts = [...book.facts.values()].filter((f) => /\d/.test(f.display)).slice(0, 300).map((f) => `${f.display} — ${f.meaning}`);
  let reply: Record<string, unknown>;
  try { reply = parseJson(await call({ facts, sentences: Object.fromEntries(failing.map(([p, t, why]) => [p, { text: t, fails: why }])) }, SPINE)); } catch { return draft; }
  const out = structuredClone(draft) as Record<string, unknown>;
  for (const [path] of failing) {
    const edited = reply?.[path];
    if (typeof edited !== 'string' || !edited.trim()) continue;
    const keys = path.split('.'); let holder = out as Record<string, unknown>;
    for (const k of keys.slice(0, -1)) holder = holder[k] as Record<string, unknown>;
    holder[keys.at(-1)!] = edited.trim();
  }
  return out as T;
}
