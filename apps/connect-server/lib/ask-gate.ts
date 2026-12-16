/**
 * ASK'S CITATION GATE — the reason a model is allowed near an owner's numbers.
 *
 * The model NARRATES and ROUTES. It never produces a figure. Every number an
 * owner reads on the Ask page came out of a typed payload that a query
 * produced, and the model can only refer to one by its id: it writes
 * `{{kpi.sessions}}` and the SERVER renders the span, the unit and the
 * evidence chip. The model never chooses a unit and never types a numeral.
 *
 * THIS IS ARITHMETIC ON THE TOKEN STREAM, NOT A PROMPT. A system message
 * asking a model to cite is a request; this is a gate. Four rules:
 *
 *   (a) a reference the payload cannot resolve blocks the answer.
 *   (b) a digit ANYWHERE outside a resolved reference blocks the answer,
 *       EXCEPT a word this sheet's own ids and labels already contain — see
 *       `namedDigitWords`. A metric's name is not a figure.
 *   (c) a digit-bearing string the model may legitimately quote — a page path
 *       `/product-2`, a date, an error code — is itself a citation, carried
 *       with `unit: 'text'`. Without this, the first honest question about a
 *       numbered page would refuse, and rule (b) would read as a bug.
 *   (d) a comparative or causal word within eight tokens of a FIGURE reference
 *       whose citation carries no `delta` blocks the answer. Rules (a) and (b)
 *       prove a numeral is REAL; they say nothing about the CLAIM around it.
 *       "conversion fell to {{kpi.rate}}" resolves cleanly and is an invention
 *       unless something measured the fall. This rule is what closes that.
 *       FIGURE is load-bearing — see `QUANTITIES` below. A page name and a
 *       date are citations too, and neither can be said to have moved.
 *
 * STREAMED, NOT CHECKED AT THE END. Text already painted on an owner's screen
 * cannot be un-painted, so the gate is a transducer: it holds a partial `{{`
 * until it closes, holds a trailing partial word until a boundary arrives, and
 * the instant a bare digit shows up it emits a refusal and goes silent. The
 * client clears whatever it had painted and shows the refusal instead.
 *
 * Pure. No I/O, no fetch, no database. Seam-tested in tests/ask-gate.test.ts.
 */
import { ASK_PANE } from '../../../packages/db/src/owner-words.ts';

/** How a figure is rendered, decided by the SERVER from the query that
 *  produced it. A model that could pick a unit could turn a count into a
 *  percentage without ever typing a digit. */
export type CitationUnit = 'count' | 'percent' | 'ms' | 'usd' | 'date' | 'text';

export interface Citation {
  id: string;
  /** Already rendered, by the code that read the row. Never re-formatted here. */
  value: string;
  unit: CitationUnit;
  /** What the figure IS, in the owner's words. Shown beside it. */
  label: string;
  /**
   * HOW THIS FIGURE CAME TO BE, and `exploratory` joined the three on
   * 2026-08-31 (design §5.3). measured = counted from this site's own events.
   * indexed = read from our records. modelled = estimated, never counted.
   * exploratory = the answer to a question nobody wrote a reader for, compiled
   * from a structured request against the daily rollups. It may be SHOWN, and
   * it may never enter a digest, back a proposal, start or stop an experiment,
   * or be recorded as a finding — because a sandbox cannot tell you the model
   * picked the wrong definition, only that it picked a legal one.
   */
  evidence: 'measured' | 'indexed' | 'modelled' | 'exploratory';
  /** The tool whose result this came out of — the traceable half of the claim. */
  tool: string;
  window?: string | null;
  /** A MEASURED comparison, rendered. Its presence is what rule (d) permits a
   *  comparative sentence on. Absent means nobody measured a change. */
  delta?: string | null;
}

export type CitationPayload = Record<string, Citation>;

export type GateEvent =
  | { type: 'text'; text: string }
  | {
      type: 'citation';
      id: string;
      text: string;
      label: string;
      evidence: string;
      tool: string;
      window: string | null;
    }
  | { type: 'refused'; reason: string; detail?: RefusalDetail };

