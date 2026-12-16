/**
 * THE NOTIFICATION RULES — §10b calls this "the actual product", and it is.
 *
 * "Without it every channel is a firehose and gets muted in a week." Eight of
 * Destinations' twenty-one points, and the only piece whose absence would make
 * every other piece actively harmful: a webhook with no rule in front of it is
 * a way to lose a customer's attention permanently.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * ONE TOGGLE, AND WHY IT IS SEVERITY
 * ─────────────────────────────────────────────────────────────────────────────
 * §10b: "One toggle, not a filter query: *high-impact findings only* or
 * *everything*. No templating language, no source editor, no property picker."
 * PostHog runs 301 destination templates from a scripting language; their
 * audience is engineers and ours is a shop owner.
 *
 * The toggle is SEVERITY and nothing else, and that choice introduces no new
 * number. `insights.severity` is a stored classification the engine already
 * defends — the same four values every room paints, under the colour law:
 * `broken` is red, `warn` is the amber leak, `win` is green, `info` is plain.
 * "High-impact" is therefore the red and the amber: the site is broken, or it
 * is losing people. `info` and `win` are the chatter, and chatter at 3am is how
 * a channel gets muted.
 *
 * WHAT WAS DELIBERATELY NOT USED, and it is the tempting one: a floor on
 * `impact_sessions`. It reads like a better definition of "high impact" and it
 * is a trap — it would be a NUMBER WE INVENTED, applied to every site
 * regardless of size, and CLAUDE.md's first law is that a figure an owner sees
 * is real, sourced and traceable. A threshold nobody can defend is worse than a
 * coarse one everybody understands.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE OTHER THREE, WHICH ARE WHAT MAKE IT A PRODUCT
 * ─────────────────────────────────────────────────────────────────────────────
 * A threshold alone still floods. Three more things stand in the way, each of
 * them a different route to a muted channel:
 *
 *   NEVER TWICE. The same finding at the same severity goes once, ever. The
 *   bucket is `severity/status`, so a finding that WORSENS (warn -> broken) or
 *   that resolves and comes BACK (open -> regressed) is news again — keying on
 *   the finding alone would swallow the escalation, which is the one message
 *   that matters most. `0134_destinations.sql` backs this with a partial unique
 *   index rather than trusting this function to be called, the same shape
 *   `alert_notifications` (0119) and `digest_email_log` (0029) use.
 *
 *   A CEILING. One engine run that fires forty rules must not post forty
 *   messages. See `DAILY_CEILING` for the number and for what it is derived
 *   from.
 *
 *   STATUS. A resolved finding is not news, and a finding the owner set aside
 *   is not news twice over.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * EVERY REFUSAL IS A SENTENCE
 * ─────────────────────────────────────────────────────────────────────────────
 * The function returns WHY, always, and the caller stores it —
 * `destination_deliveries.because` is `not null` for exactly this. `alert_checks`
 * (0119) stores every evaluation on the same argument: "why did I not hear
 * about this?" has to be answerable from rows rather than from a guess, and a
 * boolean answers it with a shrug.
 *
 * A LEAF WITH NO IMPORTS BEYOND TYPES — `plans.ts`'s reason, verbatim: the room
 * renders these sentences, and a `'use client'` component that reaches the
 * `@convertlyft/db` barrel drags `pg` into the browser bundle.
 */

import type { PlanId } from './plans';

/* ------------------------------------------------------------------------- *
 * the toggle
 * ------------------------------------------------------------------------- */

export const THRESHOLDS = ['high_impact', 'everything'] as const;
export type Threshold = (typeof THRESHOLDS)[number];

export function isThreshold(value: string): value is Threshold {
  return (THRESHOLDS as readonly string[]).includes(value);
}

/** The severities each setting lets through. Two rows, and the CHECK constraint
 *  in 0134 makes adding a third a migration somebody has to write. */
const PASSES: Readonly<Record<Threshold, readonly string[]>> = {
  high_impact: ['broken', 'warn'],
  everything: ['broken', 'warn', 'info', 'win'],
};

/**
 * How the toggle is SAID. No vocabulary: not "severity", not "threshold", not
 * "filter". A person choosing between two radio buttons is not learning a
 * concept.
 */
export function describeThreshold(threshold: Threshold): { label: string; what: string } {
  return threshold === 'high_impact'
    ? {
        label: 'Only what matters',
        what: 'Things that are broken, and places the site is losing people. Nothing else.',
      }
    : {
        label: 'Everything',
        what: 'Everything we find, including the small things and the good news.',
      };
}

/* ------------------------------------------------------------------------- *
 * the ceiling
 * ------------------------------------------------------------------------- */

