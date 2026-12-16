/**
 * THE MESSAGE BODY. It is ours, and in v1 nobody may edit it.
 *
 * `docs/DESIGN.md` §10b: "No templating language, no source editor, no property
 * picker. The message body is ours and is not user-editable in v1." That is not
 * a scoping convenience — it is what makes the honesty laws enforceable. A
 * template a customer can edit is a template that can drop the evidence class
 * off a number (§6.4), can say "users" where the voice law says "people", and
 * can add a sentence about a fix having worked. One composer, one set of tests,
 * one place those laws live.
 *
 * ONE COMPOSER FOR EVERY CHANNEL. Slack, Telegram and email all render this,
 * and the webhook sends the payload the composer read. The alternative — three
 * bodies — is three places for the same law to be broken, which is exactly the
 * argument §10b makes for one payload schema.
 *
 * A LEAF WITH NO IMPORTS BEYOND ITS SIBLING CONTRACT, for the reason
 * `destination-payload.ts` gives at length: the room renders a preview of this
 * text, and a `'use client'` component that reaches the `@convertlyft/db`
 * barrel drags `pg` into the browser bundle.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE LAWS THIS FILE IS THE LAST PLACE TO ENFORCE
 * ─────────────────────────────────────────────────────────────────────────────
 * 1. NEVER INVENT A NUMBER. Every figure below is read out of the payload and
 *    formatted. There is no arithmetic here at all except turning a stored rate
 *    into a percentage for reading, and a payload with no measurement produces
 *    a message with no measurement line rather than a zero.
 * 2. THE EVIDENCE CLASS TRAVELS WITH THE CLAIM (§6.4), in the same line, not in
 *    a footer — the phone-width bug that broke this law in every room was
 *    exactly a chip that got separated from its number.
 * 3. GREEN = WIN · AMBER = LEAK OR A HUMAN GATE · RED = BROKEN. A chat message
 *    has no colour, so the severity is carried by a WORD. The word and the
 *    colour never travel apart, so where a channel can carry a colour (Slack's
 *    attachment bar) it is derived from the same table.
 * 4. "PEOPLE", NOT "USERS". "Convertlyft" in prose. AND NO UNIT NOUN AT ALL
 *    WHERE THE PAYLOAD DOES NOT CARRY ONE: "people" was hardcoded onto every
 *    denominator here, including form starts (sessions) and page views. The
 *    fix is not a better guess, it is naming the measurement instead.
 * 6. A SHARE IS WITHHELD WHEN THE RUN SAID ITS SAMPLE WAS TOO THIN
 *    (`finding.below_floor`). The room and the chat message must not disagree
 *    about the same finding.
 * 5. A FINDING, NEVER A PROOF OF OUTCOME. Nothing here can say a change worked,
 *    because nothing here reads a field that could — the payload does not carry
 *    one. This is the second half of the guard in `destination-payload.ts`.
 */

import type { DestinationPayload, PayloadSeverity } from './destination-payload';

/**
 * How each severity is SAID, and the colour it is said in where a colour is
 * available. One table, so the word and the colour cannot drift apart.
 *
 * The hex values are the W7 dark-ramp severities from `docs/BRAND.md`, which
 * is what a Slack attachment bar wants — Slack renders the bar against its own
 * ground, in either of its own themes, so the product-UI CSS variables are not
 * available and a literal is the only thing that can be sent. Same mechanism
 * as the email lane, and for the same reason.
 */
export const SEVERITY_VOICE: Readonly<
  Record<PayloadSeverity, { readonly word: string; readonly colour: string }>
> = {
  broken: { word: 'Broken', colour: '#f2837c' },
  warn: { word: 'Leaking', colour: '#e8a33d' },
  win: { word: 'A win', colour: '#35b287' },
  info: { word: 'Worth knowing', colour: '#8fa3b8' },
};

/**
 * 0.41 -> "41%". One decimal only when the whole number would round to 0%.
 *
 * AND A READING SMALLER THAN THAT IS NOT PRINTED AS ZERO. The one-decimal
 * branch used `toFixed(1)`, so 0.0004 — four blocked tag loads in ten thousand,
 * a real measurement — came out as "0.0%". A figure that prints as zero is the
 * same failure as a zero that means missing: the reader cannot tell a small
 * reading from no reading. Below a tenth of a percent the honest rendering is a
 * bound, because the digits below it are not what the count supports.
 */
function percent(rate: number): string {
  const scaled = rate * 100;
  if (scaled > 0 && scaled < 0.1) return 'under 0.1%';
  if (scaled > 0 && scaled < 1) return `${scaled.toFixed(1)}%`;
  return `${Math.round(scaled)}%`;
}

/** 1000 -> "1,000". The reader's separator, never scientific notation. */
function count(value: number): string {
  return Number.isInteger(value) ? value.toLocaleString('en-US') : String(value);
}

