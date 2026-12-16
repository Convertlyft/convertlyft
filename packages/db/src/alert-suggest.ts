/**
 * What to suggest THIS workspace watches — "based on Convertlyfts knowledge"
 * (owner spec, item 2).
 *
 * NOT A DEFAULT LIST. Every proposal below is derived from rows this workspace
 * actually has: the digests already computed for it, and the channels actually
 * connected to it. A workspace with no funnel gets no funnel suggestion, a
 * workspace with no connections gets no connection suggestion, and a workspace
 * with nothing at all gets an empty array and a page that says so. A fixed list
 * shipped to everyone would be a guess wearing a suggestion's clothes, and the
 * first thing an owner does with a suggestion they can see is untrue is stop
 * trusting the rest of them.
 *
 * EVERY PROPOSAL CARRIES ITS OWN EVIDENCE. `because` holds the counted numbers
 * that produced it — days read, days the thing happened on, the provider list,
 * the quietest measured day — as structure, never as a sentence. The words are
 * composed at read time from those numbers (internals/alert-copy.js), so the
 * page can say "we suggest this because it happened on 4 of the 30 days we have
 * read" and every part of that is traceable to a query.
 *
 * THE ONE NUMBER WE PROPOSE IS ONE THEY ALREADY HAVE. `traffic_outside` needs a
 * bound, and the bound suggested is the workspace's own quietest measured day
 * over the window — a figure taken from their `digests` rows, not a percentage
 * anybody here invented. It is still a suggestion: nothing fires until they
 * accept it.
 */
import { digestsInRange } from './digest-store';
import type { StoredDigest } from './digest-store';
import type { AlertConditionKey, AlertStore } from './alerts';
import type {
  ConversionFinding,
  DeadPageFinding,
  DigestFinding,
  VitalsRegressionFinding,
} from './digest';

/** How much history a suggestion may be drawn from. Matches the digests panel's
 *  own 30-row window, so "the days we have read" means the same thing on both. */
export const SUGGEST_WINDOW_DAYS = 30;

/** A page has to appear on at least two separate days before we propose that
 *  somebody be told about it. One quiet day is a Tuesday. */
const DEAD_PAGE_MIN_DAYS = 2;

/** Most per-path dead-page suggestions offered at once. A suggestion list as
 *  long as the finding list is not a suggestion, it is the same list again. */
const DEAD_PAGE_MAX_SUGGESTIONS = 3;

/** Days of history before a traffic band may be proposed. Fewer than a week
 *  cannot have seen a weekend, and a weekend is most sites' quietest day. */
const TRAFFIC_MIN_DAYS = 7;

/**
 * What a run read: how many days, and from which to which. Carried on every
 * suggestion's `because` so the page can date its evidence ("From the 18 days
 * we have read, 14 Sep to 4 Oct"), and handed to `syncSuggestedAlerts` so a
 * suggestion whose evidence is gone can say how much was read since.
 */
export interface SuggestionRead {
  days_read: number;
  window_from: string | null;
  window_to: string | null;
}

export function suggestionRead(digests: StoredDigest[]): SuggestionRead {
  return {
    days_read: digests.length,
    window_from: digests[0]?.digest_date ?? null,
    window_to: digests[digests.length - 1]?.digest_date ?? null,
  };
}

export interface AlertSuggestion {
  condition_key: AlertConditionKey;
  subject: string;
  params: Record<string, unknown>;
  /** Counted evidence for the proposal. Structure, never prose. */
  because: Record<string, unknown>;
}

const isType = <T extends DigestFinding>(f: DigestFinding, type: string): f is T =>
  f != null && typeof f === 'object' && f.type === type;

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/** A number off the `watched` blob, read through `unknown`: the column is jsonb
 *  and a row written by an older build carries whatever that build wrote. */
const watchedNumber = (digest: StoredDigest, key: string): number | null =>
  num((digest.watched as unknown as Record<string, unknown> | null)?.[key]);