/**
 * How many findings may reach ONE destination in a rolling day.
 *
 * THIS IS A DESIGN CHOICE, AND IT IS SAID OUT LOUD RATHER THAN TUNED QUIETLY.
 * It is not a measurement and it does not pretend to be one: nothing in this
 * product has ever delivered to a chat channel, so there is no history to
 * derive it from, and inventing an evidence-shaped justification for a number
 * somebody picked would be exactly the behaviour the honesty laws exist to
 * prevent.
 *
 * WHAT IT IS ANCHORED ON. The daily digest is this product's once-a-day
 * briefing and is where a complete list belongs; a destination exists for the
 * things that should not wait for it. Ten is more than a person will normally
 * see and far fewer than an engine run can produce, so it never truncates a
 * normal day and always stops a bad one.
 *
 * NOTHING IS LOST WHEN IT BITES. The eleventh finding is not deleted — it is
 * recorded as skipped with its reason, it is in the room, and it is in
 * tomorrow's digest. The sentence says so, because a held message that reads
 * like a lost one is worse than no ceiling at all.
 */
export const DAILY_CEILING = 10;

/* ------------------------------------------------------------------------- *
 * what is news
 * ------------------------------------------------------------------------- */

/**
 * The only two statuses that may be delivered.
 *
 * `open` — it is happening. `regressed` — it was fixed and has come back, which
 * is the most urgent thing this list contains.
 *
 * `acted` is EXCLUDED: somebody is already on it, and telling them again is
 * noise aimed at the one person who does not need it. `ignored` is excluded
 * because the owner said so. `resolved` is excluded, and note WHY it is
 * excluded — not because a fix has been proven to work, which this product does
 * not claim, but because the condition is no longer observed. A destination
 * delivers a finding, never a proof of outcome, so the absence of a resolved
 * finding is not an announcement about it either.
 */
export const DELIVERABLE_STATUSES = ['open', 'regressed'] as const;

/* ------------------------------------------------------------------------- *
 * the inputs
 * ------------------------------------------------------------------------- */

export interface RuleFinding {
  readonly stableKey: string;
  /** `insights.severity` — 'broken' | 'warn' | 'info' | 'win'. */
  readonly severity: string;
  /** `insights.status` — 'open' | 'acted' | 'ignored' | 'resolved' | 'regressed'. */
  readonly status: string;
}

export interface RuleDestination {
  readonly id: string;
  readonly kind: 'slack' | 'webhook' | 'telegram' | 'email';
  /** What the owner calls it. Used in the sentences, so a person with three
   *  destinations knows which one the sentence is about. */
  readonly label: string;
  readonly enabled: boolean;
  readonly severityThreshold: Threshold;
}

/** What the caller had to look up before it could ask. */
export interface RuleState {
  /** Has this destination already delivered this finding in this bucket? */
  readonly alreadyDelivered: boolean;
  /** Findings delivered to this destination in the last rolling day. */
  readonly deliveredToday: number;
  /** The workspace's plan covers a webhook. Irrelevant to the other kinds. */
  readonly planAllowsWebhook: boolean;
}

export type RuleOptions = {
  /**
   * Somebody pressed "Send this somewhere" on a finding they are looking at.
   *
   * THE NOISE RULES DO NOT APPLY TO A PERSON. The threshold, the no-double-send
   * contract and the ceiling all exist to stop a MACHINE flooding a channel; a
   * person who has opened a finding and pressed a button has made the decision
   * those rules exist to make on their behalf. The two rules that are NOT about
   * noise still apply — a switched-off destination and the paid gate — because
   * neither is a judgement about how interesting the message is.
   */
  readonly byHand?: boolean;
};

/**
 * WHICH RULE SAID NO, as a code beside the sentence. The sentence names the place,
 * so it cannot be counted; the Destinations page counts what the daily limit held
 * back apart from everything else, because only that is the owner missing messages.
 * Stored on the skipped row (`destination_deliveries.skip_code`, 0219).
 */
export const SKIP_CODES = [
  'switched_off', 'plan', 'set_aside', 'in_hand', 'not_happening', 'setting', 'already_sent', 'daily_limit',
] as const;
export type SkipCode = (typeof SKIP_CODES)[number];

export type RuleVerdict =
  | { send: true; dedupeBucket: string | null }
  // `code` is optional only so a verdict built by hand in a test stays valid;
  // `routeFinding` always sets it.
  | { send: false; because: string; code?: SkipCode };

/* ------------------------------------------------------------------------- *
 * the no-double-send key
 * ------------------------------------------------------------------------- */

/**
 * What "the same message" means.
 *
 * The finding's identity is its `stable_key`, which the index carries
 * separately. This is the part that says the message is the SAME message: the
 * severity it was at, and whether it is a first appearance or a return. Change
 * either and the owner is being told something new.
 */
export function dedupeBucket(f: RuleFinding): string {
  return `${f.severity}/${f.status === 'regressed' ? 'regressed' : 'open'}`;
}

