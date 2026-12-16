/**
 * THE CITATION SHEET — how tool payloads become citable figures.
 *
 * Split out of ask-tools.ts at the 500-line ceiling (2026-08-25, the day the
 * SEO readings joined the allowlist). Same law as ever: the rendering computes
 * nothing, and a figure the tool did not return cannot be produced here.
 */
import { durationText, renderCitation, type Citation, type CitationPayload, type CitationUnit } from './ask-gate.ts';
import { ownerDate } from './ask-dates.ts';
import type { CoverageLimits } from './ask-coverage.ts';
import { readingHref } from './ask-links.ts';
import { type AskToolOutcome } from './ask-tools.ts';
import { recallSection } from './ask-recall.ts';
import { METRICS, type MetricSpec } from './ask-metrics.ts';
import { withOwnerNames } from './ask-element-words.ts';
import { seoAuditForAsk } from './ask-seo-view.ts';
import { zoneLabel as zoneWords, zoneParts } from '../../../packages/db/src/workspace-timezone.ts';

/* Citations                                                                 */
/* ------------------------------------------------------------------------ */

type Evidence = Citation['evidence'];

/**
 * HOW A DATE IS SPELLED FOR THIS OWNER (R1).
 *
 * Carried rather than read from a global, because the zone belongs to the
 * REQUEST and two owners can be reading at the same instant. `now` is what
 * "the current year" means and is injected so the year rule can be asserted.
 *
 * This is a re-wording, not a computation: `ownerDate` changes the spelling of
 * the payload's own instant and derives nothing from it, so a `date` citation
 * is still the row's value and the gate's promise still holds.
 */
export interface Wording {
  timeZone: string | null;
  now?: Date;
}

const UTC_WORDING: Wording = { timeZone: null };

/**
 * The rendering, and it computes nothing.
 *
 * `toLocaleString` groups thousands. That is rendering, not computing: the
 * digits are the payload's own, in the payload's own order. Nothing here
 * rounds, divides, or compares — a figure the tool did not return cannot be
 * produced by this module, which is what makes the citation gate's promise
 * mean something. (A duration's WORDS are the one exception, not its value: the
 * sheet line says 1,000 ms and more in seconds, as the answer does — durationText,
 * ask-gate.ts. The stored value keeps the payload's digits.)
 */
function num(value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return value.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

/**
 * THE ONE UNIT CONVERSION IN THIS FILE, and it is a conversion rather than a
 * computation: same quantity, the scale every other percent citation is on.
 *
 * `cvl_kpi` published `crash_free_rate_pct` on 0-100 (its public figures, since
 * CVL-649, are fractions too). `cvl_sessions_summary`
 * publishes `crash_free_rate` as a FRACTION (`sessionSummary` in
 * packages/db) and that fraction was projected straight into a citation whose
 * unit is `percent` — so a site that is 98% crash-free was cited as "0.98%",
 * inside an LLM-narrated answer, where a reader is least likely to question it.
 *
 * Converting here rather than at the reader is the change that fits this lane:
 * the reader is shared with the MCP door, whose callers already read the
 * fraction. The scale a CITATION is on is this module's contract, and
 * `ask-tools.test.ts` now holds every percent citation to it.
 *
 * Rounded to two decimals, the precision `cvl_kpi`'s catalogue `rate()` published,
 * so the two readers cannot differ in the last digit either.
 */
function pct(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.round(value * 10000) / 100;
}

function str(value: unknown): string | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  return null;
}

class Sheet {
  readonly map: CitationPayload = {};

  constructor(
    private readonly tool: string,
    private readonly evidence: Evidence,
    private readonly window: string | null,
    private readonly wording: Wording,
  ) {}

  add(id: string, value: string | null, unit: CitationUnit, label: string): void {
    if (value === null) return;
    this.map[id] = {
      id,
      // THE ONE PLACE A DATE IS RE-WORDED. Every other unit is the payload's
      // own digits in the payload's own order, untouched (a duration too: only
      // its words change, when it is shown, in durationText).
      value: unit === 'date' ? ownerDate(value, this.wording.timeZone, this.wording.now) : value,
      unit,
      label,
      evidence: this.evidence,
      tool: this.tool,
      window: this.window,
      // NO DELTA ANYWHERE YET, and that is a fact rather than an omission:
      // nothing in this catalogue returns a measured comparison. Rule (d) of
      // the citation gate therefore refuses every "it fell" sentence, which is
      // the correct behaviour until a reader exists that measured a change.
      delta: null,
    };
  }

}

