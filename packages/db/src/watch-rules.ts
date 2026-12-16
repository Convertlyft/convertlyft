/**
 * THE WATCHER'S RULES — what is worth waking somebody for.
 *
 * §8, and the shape is a cost decision before it is a product one. The owner
 * asked for live rather than nightly. The obvious way — run the existing batch
 * [removed when published: a note that named a real site or a private business detail]
 * mostly find nothing, because every run pays a model whether or not anything
 * happened. So: cheap deterministic rules run continuously, and a model is paid
 * ONLY when one trips. Cost scales with findings rather than with time.
 *
 * PURE, AND THAT IS DELIBERATE. Every rule here takes numbers and returns a
 * verdict. It reads no database and calls nothing, so the whole of what the
 * product considers alarming can be tested without fixtures, and the same rules
 * run wherever the sweep is scheduled — which is still an open question (§13:
 * [removed when published: a note that named a real site or a private business detail]
 * to). Nothing here depends on that answer.
 *
 * A TRIP IS NOT A FINDING. It says "look at this", and the model is what turns
 * it into a sentence. Anything phrased here is the trigger's own description,
 * never a conclusion about the site — `voice.md` still governs everything an
 * owner reads.
 */
import { elementLabel } from './element-label';
import { scrubText } from './scrub-text';

/** The longest an error title may run inside a trip's sentence. */
const TITLE_CAP = 120;

/**
 * An error's title as a trip may quote it. The title is whatever a visitor's browser threw — it can
 * carry an email, a token, a whole query string — and the trip's words go to the ops Telegram chat, so
 * it is scrubbed (`scrub-text.ts`, a leaf with no imports) and capped, with an ellipsis saying so.
 */
/** What was clicked, as an owner reads it (S9-4): its visible label when it reads whole, else "a button or
 *  link" — never the store's placeholder, never a label cut short. */
export function clickedThing(element: string): string {
  const label = element === 'an element' ? null : elementLabel(scrubText(element ?? ''));
  return label ?? 'a button or link';
}

function quotedTitle(title: string): string {
  const clean = scrubText(title);
  return clean.length <= TITLE_CAP ? clean : `${clean.slice(0, TITLE_CAP - 1)}…`;
}

export type TripKind =
  | 'tag_quiet'
  | 'dead_clicks'
  | 'rage_clicks'
  | 'form_abandon'
  | 'new_error_group'
  // ADDED 2026-09-02, from an inventory of what the tracker already sends and
  // [removed when published: a note that named a real site or a private business detail]
  // (1,654 / 644 / 574), resource_error (812) and bot_filtered (1,839). Every
  // one of them was arriving, being stored, and reaching nobody.
  | 'page_slow'
  | 'checkout_drop'
  | 'resource_broken'
  | 'bot_storm';

export interface Trip {
  readonly kind: TripKind;
  /** What tripped, in the trigger's own words — never a conclusion. */
  readonly what: string;
  /** Stable per (workspace, kind, subject) so the same thing does not wake
   *  somebody twice. See `tripKey`. */
  readonly subject: string;
  /** Rough ordering only. A quiet tag outranks friction because a site that
   *  has stopped reporting makes every other reading a lie. */
  readonly severity: 1 | 2 | 3;
}

/**
 * R1 — THE PLAIN NAME OF EVERY RULE, so no owner ever meets `tag_quiet`.
 *
 * `Record<TripKind, string>` is the whole guard: a kind added to the union
 * above without a name here is a TYPECHECK FAILURE, not a raw id that reaches
 * a frame and is noticed by a customer.
 */
export const WATCH_RULE_NAMES: Record<TripKind, string> = {
  tag_quiet: 'Tag gone quiet',
  dead_clicks: 'Clicks that do nothing',
  rage_clicks: 'Repeated clicking',
  form_abandon: 'Form being abandoned',
  new_error_group: 'A new error group',
  page_slow: 'Page got slower',
  checkout_drop: 'Checkout step losing people',
  resource_broken: 'Something on the page failing to load',
  bot_storm: 'A wave of crawler traffic',
};

/** The name for a stored kind. A row written by a rule that has since been
 *  retired still has to read as English rather than as an id, so the fallback
 *  is a sentence and not the column's own value. */
/** QA-124: a form by its name, or — with none (the subject falls back to the page) — as the form on that page. */
export function formNamed(form: string): string {
  return form.startsWith('/') ? `the form on ${form}` : `“${form}”`;
}

export function watchRuleName(kind: string): string {
  return (WATCH_RULE_NAMES as Record<string, string>)[kind] ?? 'A rule that no longer runs';
}

