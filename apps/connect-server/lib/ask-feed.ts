/**
 * D5 — "SINCE YOU WERE LAST HERE", AND IT SPENDS NOTHING.
 *
 * The feed is two reads over rows this product already wrote: the insight
 * engine's findings and the watcher's trips. No model runs to build it, which
 * is the whole point — nothing is spent while the owner is away, and every
 * figure on a card came out of a script rather than out of a narration.
 *
 * A CARD'S ID IS THE ID OF THE ROW IT WAS BUILT FROM — `insight:<id>` or
 * `trip:<id>` — and that is what makes an approval traceable back to the thing
 * that was approved. `ask_feed_approvals.card` CHECKs exactly this shape.
 *
 * AN INSIGHT IS ONE ROW PER CONDITION; A TRIP IS ONE ROW PER EPISODE. So a
 * rule that trips again after clearing makes a NEW card with a new id, and
 * dismissing this episode says nothing about the next one.
 */
import { watchRuleName } from '../../../packages/db/src/watch-rules.ts';
import type { PgDriver } from './connections-store.ts';
import { ownerDate } from './ask-dates.ts';

export interface FeedCard {
  /** `insight:<uuid>` or `trip:<uuid>` — the approvals table's `card`. */
  id: string;
  kind: 'insight' | 'trip';
  /** The row this was built from, without the prefix. */
  source: string;
  /** What the signal itself says. For a trip this is the trigger's own words,
   *  phrased out of arithmetic — never a conclusion about the site. */
  title: string;
  /** An insight's own prose. A trip carries none: its `what` IS the sentence. */
  body: string | null;
  /** The plain name of the rule that noticed (R1). Trips only. */
  rule: string | null;
  /** `broken | warn | info | win` — voice.md's vocabulary, colour and label
   *  travelling together. */
  severity: string;
  /** When this was FIRST detected, as stored. */
  detectedAt: string;
  /** The same instant in the owner's words, for the card to print. */
  detectedSaid: string;
  /** What the signal is ABOUT, in its own words — a page path for a page
   *  finding. Null for a trip, which is about the site. This is what decides
   *  whether a card can honestly offer to draft a change (D9). */
  subject: string | null;
  subjectKind: string | null;
  /** First detected since the previous app-open day. False on a first visit:
   *  everything being "new" tells the owner nothing. */
  isNew: boolean;
  /** An insight's stable key (what What to do opens a finding by), its rule id
   *  and the engine's rank. Home's "Needs you" orders by rank, opens by key, and
   *  leaves out a rule it knows is wrong by id. Null on a trip, which has none. */
  stableKey: string | null;
  ruleId: string | null;
  rank: number | null;
  /** #4 (0271): an insight's strength, 'likely' or 'early'; null on a trip and on
   *  a row written without tiers on. Home's "Needs you" lists likely only. */
  strength: 'likely' | 'early' | null;
}

export interface Feed {
  cards: FeedCard[];
  /**
   * Whether this workspace has EVER received an event.
   *
   * It decides which of two very different sentences the empty feed shows —
   * "nothing has reached us, check the install" or "nothing new needs you" —
   * so it is a reading taken here rather than a guess made in the browser.
   * The Ask page used to infer it from a field the `/insights` payload does
   * not carry, which told every site its tag was silent.
   */
  hasEvents: boolean;
  /** The owner's previous app-open day, or null when there is no earlier one.
   *  The feed's empty state says "since ‹this›", so it must not be invented. */
  lastVisit: string | null;
}

/**
 * The day before today that this workspace last opened the app.
 *
 * NOT "the newest row": today's own open is written on load, so the newest row
 * is almost always today and comparing against it would mark nothing new. The
 * previous one is the boundary the owner actually means by "last here".
 */
async function previousVisit(db: PgDriver, workspaceId: string): Promise<string | null> {
  const rows = await db.query<{ day: string }>(
    `select to_char(day, 'YYYY-MM-DD') as day from app_open_days
      where workspace_id = $1 and day < current_date
      order by day desc limit 1`,
    [workspaceId],
  );
  return rows[0]?.day ?? null;
}

/** One row is the whole question, so `limit 1` and no count: "has anything
 *  ever arrived" never needs to know how much. */
async function hasEverSentEvents(db: PgDriver, workspaceId: string): Promise<boolean> {
  const rows = await db.query<{ one: number }>(
    'select 1 as one from sessions where workspace_id = $1 limit 1',
    [workspaceId],
  );
  return rows.length > 0;
}

interface CardRow {
  id: string;
  kind: 'insight' | 'trip';
  title: string;
  body: string | null;
  rule_kind: string | null;
  severity: string;
  detected_at: string;
  subject: string | null;
  subject_kind: string | null;
  stable_key: string | null;
  rule_id: string | null;
  rank: number | null;
  strength: string | null;
}