type Row = Record<string, unknown>;

const rows = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

/** How many rows of a list become citations. A list longer than this is a page,
 *  not an answer — and every extra row is prompt an owner pays for. */
const LIST_ROWS = 5;

/** Walk a declared dotted path. A numeric segment indexes an array, which is
 *  how `snapshots.0.takenOn` reaches the newest snapshot without a reader
 *  knowing there is a list under it. A path that runs off the end is
 *  `undefined`, and an undefined figure is dropped rather than invented. */
function pick(source: unknown, path: string): unknown {
  let cursor = source;
  for (const segment of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined;
    cursor = (cursor as Row)[segment];
  }
  return cursor;
}

/**
 * Apply the declared transform, then render for the declared unit.
 *
 * NOTHING HERE COMPUTES. A transform changes the SCALE of a value the tool
 * returned (`pct`) or the SHAPE of one (`len`); it never combines two fields,
 * compares them, or derives a rate. The unit then picks the renderer — `text`
 * and `date` carry strings, everything else carries the payload's own digits in
 * the payload's own order.
 *
 * NOTHING HERE WORDS A BOOLEAN EITHER, since 2026-08-30. `yes_no` used to, and
 * the word it produced was quoted straight into prose as a noun: "The tracking
 * tag is **no**, so nothing has arrived…". A reader that measured a state
 * publishes the phrase for it (`ask-metrics.ts` explains the whole reasoning);
 * a boolean that reaches a `text` unit now renders to null and the figure is
 * dropped, which is the failure that cannot mislead anybody.
 */
function render(spec: Pick<MetricSpec, 'unit' | 'transform' | 'words'>, raw: unknown): string | null {
  // CVL-649 S5.3: an enum is said in its words, or not at all.
  if (spec.words) {
    const key = typeof raw === 'string' ? raw : typeof raw === 'boolean' ? String(raw) : null;
    return key !== null && Object.hasOwn(spec.words, key) ? str(spec.words[key]) : null;
  }
  const value = spec.transform === 'pct' ? pct(raw) : raw;
  return spec.unit === 'text' || spec.unit === 'date' ? str(value) : num(value);
}


/**
 * CVL-756: production's cvl_kpi carries the site's own result words in its home block (home.result_word, home.slots:
 * "Sign-ups", "sign-up" on a sign-up site, a shop's own on a shop). The conversion figures are labelled in them, so
 * an owner's "sign-ups" meets its figure (live turn 73ba0167 answered "can't determine" over a figure it held). The ids
 * never change (coverage blocks by id); words that are absent or not plain words leave the generic label.
 */