/**
 * WHAT THE GATE CAUGHT, structured, beside the sentence the person reads.
 *
 * Added 2026-09-01 for the repair pass (`ask-turn.ts`): five of 147 production
 * turns were refused and every one threw the whole answer away, ~$0.10 for
 * nothing shown. A second narration can only fix what it is told, so the
 * refusal now names the token — the bare numeral, the comparative word beside
 * a figure, the unknown reference — and the sentence to the person is
 * unchanged.
 */
export type RefusalDetail =
  | { kind: 'numeral'; word: string }
  | { kind: 'change'; label: string; word: string }
  | { kind: 'unknown_ref'; id: string }
  | { kind: 'unfinished_ref' };

/**
 * The words that turn a figure into a claim about change or cause.
 *
 * FIXED AND TESTED, not inferred. A list a model could grow is a list a model
 * could route around; this one is short enough to read, and every entry earns
 * its place by being something an owner would act on.
 */
export const COMPARATIVE_WORDS = new Set([
  'fell',
  'rose',
  'dropped',
  'climbed',
  'up',
  'down',
  'improved',
  'worsened',
  'better',
  'worse',
  'more',
  'less',
  'increased',
  'decreased',
  'because',
  'caused',
  // 2026-09-26. None appears in the 115 answers production had published.
  'doubled',
  'halved',
  'tripled',
  'grew',
  'jumped',
  'higher',
  'lower',
]);

/**
 * RULE (b) FOR A FIGURE WRITTEN IN WORDS (2026-09-26). Rule (b) tested `/\d/`
 * only, so "one thousand two hundred" published. MAGNITUDES AND PERCENTAGES
 * ONLY, measured: over production's 115 published answers, refusing every
 * number word withholds about one in eleven, all honest ("one gap to note",
 * "two change paths"); this list withholds none. LIMIT: "five sales" still
 * publishes — a small spelled count reads like the steps listed beside it.
 */
const SPELLED_FIGURES = new Set([
  'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
  'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety',
  'hundred', 'hundreds', 'thousand', 'thousands', 'million', 'millions', 'billion', 'billions',
  'dozen', 'dozens', 'percent', 'percentage',
]);

/** "p-seventy-five" names a percentile (LCP's p75), so a `p-` token is a name. */
function spelledFigure(word: string): boolean {
  if (word.startsWith('p-')) return false;
  return word.split('-').some((part) => SPELLED_FIGURES.has(part));
}

/** How far a comparative word reaches. Counted in tokens, both directions. */
export const COMPARATIVE_WINDOW = 8;

/**
 * The unit's rendering, applied by the server.
 *
 * EXPORTED SINCE 2026-08-31, because the readings now reach the page twice: as
 * the sheet, the moment it is read (`meta.readings`), and again in the sentence
 * that quotes one. Both paint the same figure because both come through here —
 * a second renderer would be a second answer to "what does 98.5 percent look
 * like", and the two would drift on the first unit anybody added.
 */
/** A duration as the owner reads it: 1,000 ms and more in tenths of a second rounded half up ("8.5 s"; review #2232:
 *  (9.95).toFixed(1) is "9.9"), less in ms. The stored value stays ms (CVL-770, pitch Q1 at 390, 4 Nov: "8,499 ms"). */
export function durationText(value: string): string {
  const ms = Number(value.replace(/,/g, ''));
  return Number.isFinite(ms) && ms >= 1000 ? `${(Math.round(ms / 100) / 10).toFixed(1)} s` : `${value} ms`;
}

export function renderCitation(citation: Citation): string {
  switch (citation.unit) {
    case 'percent':
      return `${citation.value}%`;
    case 'ms':
      return durationText(citation.value);
    default:
      // CVL-770 (live check, 3 Nov: "- /: 483 visits left…"): a cited page address of "/" is the home page in the
      // owner's words. Only the words: the value, and every link built from it, stay "/".
      return citation.unit === 'text' && citation.value === '/' && citation.id.endsWith('path') ? ASK_PANE.homePage : citation.value;
  }
}