/** Days in the window on which at least one finding of this type appeared. */
function daysWith(digests: StoredDigest[], type: string): number {
  return digests.filter((d) => (d.findings ?? []).some((f) => isType(f, type))).length;
}

function conversionSuggestions(digests: StoredDigest[]): AlertSuggestion[] {
  const daysRead = digests.length;
  const leakDays = daysWith(digests, 'leak');
  // A funnel is worth watching when it can be JUDGED, not only when it has
  // already leaked. `transitions_checked` counts the steps that cleared the
  // entering-session floor, so a positive day is a day the detector had enough
  // traffic to have an opinion.
  const judgedDays = digests.filter(
    (d) => (watchedNumber(d, 'transitions_checked') ?? 0) > 0,
  ).length;
  if (judgedDays === 0 && leakDays === 0) return [];
  return [
    {
      condition_key: 'conversion_leak',
      subject: '',
      params: {},
      because: { days_read: daysRead, days_with_a_judged_step: judgedDays, days_with_a_leak: leakDays },
    },
  ];
}

function errorSuggestion(digests: StoredDigest[]): AlertSuggestion[] {
  const days = daysWith(digests, 'new_issue');
  if (days === 0) return [];
  return [
    {
      condition_key: 'new_error',
      subject: '',
      params: {},
      because: { days_read: digests.length, days_with_a_new_error: days },
    },
  ];
}

/** An error in your code escalated, or came back, on at least one day read (Errors room §12). */
function errorStateSuggestions(digests: StoredDigest[]): AlertSuggestion[] {
  const escalating = daysWith(digests, 'error_escalating');
  const cameBack = daysWith(digests, 'error_came_back');
  return [
    ...(escalating === 0 ? [] : [{
      condition_key: 'error_escalating' as const,
      subject: '',
      params: {},
      because: { days_read: digests.length, days_escalating: escalating },
    }]),
    ...(cameBack === 0 ? [] : [{
      condition_key: 'error_came_back' as const,
      subject: '',
      params: {},
      because: { days_read: digests.length, days_came_back: cameBack },
    }]),
  ];
}

function vitalsSuggestion(digests: StoredDigest[]): AlertSuggestion[] {
  const days = daysWith(digests, 'vitals_regression');
  if (days === 0) return [];
  // The paths that actually regressed, so the page can name them rather than
  // claiming the whole site got slower.
  const paths = new Set<string>();
  for (const d of digests) {
    for (const f of d.findings ?? []) {
      if (isType<VitalsRegressionFinding>(f, 'vitals_regression')) paths.add(f.path);
    }
  }
  return [
    {
      condition_key: 'vitals_regression',
      subject: '',
      params: {},
      because: {
        days_read: digests.length,
        days_with_a_slower_page: days,
        pages: [...paths].sort().slice(0, 5),
      },
    },
  ];
}

function deadPageSuggestions(digests: StoredDigest[]): AlertSuggestion[] {
  const byPath = new Map<string, { days: number; pageviews: number }>();
  for (const d of digests) {
    const seen = new Set<string>();
    for (const f of d.findings ?? []) {
      if (!isType<DeadPageFinding>(f, 'dead_page') || seen.has(f.path)) continue;
      seen.add(f.path);
      const prior = byPath.get(f.path) ?? { days: 0, pageviews: 0 };
      byPath.set(f.path, { days: prior.days + 1, pageviews: Math.max(prior.pageviews, f.pageviews) });
    }
  }
  return [...byPath.entries()]
    .filter(([, v]) => v.days >= DEAD_PAGE_MIN_DAYS)
    .sort((a, b) => b[1].days - a[1].days || b[1].pageviews - a[1].pageviews || a[0].localeCompare(b[0]))
    .slice(0, DEAD_PAGE_MAX_SUGGESTIONS)
    .map(([path, v]) => ({
      condition_key: 'dead_page' as const,
      subject: path,
      params: {},
      because: { days_read: digests.length, days_seen: v.days, most_pageviews_in_a_window: v.pageviews },
    }));
}

