/**
 * CVL-519 slice 3 — the review's three headline figures (visits, the site's result, its rate) for ANY window,
 * [removed when published: a note that named a real site or a private business detail]
 * count in time (KpiWindowTooLarge), the window is halved until each part fits, the COUNTS are added, and the
 * rate is recomputed from the summed counts, never averaged (the writing-site-reviews skill's rule for 409s).
 * The days before are counted the same way, over a window of the same length ending the day before.
 * Each part's receipt is kept, so every number can still be rebuilt through the MCP.
 */
import { REVIEWS } from '../../packages/db/src/owner-words';

export type Fig = { state: string; value?: number; previous?: number; reason?: string };

export interface Headline {
  visits: Fig;
  result: Fig;
  rate: Fig;
  /** Home's labels and the site's result words, from the first part read. */
  labels: { visits: string; result: string; result_rate: string };
  siteType: string;
  receipts: string[];
}

/** What one door read gives the headline: counts (or why there are none), the labels, the receipt. */
export interface PartRead {
  visits: Fig;
  result: Fig;
  labels: Headline['labels'];
  siteType: string;
  receipt: string | null;
}

export class TooBig extends Error {}

const DAY_MS = 86_400_000;
const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const ms = (d: string): number => Date.parse(`${d}T00:00:00Z`);

/** Counts for [from, to] read whole, or halved until each part fits. Throws TooBig only for a single day that does not. */
async function countRange(read: (from: string, to: string) => Promise<PartRead>, from: string, to: string, parts: PartRead[]): Promise<void> {
  try {
    parts.push(await read(from, to));
  } catch (error) {
    if (!(error instanceof TooBig) || from === to) throw error;
    const mid = day(ms(from) + Math.floor((ms(to) - ms(from)) / DAY_MS / 2) * DAY_MS);
    await countRange(read, from, mid, parts);
    await countRange(read, day(ms(mid) + DAY_MS), to, parts);
  }
}

/** A sum of one count across parts: absent (with the first reason) when any part has no such count. */
function sum(parts: PartRead[], key: 'visits' | 'result'): Fig {
  const missing = parts.find((p) => p[key].state !== 'ok' || p[key].value === undefined);
  if (missing) return { state: missing[key].state === 'ok' ? 'unavailable' : missing[key].state, reason: missing[key].reason };
  return { state: 'ok', value: parts.reduce((n, p) => n + p[key].value!, 0) };
}

const rateOf = (result: Fig, visits: Fig): Fig =>
  result.state !== 'ok' ? result
    : visits.state !== 'ok' ? visits
      : visits.value! > 0 ? { state: 'ok', value: result.value! / visits.value! } : { state: 'unavailable', reason: REVIEWS.reasons.noVisits };

const withBefore = (now: Fig, before: Fig): Fig =>
  now.state === 'ok' && before.state === 'ok' && before.value !== undefined ? { ...now, previous: before.value } : now;

export async function headlineOver(read: (from: string, to: string) => Promise<PartRead>, from: string, to: string): Promise<Headline> {
  const days = Math.round((ms(to) - ms(from)) / DAY_MS) + 1;
  const parts: PartRead[] = [];
  await countRange(read, from, to, parts);
  const before: PartRead[] = [];
  await countRange(read, day(ms(from) - days * DAY_MS), day(ms(from) - DAY_MS), before);
  const visits = sum(parts, 'visits');
  const result = sum(parts, 'result');
  const visitsBefore = sum(before, 'visits');
  const resultBefore = sum(before, 'result');
  return {
    visits: withBefore(visits, visitsBefore),
    result: withBefore(result, resultBefore),
    rate: withBefore(rateOf(result, visits), rateOf(resultBefore, visitsBefore)),
    labels: parts[0]!.labels,
    siteType: parts[0]!.siteType,
    receipts: [...parts, ...before].map((p) => p.receipt).filter((r): r is string => Boolean(r)),
  };
}