/**
 * WHICH UNITS RULE (d) REACHES — the figures, and only the figures.
 *
 * MEASURED ON THE LIVE Q&A, 2026-08-25. "Which page loses the most people, and
 * what should I fix first?" was withheld entirely, at $0.0154, with:
 *
 *   "'because' says this figure changed, and the reading behind funnels.0_name
 *    carries no measured comparison. Nothing here can say it moved."
 *
 * `funnels.0_name` is a funnel's NAME. A string has no measured comparison
 * because a string is not a quantity — "nothing here can say it moved" is not
 * a true statement about it, it is a category error. And because a causal
 * question almost forces a causal word, this fired on the class of question
 * owners most want answered.
 *
 * A DATE IS EXEMPT FOR THE SAME REASON: it is a moment, not an amount. Nothing
 * is weakened by either — a sentence that puts a comparative near a real
 * FIGURE still refuses, which is the rule's entire purpose, and a comparative
 * with no figure near it was never blocked by anything here.
 */
const QUANTITIES: ReadonlySet<CitationUnit> = new Set(['count', 'percent', 'ms', 'usd']);

/**
 * THE NAMES OF THE READINGS, as words a sentence may carry.
 *
 * MEASURED ON THE LIVE Q&A, 2026-08-31. "what's the update here?" on a shop
 * with a month of traffic was withheld for the numeral in `p75`, written as
 * "speed reads as LCP p75 {{kpi.lcp_p75}}". `p75` is the metric's OWN NAME:
 * it is in that reading's id, and "75th" is in its label. Rule (b) exists so
 * a model cannot produce a FIGURE; it was refusing the model for saying which
 * figure it meant. The visible cost was worse prose for the same number —
 * neighbouring runs wrote "p‑seventy‑five" and "the seventy-fifth percentile"
 * to get past the gate.
 *
 * WHAT IS PERMITTED IS OURS, NOT THE MODEL'S AND NOT THE SITE'S: only the ids
 * and labels on this sheet, both written in this repository. Values are never
 * permitted — a model that could type `1,416` would be producing the figure
 * the server exists to render, with no unit and no evidence chip.
 *
 * AND A TOKEN MUST CARRY A LETTER. `issues.0_events` splits to `0`, and a
 * bare `0` permitted anywhere is "purchase events 0" published as prose. A
 * name has letters in it; a figure does not.
 */
function namedDigitWords(payload: CitationPayload): ReadonlySet<string> {
  const out = new Set<string>();
  for (const citation of Object.values(payload)) {
    for (const source of [citation.id, citation.label]) {
      for (const token of source.toLowerCase().split(/[^a-z0-9]+/)) {
        if (/\d/.test(token) && /[a-z]/.test(token)) out.add(token);
      }
    }
  }
  return out;
}

/**
 * THE VERBS THAT MAKE "up" AND "down" A PARTICLE RATHER THAN A MOVEMENT.
 *
 * MEASURED IN THE SAME REPLAY. "…there are no saved on-file insights yet
 * ({{recall.total}}), so we can set those up now" was withheld as a claim
 * that the ledger had moved. "set up" is one verb, and an assistant that
 * writes plans writes it constantly — so rule (d) was firing on the sentence
 * that offers to do the work.
 *
 * Recognised against the tokens BEFORE, as "due to" is: `up` alone is far too
 * useful to drop from COMPARATIVE_WORDS, because "sessions are up" is the
 * plainest sentence there is about movement, and it still refuses.
 *
 * TWO TOKENS OF REACH, because these verbs separate around their object —
 * "set those up", "back it up", "sign them up". A longer object ("set all of
 * those up") is out of reach and refuses; widen the span if one is ever
 * measured, rather than guessing at it now.
 */