/* ------------------------------------------------------------------------- *
 * the paid gate
 * ------------------------------------------------------------------------- */

/** As much of `WorkspacePlan` as this decision needs. Structural, so a caller
 *  can hand it the real thing without this module importing the store. */
export interface PlanForRules {
  readonly stored: PlanId | null;
  readonly assigned: boolean;
}

/**
 * §10b gated the outgoing webhook as paid, "as PostHog does". OWNER RULING
 * 2026-09-30 drops that check until pricing returns, and §10b returns with it.
 *
 * WHY IT HAD TO GO. `workspaces.plan` is nullable with no default and no
 * backfill (0131), and `workspace-plan.ts` is built to keep NULL meaning what
 * it means: nobody has ever said. Reading that as Free would assert a
 * commercial fact about a customer that nobody established, so NULL was
 * refused — correctly. Then pricing came off the site and the app (2026-09-29)
 * and NULL became every workspace. A gate that refuses everyone is not a paid
 * boundary; it is an outage wearing a polite sentence.
 *
 * WHAT IS LEFT TO PUT BACK. Only this function. Every caller still reads the
 * plan and still passes `planAllowsWebhook` to `routeFinding`, which still
 * refuses on `false` — the whole mechanism is intact and untouched, and the
 * three-answer shape above is in this file's history.
 *
 * The sentence asserts no plan. Missing is still not zero.
 */
export function webhookAccess(plan: PlanForRules): { allowed: boolean; because: string } {
  void plan;
  return { allowed: true, because: 'Sending to-dos to your own address is switched on for every site.' };
}

/* ------------------------------------------------------------------------- *
 * the decision
 * ------------------------------------------------------------------------- */

/**
 * Does this finding go to this destination, and if not, why not.
 *
 * THE ORDER OF THE CHECKS IS THE ORDER OF USEFULNESS, deliberately. A person
 * reading the log asks one question — "why did I not hear about this?" — and
 * the answer they can act on has to win. A destination that is switched off is
 * the whole explanation and must not be masked by a threshold that also
 * happened to hold the finding back; a plan that does not cover a webhook is
 * about the destination rather than the finding, so it comes next; the toggle
 * is the setting they chose, so it comes before the two automatic rules.
 */
export function routeFinding(
  f: RuleFinding,
  d: RuleDestination,
  state: RuleState,
  options: RuleOptions = {},
): RuleVerdict {
  const byHand = options.byHand === true;

  // 1. Switched off. The most complete answer there is.
  if (!d.enabled) {
    return {
      send: false,
      because: `${d.label} is switched off, so nothing is going there at the moment. Switch it back on and the next to-do will.`,
      code: 'switched_off',
    };
  }

  // 2. The paid gate. About the destination, not about the finding — so a
  //    person pressing a button does not get past it either.
  if (d.kind === 'webhook' && !state.planAllowsWebhook) {
    return {
      send: false,
      because: `Sending to your own address is not covered on this site's plan, so nothing went to ${d.label}.`,
      code: 'plan',
    };
  }

  // Everything below is a noise rule, and a person who opened the finding and
  // pressed a button has already made the judgement they exist to make.
  if (byHand) return { send: true, dedupeBucket: null };

  // 3. Is it news at all.
  if (!(DELIVERABLE_STATUSES as readonly string[]).includes(f.status)) {
    if (f.status === 'ignored') {
      return {
        send: false,
        because: `This was set aside on the board, so it was not sent to ${d.label}.`,
      code: 'set_aside',
      };
    }
    if (f.status === 'acted') {
      return {
        send: false,
        because: `Somebody is already working on this, so it was not sent to ${d.label} a second time.`,
      code: 'in_hand',
      };
    }
    return {
      send: false,
      because: `This is no longer happening on the site, so there was nothing to send to ${d.label}.`,
      code: 'not_happening',
    };
  }

  // 4. The toggle they chose.
  if (!PASSES[d.severityThreshold].includes(f.severity)) {
    return {
      send: false,
      because: `${d.label} is set to high-impact to-dos only, and this is not one of them. Switch it to everything and things like this will come through.`,
      code: 'setting',
    };
  }

  // 5. Never twice.
  if (state.alreadyDelivered) {
    return {
      send: false,
      because: `This has already gone to ${d.label}, and nothing about it has changed since. You will hear again if it gets worse or comes back.`,
      code: 'already_sent',
    };
  }

  // 6. The ceiling.
  if (state.deliveredToday >= DAILY_CEILING) {
    return {
      send: false,
      because: `${d.label} has already had ${DAILY_CEILING} to-dos today, which is as many as we will send in a day. This one has not been lost — it is here, and it is in tomorrow's briefing.`,
      code: 'daily_limit',
    };
  }

  return { send: true, dedupeBucket: dedupeBucket(f) };
}