/**
 * The measurement, with its evidence class in the SAME line.
 *
 * `null` when there is nothing to say, which is a different message rather than
 * a message with a blank in it. A denominator is included whenever the payload
 * carries one, because "410" and "410 of 1,000" are different claims and only
 * the second one is defensible.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE SHARE IS THE ENGINE'S TO GIVE, AND IT CAN WITHHOLD IT
 * ─────────────────────────────────────────────────────────────────────────────
 * `finding.below_floor` is the run's own judgement of its own sample
 * (`insights.below_floor`, migration 0112). `form.abandon` fires at ten form
 * starts, and ten starts with four submits reads "we can't say yet · 4 of 10"
 * in the app — while this line used to send "4 of 10 people, 40% — measured" to
 * a chat channel. Two surfaces, one finding, opposite claims.
 *
 * NO SECOND FLOOR IS COMPUTED HERE. The counts always survive; only the SHARE
 * is withheld, because a share is the thing a thin sample cannot carry. And a
 * row whose `below_floor` is `null` predates the check (0112: "the read side
 * treats NULL as 'written before the contract existed', never as a value"), so
 * it gets the counts too — a percentage published off a judgement nobody made
 * is a percentage nobody decided to publish.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * AND THE UNIT IS NEVER INVENTED
 * ─────────────────────────────────────────────────────────────────────────────
 * "people" was hardcoded here and was often wrong. `form.abandon` carries the
 * guard "form counts are sessions and are narrated as sessions, never people";
 * `heatmaps.no-contact` has a page-view denominator, so it read "0 of 40
 * people". THE PAYLOAD HAS NEVER CARRIED A UNIT — there is no field that could
 * say which noun is right — so this line names the MEASUREMENT, which the
 * payload does carry and which has been sitting unread in `measurement.name`.
 * "Form completion rate: 4 of 10" invents nothing.
 */
/** A rule's code, not words: "funnel.step_dropout", "form.abandon". */
const CODE_NAME = /^[a-z0-9_]+(\.[a-z0-9_]+)+$/;

/**
 * The measurement's name AS AN OWNER READS IT (Destinations redesign, app audit
 * 2026-09-30). `metric_name` is often the rule's code, and the published example
 * printed "funnel.step_dropout" to everyone who pressed "Send a test". The evidence
 * carries the same figure under a plain name, so that name is used; a code with no
 * plain twin is dropped rather than printed. A name that is already words is kept.
 */
function measurementName(payload: DestinationPayload): string {
  const m = payload.finding.measurement;
  const name = m?.name.trim() ?? '';
  if (!CODE_NAME.test(name)) return name;
  const twin = payload.finding.evidence.find((e) => e.value === m?.value && e.name.trim() !== '');
  return twin ? twin.name.trim() : '';
}

export function measurementLine(payload: DestinationPayload): string | null {
  const m = payload.finding.measurement;
  if (m === null || m.value === null) return null;
  const evidence = payload.finding.evidence_class;
  const suffix = evidence === null ? '' : ` — ${evidence}`;
  const label = measurementName(payload) === '' ? '' : `${measurementName(payload)}: `;
  const share = payload.finding.below_floor === false;

  if (m.denominator !== null && m.rate !== null) {
    const counts = `${label}${count(m.value)} of ${count(m.denominator)}`;
    if (share) return `${counts}, ${percent(m.rate)}${suffix}`;
    return `${counts}. That is too small a sample to put a share on, so we are not stating one${suffix}`;
  }
  if (m.rate !== null) {
    // A RATE WITH NO DENOMINATOR ANYWHERE. There is no count to fall back to,
    // so a withheld share leaves nothing at all — which is what it says.
    if (share) return `${label}${percent(m.rate)}${suffix}`;
    return `${label}we can't say yet. The sample behind this share was too small to state one, and this to-do carries no count to show you instead${suffix}`;
  }
  return `${label}${count(m.value)}${suffix}`;
}

/**
 * What this puts at risk, when the payload can say. Sessions always; money only
 * when the owner has told us what a conversion is worth, which is why the
 * currency and the value travel together in the payload.
 */
export function impactLine(payload: DestinationPayload): string | null {
  const impact = payload.finding.impact;
  if (impact.value !== null && impact.currency !== null) {
    return `About ${impact.currency} ${count(impact.value)} of the window's takings sit behind this.`;
  }
  if (impact.sessions !== null && impact.sessions > 0) {
    return `${count(impact.sessions)} visits in the window ran into this.`;
  }
  return null;
}

export interface DestinationMessage {
  /** One line, for a notification preview and for a channel with no structure. */
  readonly text: string;
  /** The body, one paragraph per entry, already in the owner's voice. */
  readonly lines: readonly string[];
  /** The room that can answer it, or null when we have no honest base URL. */
  readonly link: string | null;
  /** For a channel that can carry one. Always the severity's own. */
  readonly colour: string;
  /** True when the message is a rehearsal, so a channel can say so plainly. */
  readonly isTest: boolean;
}

/**
 * The message, from the payload and from nothing else.
 *
 * THE ORDER IS THE ORDER A PERSON NEEDS IT IN: what is wrong, how big, how we
 * know, what to do, where to look. The fix comes before the link because a
 * reader who can act on the sentence should never have to open a browser to
 * find out whether it is worth opening a browser.
 */
export function messageFor(payload: DestinationPayload): DestinationMessage {
  const { finding, workspace } = payload;
  const voice = SEVERITY_VOICE[finding.severity];
  const site = workspace.name ?? 'your site';
  const isTest = payload.reason === 'test';

  const lines: string[] = [];
  if (isTest) {
    lines.push(
      'This is a test message from Convertlyft, sent because somebody pressed “Send a test”. Everything below is an example, not a reading of your site.',
    );
  }
  lines.push(finding.body);

  const measurement = measurementLine(payload);
  if (measurement !== null) lines.push(measurement);

  const impact = impactLine(payload);
  if (impact !== null) lines.push(impact);

  if (finding.fix !== null) lines.push(`What to do: ${finding.fix}`);

  return {
    text: `${voice.word} · ${site} — ${finding.title}`,
    lines,
    link: payload.links.room,
    colour: voice.colour,
    isTest,
  };
}

/** The whole message as one block of text, for a channel with no structure at
 *  all (Telegram, and the plain-text half of an email). */
export function messageAsText(message: DestinationMessage): string {
  const parts = [message.text, ...message.lines];
  if (message.link !== null) parts.push(message.link);
  return parts.join('\n\n');
}