const PARTICLE_VERBS = new Set(['set', 'sign', 'back', 'follow', 'split', 'top', 'open', 'clean']);

/**
 * WRITTEN FOR THE PERSON READING IT, per `voice.md`: plain English, and never
 * a raw citation id — `funnels.0_name` means nothing to the owner of a shop.
 * The figure is named by the label the reading itself carries.
 */
function changeRefusal(label: string, word: string): string {
  return (
    `The answer put "${word}" next to a figure — ${label.toLowerCase()} — as a claim that it ` +
    'changed or that something caused it. Nothing here measured a change: these figures are one ' +
    'snapshot, with no earlier figure to compare against. It was withheld rather than shown as a ' +
    'movement nobody measured. Ask what the figure is, or which page or step it belongs to, and ' +
    'that can be answered.'
  );
}

type Token =
  /** `comparative` is decided WHEN THE WORD IS READ, because it depends on the
   *  word before it — and rule (d) looks both forwards (pushWords) and
   *  backwards (emitRef). Deciding it once here is what stops "set up" being
   *  a particle in one direction and a movement in the other. */
  | { kind: 'word'; word: string; comparative: boolean }
  | { kind: 'ref'; hasDelta: boolean; quantity: boolean; label: string };

/** Strip the punctuation a sentence carries so "fell," matches "fell". */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
    .filter((w) => w.length > 0);
}

const PARTICLE_REACH = 2;

/** "due to" is the one two-word entry, and `to` alone is far too common to
 *  list — so it is recognised against the token before it rather than added. */
function isComparative(word: string, before: readonly Token[]): boolean {
  const previous = before[before.length - 1];
  if (word === 'up' || word === 'down') {
    const near = before.slice(-PARTICLE_REACH);
    if (near.some((t) => t.kind === 'word' && PARTICLE_VERBS.has(t.word))) return false;
  }
  if (COMPARATIVE_WORDS.has(word)) return true;
  return word === 'to' && previous?.kind === 'word' && previous.word === 'due';
}

export interface AskGate {
  push(chunk: string): GateEvent[];
  end(): GateEvent[];
}

/**
 * The transducer.
 *
 * `push` returns the events for what it could decide; anything it could not
 * decide yet is held. Once refused it emits nothing further, ever — a stream
 * that kept talking after a refusal would paint the very sentence the refusal
 * exists to withhold.
 */