function channelSuggestion(providers: string[], digests: StoredDigest[]): AlertSuggestion[] {
  if (providers.length === 0) return [];
  return [
    {
      condition_key: 'channel_disconnected',
      subject: '',
      params: {},
      because: { connected: providers, days_read: digests.length },
    },
  ];
}

/**
 * A band around the traffic this workspace has actually had.
 *
 * The lower bound is its own quietest measured day. Not a percentage of an
 * average, not a model — the smallest number in its own `digests.watched`
 * rows, with the day it happened on carried alongside so the page can name it.
 * No upper bound is proposed: a busy day is not a problem, and suggesting a
 * ceiling nobody asked for would generate alerts about success.
 */
function trafficSuggestion(digests: StoredDigest[]): AlertSuggestion[] {
  const measured = digests
    .map((d) => ({ date: d.digest_date, visits: watchedNumber(d, 'visits') }))
    .filter((d): d is { date: string; visits: number } => d.visits !== null);
  if (measured.length < TRAFFIC_MIN_DAYS) return [];
  // A workspace whose quietest day is zero has an instrumentation question, not
  // a traffic band. Proposing a floor of 0 would propose an alert that can
  // never fire, which is worse than proposing nothing.
  const quietest = measured.reduce((a, b) => (b.visits < a.visits ? b : a));
  if (quietest.visits <= 0) return [];
  // Beside the floor, so the owner sees the range their own days ran over.
  const busiest = measured.reduce((a, b) => (b.visits > a.visits ? b : a));
  return [
    {
      condition_key: 'traffic_outside',
      subject: '',
      params: { lower: quietest.visits },
      because: {
        basis_days: measured.length,
        quietest_day_visits: quietest.visits,
        quietest_day: quietest.date,
        busiest_day_visits: busiest.visits,
      },
    },
  ];
}

/**
 * Everything worth proposing to one workspace, from its own rows.
 *
 * Read-only. Persisting the proposals — and never overwriting a choice the
 * owner already made about one — is `alert-store.ts`'s job.
 */
export async function suggestAlerts(
  db: AlertStore,
  workspaceId: string,
  opts: { asOf: string; windowDays?: number },
): Promise<AlertSuggestion[]> {
  return (await suggestAlertsAndRead(db, workspaceId, opts)).suggestions;
}

/** The same proposals, plus what was read to make them — every proposal's
 *  `because` carries the window too, so the page can date it. */
export async function suggestAlertsAndRead(
  db: AlertStore,
  workspaceId: string,
  opts: { asOf: string; windowDays?: number },
): Promise<{ suggestions: AlertSuggestion[]; read: SuggestionRead }> {
  const days = opts.windowDays ?? SUGGEST_WINDOW_DAYS;
  const to = opts.asOf.slice(0, 10);
  const from = new Date(Date.parse(`${to}T00:00:00.000Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const digests = await digestsInRange(db, workspaceId, from, to);

  // Connected, or previously connected and now broken — both are channels this
  // workspace believes it has. A row that was cleanly disconnected is not.
  const connected = await db.query<{ provider: string }>(
    `SELECT DISTINCT provider FROM connections
      WHERE workspace_id = $1 AND status <> 'disconnected'
      ORDER BY provider ASC`,
    [workspaceId],
  );
  const providers = connected.map((r) => r.provider);

  const read = suggestionRead(digests);
  const suggestions = [
    ...conversionSuggestions(digests),
    ...errorSuggestion(digests),
    ...errorStateSuggestions(digests),
    ...vitalsSuggestion(digests),
    ...deadPageSuggestions(digests),
    ...channelSuggestion(providers, digests),
    ...trafficSuggestion(digests),
  ].map((s) => ({ ...s, because: { ...s.because, ...read } }));
  return { suggestions, read };
}
