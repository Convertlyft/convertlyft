/**
 * CVL-583 v6 — nothing reaches the page unchecked. For every sentence the writer sent:
 *  1. every number in it binds to one fact by value, unit and group (bind.ts: the writer phrases facts freely, owner
 *     30 Oct), and a {{fact}} it places exists; a page, an error's name or the review's dates print as the fact does;
 *  2. every fact it cites resolves: a read fact to the value at its answer's path, a worked-out fact to its inputs;
 *  3. it passes checkClaim (cvl_check_claim's rules) against receipts built from the answers it cites, the way the
 *     door stores them; a number is already settled by 1–2, so only the other rules can refuse it;
 *  4. a word for a rise or a fall agrees with the facts it compares;
 *  5. no banned, retired, vague or jargon word, no effort claim, no raw error text, and no internal name.
 * A sentence that fails takes its item (or plan row) out; the writer gets one rewrite with the reasons.
 */
import { checkClaim, type ClaimReceipt } from '../../../.archive/web/lib/mcp/check-claim';
import { figuresFor } from '../../../apps/mcp-server/lib/receipt';
import { BANNED } from '../../../packages/db/src/owner-words';
import { at, type FactBook } from './facts';
import { bind } from './bind';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Refusal { where: string; sentence: string; why: string }