export function createAskGate(payload: CitationPayload): AskGate {
  let buffer = '';
  let inRef = false;
  let refused = false;
  const tokens: Token[] = [];
  const named = namedDigitWords(payload);

  const refuse = (reason: string, detail?: RefusalDetail): GateEvent[] => {
    refused = true;
    buffer = '';
    return [detail ? { type: 'refused', reason, detail } : { type: 'refused', reason }];
  };

  /** The tokens before the one just pushed, bounded by the window. */
  const lookback = (): Token[] =>
    tokens.slice(Math.max(0, tokens.length - 1 - COMPARATIVE_WINDOW), -1);

  function pushWords(text: string): GateEvent[] | null {
    for (const word of words(text)) {
      const comparative = isComparative(word, tokens);
      tokens.push({ kind: 'word', word, comparative });
      if (!comparative) continue;
      const bare = lookback().find((t) => t.kind === 'ref' && t.quantity && !t.hasDelta);
      if (bare && bare.kind === 'ref') return refuse(changeRefusal(bare.label, word), { kind: 'change', label: bare.label, word });
    }
    return null;
  }

  function emitText(text: string, out: GateEvent[]): boolean {
    if (text === '') return true;
    const stray = words(text).find((w) => (/\d/.test(w) && !named.has(w)) || spelledFigure(w));
    if (stray !== undefined) {
      out.push(
        ...refuse(
          'The answer contained a numeral that is not one of the figures behind this question. ' +
            'Every figure here comes from a query, so the answer was withheld rather than shown.',
          { kind: 'numeral', word: stray },
        ),
      );
      return false;
    }
    const blocked = pushWords(text);
    if (blocked) {
      out.push(...blocked);
      return false;
    }
    out.push({ type: 'text', text });
    return true;
  }

  function emitRef(id: string, out: GateEvent[]): boolean {
    const citation = payload[id];
    if (!citation) {
      out.push(
        ...refuse(
          `The answer referred to ${id}, which is not one of the figures this question produced. ` +
            'It was withheld rather than shown with a figure nobody measured.',
          { kind: 'unknown_ref', id },
        ),
      );
      return false;
    }
    const hasDelta = typeof citation.delta === 'string' && citation.delta.trim() !== '';
    const quantity = QUANTITIES.has(citation.unit);
    tokens.push({ kind: 'ref', hasDelta, quantity, label: citation.label });
    if (quantity && !hasDelta) {
      const near = lookback().find((t) => t.kind === 'word' && t.comparative);
      if (near && near.kind === 'word') {
        out.push(...refuse(changeRefusal(citation.label, near.word), { kind: 'change', label: citation.label, word: near.word }));
        return false;
      }
    }
    out.push({
      type: 'citation',
      id,
      text: renderCitation(citation),
      label: citation.label,
      evidence: citation.evidence,
      tool: citation.tool,
      window: citation.window ?? null,
    });
    return true;
  }

  function drain(final: boolean): GateEvent[] {
    const out: GateEvent[] = [];
    for (;;) {
      if (refused) return out;
      if (inRef) {
        const close = buffer.indexOf('}}');
        if (close === -1) {
          if (!final) return out;
          out.push(
            ...refuse(
              'The answer stopped in the middle of a citation, so the figure it was about to show was ' +
                'never resolved. Nothing partial is published.',
              { kind: 'unfinished_ref' },
            ),
          );
          return out;
        }
        const id = buffer.slice(0, close).trim();
        buffer = buffer.slice(close + 2);
        inRef = false;
        if (!emitRef(id, out)) return out;
        continue;
      }

      const open = buffer.indexOf('{{');
      if (open !== -1) {
        const text = buffer.slice(0, open);
        buffer = buffer.slice(open + 2);
        inRef = true;
        if (!emitText(text, out)) return out;
        continue;
      }

      if (final) {
        const text = buffer;
        buffer = '';
        emitText(text, out);
        return out;
      }

      // Hold back anything that could still grow: a trailing `{` that may
      // become `{{`, and a trailing partial WORD, because rule (d) matches
      // whole words and a chunk boundary must not be able to split one.
      let keep = buffer.length;
      while (keep > 0 && !/\s/.test(buffer[keep - 1] as string)) keep -= 1;
      if (keep === buffer.length && buffer.endsWith('{')) keep -= 1;
      const text = buffer.slice(0, keep);
      buffer = buffer.slice(keep);
      emitText(text, out);
      return out;
    }
  }

  return {
    push(chunk: string): GateEvent[] {
      if (refused || chunk === '') return [];
      buffer += chunk;
      return drain(false);
    },
    end(): GateEvent[] {
      if (refused) return [];
      return drain(true);
    },
  };
}

export interface GateResult {
  status: 'ready' | 'refused';
  /** The rendered answer. Empty on a refusal — nothing partial is published. */
  text: string;
  /** Citation ids actually used, in the order the answer used them. */
  used: string[];
  reason: string | null;
}

/** The whole-answer form, for a non-streaming caller and for the tests. */
export function gateAnswer(answer: string, payload: CitationPayload): GateResult {
  const gate = createAskGate(payload);
  const events = [...gate.push(answer), ...gate.end()];
  let text = '';
  const used: string[] = [];
  for (const event of events) {
    if (event.type === 'refused') {
      return { status: 'refused', text: '', used: [], reason: event.reason };
    }
    if (event.type === 'text') {
      text += event.text;
      continue;
    }
    text += event.text;
    used.push(event.id);
  }
  return { status: 'ready', text, used, reason: null };
}