/**
 * How long it has been quiet, the way a person says it.
 *
 * Hours up to two days, whole days beyond — "646 hours" is a number the reader
 * has to divide before it means anything. Rounded DOWN on both sides, so the
 * sentence never claims more time has passed than has.
 */
export function quietFor(hours: number): string {
  const whole = Math.floor(hours);
  return whole <= 48 ? `${whole} hours` : `${Math.floor(whole / 24)} days`;
}

export interface WatchInput {
  /** Hours since the last event of any kind. Null when nothing ever arrived. */
  readonly hoursSinceLastEvent: number | null;
  /** Events in the last day, and the daily median over the fortnight before. */
  readonly eventsToday: number;
  readonly eventsMedian: number;
  /** People hitting a dead click on one element today, and its own history. */
  readonly deadClicks: readonly { element: string; path: string; peopleToday: number; peopleMedian: number }[];
  readonly rageClicks: readonly { element: string; path: string; peopleToday: number }[];
  /** Forms: sessions that started, sessions that submitted, today. */
  readonly forms: readonly { form: string; starts: number; submits: number }[];
  /** Issues in the owner's own code seen for the first time today, by fingerprint. */
  readonly newErrors: readonly { fingerprint: string; title: string; people: number }[];
  /** Largest contentful paint, 75th percentile, per page: today and its own
   *  fortnight, with the sample counts behind both. */
  readonly speed: readonly {
    path: string;
    todayMs: number;
    baselineMs: number;
    todaySamples: number;
    baselineSamples: number;
  }[];
  /** Sessions that reached each commerce step today, and the fortnight median
   *  of the same. */
  readonly commerce: {
    cartToday: number;
    cartMedian: number;
    checkoutToday: number;
    checkoutMedian: number;
  } | null;
  /** Failing resources seen for the first time today: the URL and how many
   *  people hit it. */
  readonly newBrokenResources: readonly { url: string; people: number; status: string | null }[];
  /** Requests the tracker dropped as automated, today and the fortnight median. */
  readonly botsToday: number;
  readonly botsMedian: number;
}

/**
 * A TAG THAT HAS STOPPED SENDING IS THE ONLY THING THAT INVALIDATES EVERYTHING
 * ELSE, so it is the first rule and the loudest. Every other reading on a
 * silent site is a statement about the past being read as the present.
 *
 * Twelve hours rather than one: a small site can genuinely go quiet overnight,
 * and waking somebody at 3am because nobody visited is how an alarm gets muted
 * for good.
 */
const QUIET_HOURS = 12;

/** Below this, a "spike" is two people having a bad afternoon. */
const MIN_PEOPLE = 5;

/** How much above its own history counts as a change worth a look. */
const SPIKE_MULTIPLE = 3;

/**
 * SPEED IS JUDGED AGAINST THE PAGE'S OWN YESTERDAY, never against a threshold
 * off a blog. A page that has always taken 3s is a page with a design problem
 * somebody already knows about; the same page at 6s is a deploy that went out
 * this morning, and that is the one worth interrupting for.
 *
 * The floor is there because a p75 over four readings is not a p75. Measured on
 * this estate: 1,890 web_vitals rows across 98 paths in a fortnight, so a
 * twenty-sample floor keeps the busy pages and drops the long tail.
 */
const SLOW_MULTIPLE = 1.6;
const MIN_VITALS = 20;

/** A checkout step is only readable against a real day's traffic. Below this a
 *  "collapse" is three people changing their minds. */
const MIN_CARTS = 20;

/** A crawler wave is only news when it dwarfs the ordinary one — and it matters
 *  because it distorts every other reading on the page, not because bots are
 *  interesting. */
const BOT_MULTIPLE = 4;
const MIN_BOTS = 50;