const PLAIN_WORD = /^[\p{L}\p{N}][\p{L}\p{N} '’-]{0,38}$/u;
/** The home block's words, all or none: one bad word and none of them is trusted. */
function resultWords(payload: Row): { one: string; result: string; rate: string } | null {
  const home = payload.home as { result_word?: { one?: unknown }; slots?: Array<{ key?: unknown; label?: unknown } | null> } | null | undefined;
  const slot = (key: string) => (Array.isArray(home?.slots) ? home!.slots.find((x) => x?.key === key)?.label : undefined);
  const [one, result, rate] = [home?.result_word?.one, slot('result'), slot('result_rate')];
  if (![one, result, rate].every((w) => typeof w === 'string' && PLAIN_WORD.test(w))) return null;
  return { one: one as string, result: result as string, rate: rate as string };
}
function resultLabel(payload: Row, which: 'result' | 'rate', what: string): string | null {
  const w = resultWords(payload);
  return w ? `${w[which]} (${what} ${/^[aeiou]/i.test(w.one) ? 'an' : 'a'} ${w.one})` : null;
}
const PAYLOAD_LABELS: Readonly<Record<string, (payload: Row) => string | null>> = {
  'kpi.converted_sessions': (p) => resultLabel(p, 'result', 'visits that ended in'),
  'kpi.conversion_rate': (p) => resultLabel(p, 'rate', 'share of visits that ended in'),
};

const INSTANT = /^\d{4}-\d{2}-\d{2}T/;
/**
 * CVL-758 (owner Q107): for a site read in its own days (wording.timeZone), a window of instants (cvl_kpi's) is said
 * [removed when published: a note that named a real site or a private business detail]
 * the window was not counted in: the window as the tool wrote it, as before.
 */
function windowWords(w: Row, wording: Wording): string {
  const [from, to, zone] = [String(w.from), String(w.to), wording.timeZone];
  if (zone && INSTANT.test(from) && INSTANT.test(to)) return `${zoneParts(from, zone).date} to ${zoneParts(to, zone).date} (${zoneWords(zone)})`;
  if (zone && w.time_zone === zone) return `${from} to ${to} (${zoneWords(zone)})`;
  return `${from} to ${to}`;
}

function project(name: string, payload: Row, wording: Wording): CitationPayload {
  const window =
    typeof payload.window === 'string'
      ? payload.window
      : typeof (payload.window as Row | undefined)?.from === 'string'
        ? windowWords(payload.window as Row, wording)
        : null;
  const evidence: Evidence =
    payload.evidence === 'measured' || payload.evidence === 'modelled' ? payload.evidence : 'indexed';
  const s = new Sheet(name, evidence, window, wording);

  const spec = METRICS[name];
  // A tool with no declaration cites nothing, and gate rule (a) then refuses
  // every numeral in the answer. That is the correct failure — a reader whose
  // figures nobody has declared has no labels, units or evidence to show.
  if (!spec) return s.map;

  for (const metric of spec.scalars ?? []) {
    const value = render(metric, pick(payload, metric.field));
    // [removed when published: a note that named a real site or a private business detail]
    const floor = value !== null && metric.capped !== undefined && pick(payload, metric.capped) === true;
    s.add(metric.id, floor ? `${value}+` : value, metric.unit, PAYLOAD_LABELS[metric.id]?.(payload) ?? metric.label);
  }

  for (const list of spec.lists ?? []) {
    const most = list.most;
    const where = list.where;
    const listed = where ? rows(pick(payload, list.source)).filter((row) => where(row, payload)) : rows(pick(payload, list.source));
    const all = most ? [...listed].sort((a, b) => (Number(b[most]) || 0) - (Number(a[most]) || 0)) : listed;
    const shown = all.slice(0, list.rows ?? LIST_ROWS);
    shown.forEach((row, i) => {
      for (const column of list.columns) {
        if (column.when && !column.when(row)) continue;
        const id = `${list.prefix}${i}${column.suffix}`;
        s.add(id, render(column, pick(row, column.field)), column.unit, column.label);
      }
    });
    /**
     * A LIST THAT WAS CUT SHORT SAYS SO, AND SAYS HOW MANY THERE WERE.
     *
     * Five rows with no note reads as five rows in total — the reader has no
     * way to tell a complete list from a slice, and neither does the model,
     * which is how "the crawl held no such page" was said about a page the
     * crawl held (2026-09-02).
     *
     * DECLARED AS CITATIONS, not as a flag beside them, and that is the whole
     * design: a sentence about what was left out is then held to exactly the
     * same proof as a sentence about what was shown. The gate resolves these
     * two ids like any other, so the model can write "twelve, of which five are
     * listed" and have it checked.
     *
     * EARNED, NOT ALWAYS PRESENT. A list that fitted has nothing to declare,
     * and two extra rows of prompt on every complete reading is a bill nobody
     * agreed to.
     */
    if (all.length > shown.length) {
      s.add(`${list.prefix}rows_shown`, String(shown.length), 'count', 'Rows listed here');
      s.add(`${list.prefix}rows_total`, String(all.length), 'count', 'How many it returned in all');
    }
  }

  return s.map;
}

/**
 * One row of the sheet, as the page shows it while it waits.
 *
 * The same fields the `citation` frame carries — plus `value` and `unit`, which
 * are what the frame's `text` was rendered FROM, so a page may show the figure
 * or reformat it without a second renderer existing anywhere.
 */
export interface Reading {
  id: string;
  label: string;
  /** The payload's own digits, unrendered. */
  value: string;
  unit: CitationUnit;
  /** `value` through the gate's own renderer: byte-for-byte what the `citation`
   *  frame will carry if the answer quotes this row. */
  text: string;
  evidence: Citation['evidence'];
  tool: string;
  window: string | null;
  /** Where this row opens, when it names a record rather than a figure. Built
   *  server-side (`ask-links.ts`) — a model composing a URL for an owner to
   *  click is the same class of thing as a model composing a figure. */
  href: string | null;
}

/**
 * HOW MANY ROWS RIDE THE FRAME, and it is a bound on the PREVIEW, not on the
 * evidence.
 *
 * Counted from `METRICS`, 2026-08-31: the four-reading deterministic floor
 * declares up to 47 citable rows on a workspace with data in it, and a full
 * turn — four router picks over that floor — up to 139. Painted as a ledger
 * beside prose that has not been written yet, that is not evidence; it is the
 * readings' raw cells, and a ledger nobody can read proves nothing.
 *
 * Twelve, because a turn may run at most eight readings (`MAX_TOOLS_PER_TURN`
 * router picks over the four-reading floor, deduped). Twelve leaves every
 * reading that ran its headline figure with room for the fullest to show a
 * second, and stops at a list a person can take in during the wait.
 *
 * NOTHING IS HIDDEN FROM THE ANSWER. The model's brief still carries the whole
 * sheet, the gate still resolves against the whole sheet, and a row the answer
 * quotes arrives as its own `citation` frame carrying the same id — so a row
 * left off this frame is late, never missing. And a row that IS on it carries
 * exactly what the gate will later emit for it, which is the property that
 * matters: the preview and the finished answer never disagree about a figure.
 */
export const READINGS_ON_FRAME = 12;

/**
 * THE READINGS, THE MOMENT THEY EXIST.
 *
 * Measured on staging, ten turns, 2026-08-31: the narration's time to first
 * token is a median 9.4 seconds, and the gap between the write step opening and
 * the first word of thinking is a median 8.7 seconds. Through the whole of it
 * the readings pane was empty — not because nothing had been read, but because
 * a row only reached the page as a `citation` frame emitted BY THE GATE, mid
 * answer, when the model happened to mention one.
 *
 * SO THE SAME ROWS GO OUT ON `meta`, which is already sent right after the
 * readings and before a word is narrated. This is not a new measurement and not
 * a prediction of what the answer will say: these readings ARE read at that
 * moment, by queries that have already returned, and a page that shows them is
 * showing what the product measured. What it must not claim is that the answer
 * used them — that is the gate's job, and the gate's `citation` frames are
 * unchanged, still carrying the in-sentence anchor for the rows a sentence
 * actually reaches for. The client dedupes by id.
 *
 * AND THE LEDGER NARROWS WHEN THE ANSWER LANDS, ON PURPOSE. The `done` frame
 * carries `citations` — the rows the answer ACTUALLY resolved — and not this
 * sheet, so a page folding both into one list sees rows leave at the end of the
 * turn. That is the ending rather than a glitch, and the thread is the reason:
 * `finishTurn` stores the cited rows and nothing else, so the same turn reopened
 * tomorrow shows the cited rows. Putting the whole sheet on `done` would make
 * the finished turn on screen disagree with the finished turn read back, and
 * would leave figures the answer never used sitting beside the prose as though
 * they had backed it — the exact evidence table `ask-stream.ts` refuses to
 * reconstruct. WHAT WAS READ is the wait's evidence; WHAT WAS CITED is the
 * answer's, and the turn ends on the second.
 *
 * The rows are the sheet's own, after `limits` has already deleted anything
 * this site cannot be measured for — so a figure the gate would refuse to
 * resolve cannot arrive early either.
 *
 * EVERY READING THAT RAN IS SHOWN BEFORE ANY READING IS SHOWN TWICE. The rows
 * are taken one per reading, round the readings, in the sheet's own order
 * within each — which is scalars first, since that is the order `project`
 * writes them. So a turn that read the tag, the errors and the sessions says
 * something about all three before it says a second thing about any, and the
 * eleven headline figures of one reading cannot crowd out the other three.
 */
export function sheetReadings(citations: CitationPayload): Reading[] {
  const lanes = new Map<string, Citation[]>();
  for (const c of Object.values(citations)) {
    const lane = lanes.get(c.tool);
    if (lane) lane.push(c);
    else lanes.set(c.tool, [c]);
  }
  const out: Reading[] = [];
  const rows = [...lanes.values()];
  for (let depth = 0; depth < Math.max(0, ...rows.map((r) => r.length)); depth += 1) {
    for (const lane of rows) {
      const c = lane[depth];
      if (!c) continue;
      out.push({
        id: c.id,
        label: c.label,
        value: c.value,
        unit: c.unit,
        text: renderCitation(c),
        evidence: c.evidence,
        tool: c.tool,
        window: c.window ?? null,
        href: readingHref(c),
      });
      if (out.length === READINGS_ON_FRAME) return out;
    }
  }
  return out;
}

export interface CitationSheet {
  citations: CitationPayload;
  /** What the model is shown: ids, labels, values and provenance, as lines.
   *  It reads this and writes `{{id}}`; it never writes a numeral. */
  brief: string;
  /** What could NOT be read, said in the same breath, per the voice law. */
  refusals: string[];
  /** What this site cannot be measured for at all — an absence rather than a
   *  refusal. The figures behind these are not on the sheet. */
  limits: string[];
}

/**
 * THE SHEET, AND THE HOLES IN IT.
 *
 * `limits` is not decoration. Its `blocked` ids are DELETED here, so a figure
 * derived from a signal that never arrived cannot be cited at all — the model
 * writing `{{kpi.conversion_rate}}` for a site that has never sent a purchase
 * gets its answer withheld by gate rule (a), which is the same arithmetic that
 * stops it inventing a numeral. A prompt asking it to be careful is a request;
 * an id that does not exist is a wall.
 *
 * WHAT COULD NOT BE READ NOW REACHES THE MODEL. Refusals used to be returned
 * for the meta frame the browser renders and were never put in the prompt, so
 * the narration answered around a hole it could not see — while the spine told
 * it to "say the limit in the same breath". It could not: it did not know.
 */
export function buildCitations(
  outcomes: readonly AskToolOutcome[],
  limits?: CoverageLimits,
  wording: Wording = UTC_WORDING,
): CitationSheet {
  const citations: CitationPayload = {};
  const refusals: string[] = [];
  for (const outcome of outcomes) {
    if (!outcome.ok) {
      refusals.push(`${outcome.name}: ${outcome.refusal ?? 'no reason given'}`);
      continue;
    }
    const payload = outcome.payload;
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) continue;
    // CVL-770: a clicked element and a form as the owner says them (ask-element-words.ts), never `div.wrap`.
    // CVL-770 (pitch Q7): a site audit is read from the crawl its findings come from (ask-seo-view.ts).
    const shown = seoAuditForAsk(outcome.name, withOwnerNames(outcome.name, payload as Row)) as Row;
    Object.assign(citations, project(outcome.name, shown, wording));
  }
  for (const id of limits?.blocked ?? []) delete citations[id];

  const lines = Object.values(citations).map(
    (c) =>
      `{{${c.id}}} = ${c.unit === 'ms' ? durationText(c.value) : `${c.value}${c.unit === 'percent' ? '%' : ''}`}` +
      ` — ${c.label} (${c.evidence}, from ${c.tool}${c.window ? `, ${c.window}` : ''})`,
  );
  // THE LEDGER AS A SECTION (T3.4), grouped by kind with age and evidence —
  // the same ids the lines above already declare, read in a shape that says
  // what they are. `ask-recall.ts` builds it; nothing there adds a claim.
  lines.push(...recallSection(citations));
  const cannot = [...(limits?.lines ?? []), ...refusals];
  if (cannot.length > 0) {
    lines.push('', 'WHAT CANNOT BE MEASURED HERE — say this, do not report it as zero:');
    for (const line of cannot) lines.push(`- ${line}`);
  }
  return { citations, brief: lines.join('\n'), refusals, limits: limits?.lines ?? [] };
}