const PLACE = /\{\{(\w+)\}\}/g;
const RETIRED = [/\brank tracking\b/i, /\bweekly (?:summary|email)\b/i, /\bpages crawled\b/i, /(?<![\w-])spider(?![\w-])/i, /\bbrand terms\b/i];
/** Read on another day these point at the wrong days ("next month" in a check is the next review, and stays). */
const RELATIVE = /\b(?:this|last) (?:week|month|year)\b|\btoday\b|\byesterday\b|\brecently\b(?! viewed)/i;
/** A raw error message, code location or web address: a developer's fix step only (Orch 30 Oct #1, #6). */
const RAW = /\b(?:Type|Reference|Syntax|Range)Error\b|\bCannot read\b|\bis not (?:an object|defined|a function)\b|\/cdn\/|\w_fn\b|https?:\/\/|\bwww\.\w|\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\//;
/** Words an owner does not use (Orch 30 Oct #8; the glossary says "share who clicked"). */
const JARGON = /\bclean(?:ing)? the base\b|\bloud\b|\bCTR\b/i;
/** A count written in words before what it counts ("ten visits"): a number that is not a fact. */
const NUMBER_WORD = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|forty|fifty|hundred|hundreds|thousand|thousands|dozen)\s+(?:visits?|people|persons?|sales?|orders?|clicks?|presses|enquiries|sign-ups?|loads?|views?|percent)\b/i;
/** "many people" where the reads hold the count; effort or time a step takes, which no read measures (Orch r2 #3, #4). */
const VAGUE = /\b(?:many|several|some|a few|lots of|a lot of|plenty of|numerous)\s+(?:people|visits|visitors|shoppers|users|clicks|sales|orders|presses|buyers)\b/i;
const EFFORT = /\bin (?:an?|one|two|half an?|under an?) (?:afternoon|hour|morning|minute|day|evening)s?\b|\bunder an hour\b|\bquick win\b|\b(?:takes|within) (?:minutes|an hour)\b/i;
/** "that blog post" with nothing on the line to say which (Orch r2 #5). */
const POINTER = /\b(?:that|this) (?:blog post|post|page|article|product|error|search|query|form)\b/i;
const INTERNAL = /\bcvl_[a-z_]+\b|\b[a-z]+_[a-z_]+\(|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/;
/** A value that never printed right ("null check" in a developer's fix is a word, not this). */
const BROKEN = /\bundefined\b|\bNaN\b|\[object Object\]/;
const UP = /\b(?:rose|risen|grew|grown|climbed|increased|more than|higher)\b|(?<![\w-])up(?![\w-])/i;
const DOWN = /\b(?:fell|fallen|dropped|declined|decreased|fewer than|lower)\b|(?<![\w-])down(?![\w-])/i;


export class Verifier {
  readonly refused: Refusal[] = [];
  /** The facts each printed sentence cited, by where it stands ("a", "cover", "plan"): the reads appendix's "used in". */
  readonly cited = new Map<string, Set<string>>();
  /** The facts each printed sentence cites, by its printed text: the editor's rewrite must keep exactly these. */
  readonly idsOf = new Map<string, string[]>();
  checked = 0;
  private held: string[] | null = null;
  used(where: string, ids: string[]) { this.use(where, ids); }
  private use(where: string, ids: string[]) { const k = where.split('.')[0]!; const s = this.cited.get(k) ?? new Set<string>(); ids.forEach((i) => s.add(i)); this.cited.set(k, s); }
  constructor(readonly book: FactBook) {}

  /** Does each cited fact still match its evidence? Read facts at their path; worked-out ones through their inputs. */
  private factOk(id: string): string | null {
    const f = this.book.get(id);
    if (!f) return `no fact {{${id}}}`;
    if (f.src?.path) {
      const raw = at(this.book.g.answers[f.src.label], f.src.path);
      const v = Array.isArray(raw) ? raw.join(', ') : raw;
      return v === f.value ? null : `{{${id}}} no longer matches ${f.src.label} ${f.src.path}`;
    }
    if (f.from) return f.from.every((x) => this.book.get(x)) ? null : `{{${id}}} lost an input`;
    return f.how ? null : `{{${id}}} has no evidence`;
  }

  /** The sentence filled with each fact's display, or the reasons it cannot be printed. */
  sentence(where: string, raw: unknown): string | null {
    if (typeof raw !== 'string' || !raw.trim()) return '';
    // A non-breaking hyphen (‑) reads as a hyphen: "follow‑up" is not the word "up".
    // The worth kind's own word, copied into the sentence, is said in words.
    const text = raw.trim().replace(/[\u2010\u2011]/g, '-').replace(/\bnot_measured\b/g, 'not measured');
    const fail = (why: string) => { this.refused.push({ where, sentence: text, why }); return null; };
    // A {{fact}} the writer placed (still accepted) must exist and match its evidence.
    const placed = [...text.matchAll(PLACE)].map((m) => m[1]!);
    for (const id of placed) { const bad = this.factOk(id); if (bad) return fail(bad); }
    // "with a higher a 1.9% share": an article before a fact that brings its own (Orch r3 b).
    const doubled = [...text.matchAll(/\b(?:a|an|the)\s+(?:[a-z]+\s+)?\{\{(\w+)\}\}/gi)].some((m) => /^(?:a|an|the)\s/i.test(this.book.get(m[1]!)!.display));
    if (doubled) return fail('a doubled article: the fact already starts with its own');
    const filled = text.replace(PLACE, (_, id: string) => this.book.get(id)!.display);
    // Every number bound to its fact by value, unit and group (bind.ts); nothing unbound prints.
    const bound = bind(this.book, filled, placed);
    if (bound.error) return fail(bound.error);
    const ids = [...new Set([...placed, ...bound.ids])];
    // Two different facts that read the same ("a script error and a script error") say nothing apart (Orch r2 #2).
    const shown = [...new Set(placed)].map((id) => this.book.get(id)!.display);
    if (new Set(shown).size < shown.length) return fail('two facts that read the same: say what tells them apart');
    // The writer's own words: a fact's text is the site's (its funnel's name, a page title), never ours to judge.
    const prose = ids.reduce((t, id) => t.split(this.book.get(id)!.display).join(' '), filled);
    if (Object.keys(BANNED).some((w) => new RegExp(`(?<![\\w-])${w}(?![\\w-])`, 'i').test(prose.replace(/\([^()]*\)/g, ' ')))) return fail('a banned word (owner-words BANNED)');
    if (RETIRED.some((r) => r.test(prose))) return fail('a retired word');
    if (RELATIVE.test(prose)) return fail('a relative time: name the dates of the window');
    if (JARGON.test(prose)) return fail('jargon: say it in an owner’s words ("share who clicked")');
    if (NUMBER_WORD.test(prose)) return fail('a count in words: write the number a fact holds');
    if (VAGUE.test(prose)) return fail('a vague count ("many people"): give the count a fact holds');
    if (EFFORT.test(prose)) return fail('an effort or time claim no read measures');
    // Inside an item its title names the thing; a to-do, page 1 and the plan stand alone.
    if (POINTER.test(prose) && !ids.length && /\.r\d+$|^cover\.a\d+\.title$|^plan\.\w+\.change$/.test(where)) return fail('"that page" with nothing to say which: name it');
    if (INTERNAL.test(prose)) return fail('an internal name or a placeholder value');
    if (BROKEN.test(prose)) return fail('a value that did not print (undefined, NaN)');
    if (!where.endsWith('fix.step') && RAW.test(filled)) return fail('a raw error message or web address in the owner’s words: name the error plainly; the raw message goes in the developer fix only');
    // A developer's fix may give an address only on the site's own host, or one a fact prints whole (Orch review #1802),
    // with or without http(s):// (r2: "www.evil.example/patch.js", "evil.example/patch.js").
    const host = String((this.book.g.answers.workspaces as Any | undefined)?.workspaces?.[0]?.site_url ?? '').replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
    const addresses = (filled.match(/https?:\/\/[^\s"'<>()]+|\bwww\.[^\s"'<>()]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s"'<>()]*/gi) ?? []).map((u) => u.replace(/[.,;:!?]+$/, ''));
    const foreign = addresses.find((u) => {
      const h = u.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '');
      return !(host && (h === host || h.endsWith(`.${host}`))) && ![...this.book.facts.values()].some((f) => f.display.includes(u));
    });
    if (foreign) return fail(`an address off the site: ${foreign.slice(0, 60)}`);
    // A fact id or an answer's own enum word typed as text; an event key in a developer's fix step (add_to_cart) is fine.
    const snake = prose.match(/\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g) ?? [];
    if (snake.some((w) => this.book.get(w) || w === 'not_measured' || !where.endsWith('fix.step'))) return fail('a fact id or a code word written as text; say "not measured" in words');
    if (/\b(\w{3,})\s+\1\b/.test(filled)) return fail('a word said twice');
    // "… next review — Confirmed fixed.": a fragment tacked on after a dash (Orch r4 #3).
    if (/\s[—–]\s*(?:\S+\s*){1,3}$/.test(filled)) return fail('a fragment tacked on at the end');
    // A page's headline fits two lines (Orch r4 #4).
    if (/\.p\d+\.title$/.test(where) && filled.length > 90) return fail('a headline over 90 characters: say it shorter');
    // The writer's own words around a placed fact repeat the fact's label ("on Phones 0.5% of visits on Phones").
    const pairsOf = (t: string) => { const w = t.toLowerCase().match(/[a-z][a-z'-]*/g) ?? []; return w.slice(1).map((x, i) => `${w[i]} ${x}`).filter((p) => !/^(?:of|in|on|the|a|an|and|to|from|with|by|at|for) (?:of|in|on|the|a|an|and|to|from|with|by|at|for)$/.test(p)); };
    const own = new Set(pairsOf(prose));
    if (placed.some((id) => pairsOf(this.book.get(id)!.display).some((p) => own.has(p) && /^(?:on|hit|of|added|visits)\b/.test(p)))) return fail('the words around a fact repeat its label: the fact already says it');
    // A rise or a fall, said of a pair this window / the window before, must be the way the numbers went.
    const pairs = ids.filter((id) => id.endsWith('_w') && ids.includes(`${id.slice(0, -2)}_b`));
    // One pair: the rise or fall words are about it. With more than one, a word may be about either, so it is not judged.
    for (const id of pairs.length === 1 ? pairs : []) {
      const now = this.book.get(id)!.value; const was = this.book.get(`${id.slice(0, -2)}_b`)!.value;
      if (typeof now === 'number' && typeof was === 'number') {
        if (UP.test(prose) && !DOWN.test(prose) && now < was) return fail(`says it rose, but {{${id}}} fell`);
        if (DOWN.test(prose) && !UP.test(prose) && now > was) return fail(`says it fell, but {{${id}}} rose`);
      }
    }
    // checkClaim on the filled sentence; numbers are settled above, so a number it cannot bind is not a refusal.
    const receipts: ClaimReceipt[] = [...new Set(ids.map((id) => this.book.get(id)!.src?.label).filter(Boolean) as string[])]
      .filter((l) => this.book.g.answers[l]).map((l) => ({ id: l, figures: figuresFor(this.book.g.answers[l]!), query: (this.book.g.calls.find((c) => c.label === l)?.args ?? {}) }));
    if (receipts.length) {
      const v = checkClaim(filled, receipts);
      // A date the sentence cites as a fact (a tag's last event) is that fact, not a window of the review.
      const citedDate = !v.ok && v.rule_code === 'window_mismatch' && ids.some((id) => this.book.get(id)!.display.includes(v.offending_span));
      // A rise or fall said of a pair this window / the window before was checked against both facts just above.
      // A check says what the next review should read; "rising" there is a future, not a claim about the days before.
      // An instruction ("move it higher") is not a claim about the days before either.
      const pairChecked = !v.ok && v.rule_code === 'no_previous_window' && (pairs.length > 0 || /\.(?:check|change|step|title)$/.test(where));
      if (!v.ok && v.rule_code !== 'numeral_unsupported' && !citedDate && !pairChecked) return fail(`claim check: ${v.rule_code} at "${v.offending_span}"`);
    }
    this.checked += 1;
    if (this.held) this.held.push(...ids); else this.use(where, ids);
    this.idsOf.set(filled, ids);
    return filled;
  }

  /** Every string field of an object, filled; null when any of them fails (the whole item goes). */
  /** The editor's sentence, or the writer's own when the edit fails its checks (the edit's refusal is marked .edit). */
  best(where: string, raw: unknown, alt?: unknown): string | null {
    const before = this.refused.length;
    const s = this.sentence(where, raw);
    if (s !== null || alt === undefined || alt === raw) return s;
    this.refused.slice(before).forEach((r) => { r.where = `${r.where}.edit`; });
    return this.sentence(where, alt);
  }

  fill<T>(where: string, obj: T, keys: string[], alt?: T): T | null {
    const out = structuredClone(obj) as Any;
    // An object's facts count as used only when all of it prints.
    this.held = [];
    for (const key of keys) {
      const parts = key.split('.'); let holder = out;
      for (const p of parts.slice(0, -1)) holder = holder?.[p];
      if (!holder) continue;
      const last = parts.at(-1)!;
      const altHolder = alt ? parts.slice(0, -1).reduce<Any | undefined>((h, p) => h?.[p], alt as Any) : undefined;
      const filled = this.best(`${where}.${key}`, holder[last], altHolder?.[last]);
      if (filled === null) { this.held = null; return null; }
      holder[last] = filled;
    }
    const ids = this.held; this.held = null; this.use(where, ids);
    return out as T;
  }
}