export function evaluate(input: WatchInput): Trip[] {
  const trips: Trip[] = [];

  if (input.hoursSinceLastEvent !== null && input.hoursSinceLastEvent >= QUIET_HOURS) {
    trips.push({
      kind: 'tag_quiet',
      subject: 'tag',
      severity: 1,
      what: `Nothing has reached us from this site for ${quietFor(input.hoursSinceLastEvent)}.`,
    });
  }

  for (const d of input.deadClicks) {
    // AGAINST ITS OWN HISTORY, never against a fixed number. A page that always
    // has twenty dead clicks is not news; the same page at sixty is.
    const baseline = Math.max(d.peopleMedian, 1);
    if (d.peopleToday >= MIN_PEOPLE && d.peopleToday >= baseline * SPIKE_MULTIPLE) {
      trips.push({
        kind: 'dead_clicks',
        subject: `${d.path}::${d.element}`,
        severity: 2,
        what: `${d.peopleToday} people clicked ${clickedThing(d.element)} on ${d.path} today and got nothing back; the usual is around ${d.peopleMedian}.`,
      });
    }
  }

  for (const r of input.rageClicks) {
    if (r.peopleToday >= MIN_PEOPLE) {
      trips.push({
        kind: 'rage_clicks',
        subject: `${r.path}::${r.element}`,
        severity: 2,
        what: `${r.peopleToday} people clicked ${clickedThing(r.element)} on ${r.path} repeatedly in frustration today.`,
      });
    }
  }

  for (const f of input.forms) {
    // A RATE OVER TOO FEW STARTS IS NOISE, not a finding — the same instinct
    // the readings obey when they withhold a median drawn from four samples.
    if (f.starts >= 20 && f.submits * 5 <= f.starts) {
      trips.push({
        kind: 'form_abandon',
        subject: f.form,
        severity: 2,
        what: `${f.starts} people started ${formNamed(f.form)} today and ${f.submits} finished it.`,
      });
    }
  }

  for (const e of input.newErrors) {
    if (e.people >= MIN_PEOPLE) {
      trips.push({
        kind: 'new_error_group',
        // The fingerprint, not the title: two issues can share a title, and the
        // trip key is what keeps them apart.
        subject: e.fingerprint,
        severity: 2,
        what: `A new error is hitting people: ${quotedTitle(e.title)} — ${e.people} today, and it was not here yesterday.`,
      });
    }
  }

  for (const p of input.speed) {
    // Both sides need enough readings, and the baseline has to exist: a page
    // seen for the first time today has no history to be slower than.
    if (p.todaySamples < MIN_VITALS || p.baselineSamples < MIN_VITALS) continue;
    if (p.baselineMs <= 0 || p.todayMs < p.baselineMs * SLOW_MULTIPLE) continue;
    trips.push({
      kind: 'page_slow',
      subject: p.path,
      severity: 2,
      what: `${p.path} is loading in ${(p.todayMs / 1000).toFixed(1)}s for the slowest quarter of visits today; it usually takes ${(p.baselineMs / 1000).toFixed(1)}s.`,
    });
  }

  const c = input.commerce;
  if (c && c.cartToday >= MIN_CARTS && c.checkoutMedian > 0) {
    // THE CART HOLDING IS THE POINT. A quiet day loses both steps together and
    // says nothing; carts holding while checkouts fall is a step that broke.
    const held = c.cartToday >= c.cartMedian * 0.7;
    if (held && c.checkoutToday * SPIKE_MULTIPLE <= c.checkoutMedian) {
      trips.push({
        kind: 'checkout_drop',
        subject: 'checkout',
        severity: 1,
        what: `${c.cartToday} people added to cart today and ${c.checkoutToday} reached checkout; the usual is ${c.checkoutMedian}.`,
      });
    }
  }

  for (const r of input.newBrokenResources) {
    if (r.people < MIN_PEOPLE) continue;
    trips.push({
      kind: 'resource_broken',
      subject: r.url,
      severity: 2,
      what: `${r.people} people loaded a page where ${r.url} failed${r.status ? ` (${r.status})` : ''}, and it was not failing yesterday.`,
    });
  }

  if (input.botsToday >= MIN_BOTS && input.botsMedian > 0 && input.botsToday >= input.botsMedian * BOT_MULTIPLE) {
    // NOT "you are under attack". What this changes is what the other numbers
    // mean today, which is the only reason it is worth saying at all.
    trips.push({
      kind: 'bot_storm',
      subject: 'bots',
      severity: 3,
      what: `${input.botsToday} automated requests were dropped today against a usual ${input.botsMedian}; visitor counts are unaffected, but ad and search figures for today may read oddly.`,
    });
  }

  // A DROP IN TRAFFIC IS NOT A TRIP. It is the reading an owner most wants
  // explained and the one this product can least often explain: a quiet
  // Saturday, a bank holiday and a broken tag look identical from here, and
  // `tag_quiet` already covers the case we CAN tell apart. Waking somebody to
  // say "fewer people came today" is how they learn to ignore the alerts.

  return trips.sort((a, b) => a.severity - b.severity);
}

/** Stable identity for a trip, so the same thing does not wake somebody twice.
 *  The DAY is deliberately absent: re-firing every midnight for a form that has
 *  been broken all week is the definition of an alert nobody reads. */
export function tripKey(workspaceId: string, trip: Trip): string {
  return `${workspaceId}:${trip.kind}:${trip.subject}`;
}