/**
 * The cards, newest detection first.
 *
 * WHICH ONES SHOW is stated once, in SQL, so the list and every later check of
 * "is this card still live" cannot drift:
 *   - insights whose status is `open` or `regressed`. `acted`, `ignored` and
 *     `resolved` are all decisions or facts that already happened.
 *   - trips that have not cleared, have not been dismissed, and have not been
 *     approved from a card. The approvals table is read here for the third,
 *     which is what stops an acted-on trip coming back tomorrow.
 *
 * EVERY PREDICATE IS WORKSPACE-SCOPED IN SQL, not above it: an id is a uuid
 * somebody could hold from another workspace, and the predicate is what makes
 * that a miss rather than a leak.
 */
export async function readFeed(
  db: PgDriver,
  workspaceId: string,
  timeZone: string | null = null,
): Promise<Feed> {
  const rows = await db.query<CardRow>(
    `select i.id::text as id, 'insight' as kind, i.title, i.body, null as rule_kind,
            i.severity, i.subject, i.subject_kind,
            to_char(i.first_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as detected_at,
            i.stable_key, i.rule_id, i.rank, i.strength
       from insights i
      where i.workspace_id = $1 and i.status in ('open', 'regressed')
      union all
     select t.id::text as id, 'trip' as kind, t.what as title, null as body, t.kind as rule_kind,
            -- ONE SEVERITY VOCABULARY ACROSS THE FEED, and it is the
            -- product's own: broken / warn / info, the words voice.md binds a
            -- colour to. A trip stores 1-3; an insight already stores the
            -- word. A card carrying two different vocabularies would make the
            -- colour rule unenforceable.
            --
            -- THE COLUMN ORDER HERE IS THE FIRST BRANCH'S. A UNION matches by
            -- POSITION, so a column added to one branch in a different place
            -- silently swaps two values rather than failing.
            case when t.severity = 1 then 'broken' when t.severity = 2 then 'warn' else 'info' end as severity,
            null as subject, null as subject_kind,
            to_char(t.first_seen_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as detected_at,
            null as stable_key, null as rule_id, null::int as rank, null as strength
       from watch_trips t
      where t.workspace_id = $1
        and t.cleared_at is null
        and t.dismissed_at is null
        and not exists (
          select 1 from ask_feed_approvals a
           where a.workspace_id = $1 and a.card = 'trip:' || t.id::text)
      order by detected_at desc`,
    [workspaceId],
  );

  const lastVisit = await previousVisit(db, workspaceId);
  return {
    lastVisit,
    hasEvents: await hasEverSentEvents(db, workspaceId),
    cards: rows.map((r) => ({
      id: `${r.kind}:${r.id}`,
      kind: r.kind,
      source: r.id,
      title: r.title,
      body: r.body,
      rule: r.rule_kind === null ? null : watchRuleName(r.rule_kind),
      severity: r.severity,
      subject: r.subject,
      subjectKind: r.subject_kind,
      detectedAt: r.detected_at,
      detectedSaid: ownerDate(r.detected_at, timeZone),
      // NOTHING IS NEW ON A FIRST VISIT. With no earlier open there is no
      // "since", and marking every card new would say only that the owner has
      // not been here before — which they can see.
      isNew: lastVisit !== null && r.detected_at.slice(0, 10) > lastVisit,
      stableKey: r.stable_key,
      ruleId: r.rule_id,
      rank: r.rank === null ? null : Number(r.rank),
      strength: r.strength === 'likely' || r.strength === 'early' ? r.strength : null,
    })),
  };
}

/**
 * The owner waves one episode away.
 *
 * `dismissed_at`, never `cleared_at`: cleared means the rule stopped tripping,
 * which is a fact about the SITE, and writing it here would record that a
 * problem went away because somebody stopped wanting to see it.
 *
 * Returns whether a row changed — 0 means no such trip IN THIS WORKSPACE, and
 * the route answers 404 to that rather than pretending it worked.
 */
export async function dismissTrip(db: PgDriver, workspaceId: string, tripId: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `update watch_trips set dismissed_at = now()
      where id = $1 and workspace_id = $2 and dismissed_at is null
      returning id`,
    [tripId, workspaceId],
  );
  return rows.length > 0;
}

/** The stable key of one insight in this workspace, or null. The mark route
 *  keys on `stable_key`; a card carries the row's id, and this is the only
 *  place the two are joined — scoped in SQL, so a foreign id is a null here
 *  and a 404 above. */
export async function insightKey(db: PgDriver, workspaceId: string, insightId: string): Promise<string | null> {
  const rows = await db.query<{ stable_key: string }>(
    `select stable_key from insights where id = $1 and workspace_id = $2`,
    [insightId, workspaceId],
  );
  return rows[0]?.stable_key ?? null;
}
