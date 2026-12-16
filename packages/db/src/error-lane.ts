/**
 * CVL-388 S20 — which lane an error sits in, and "How sure are we" about where it came from.
 *
 * HOW SURE (research errors-seer.md item 3, the plain analogue of Sentry's fixability score):
 *   exact_spot  we can see the exact spot: a file or address that is the owner's own (frames on their files,
 *               a failed file or request on their site)
 *   which_app   we know which app: an app's or the platform's file or address
 *   cant_see    we can't see where it came from: an error the browser reported with no stack at all, or one
 *               nothing could place. A stackless error is never "Tell the app maker" (item 4): a path
 *               signature or an estimate that matched only the PAGE's address says nothing about the code.
 * It decides the buttons (error-doors.ts): only exact_spot on the owner's own code gets the AI doors.
 *
 * LANES: Yours to fix · Tell the app maker · Can't see where it came from · Not a problem (set aside).
 * The owner's own answer ("Is this mine?") always wins over how sure we are.
 *
 * The same rule exists twice, here and as SQL for the room's list (apps/web/errors-sql.mjs `laneSql`,
 * `howSureSql`: that file is copied to the deploy as it is, so it cannot import this one); the parity test
 * (packages/db/tests/error-lane.test.ts) runs both over every combination.
 */
import { SET_ASIDE_OWNERS, type ErrorKind, type ErrorOwner } from './error-owner';

/** `file_only` (CVL-399): an error's detail only — the site's own stack, but no source map placed any frame of it. */
export type HowSure = 'exact_spot' | 'file_only' | 'which_app' | 'cant_see';
export type ErrorLane = 'yours' | 'appMaker' | 'cantSee' | 'setAside';
/** The lane as the API and MCP name it. */
export const PUBLIC_LANE: Record<ErrorLane, string> = {
  yours: 'yours_to_fix',
  appMaker: 'tell_app_maker',
  cantSee: 'cant_see',
  setAside: 'not_a_problem',
};

export interface LaneFacts {
  owner: ErrorOwner;
  status: string;
  /** rule | jev | owner — who placed the owner. */
  ownerSource: string | null;
  kind: ErrorKind;
  /** issue_groups.has_stack (0388): did any event carry a frame. Null = not known yet (a group from before the
   *  column, until the backfill): such an error stays where its owner puts it. */
  hasStack: boolean | null;
}

const stackless = (f: Pick<LaneFacts, 'kind' | 'hasStack'>): boolean => f.kind === 'exception' && f.hasStack === false;

/** Null for an owner that is not a problem (ours, the browser's, the network's). */
export function howSure(f: Pick<LaneFacts, 'owner' | 'kind' | 'hasStack'>): HowSure | null {
  if (SET_ASIDE_OWNERS.includes(f.owner)) return null;
  if (f.owner === 'unknown' || stackless(f)) return 'cant_see';
  return f.owner === 'yours' ? 'exact_spot' : 'which_app';
}

export function laneOf(f: LaneFacts): ErrorLane {
  if (SET_ASIDE_OWNERS.includes(f.owner) || f.status === 'ignored') return 'setAside';
  if (f.owner === 'unknown') return 'cantSee';
  // A person's answer keeps its lane: the site owner's own, or our team's grade (CVL-779 item 2, 0562's 'judged').
  if (f.ownerSource !== 'owner' && f.ownerSource !== 'judged' && howSure(f) === 'cant_see') return 'cantSee';
  return f.owner === 'yours' ? 'yours' : 'appMaker';
}

/**
 * "Tell the app maker" as a SQL condition over an issue_groups row (no alias), for packages/db readers that page
 * by lane (sessions-issues.ts listIssues). Held equal to `laneOf` by apps/web/tests/errors-lane-sql.test.ts.
 */
export const APP_MAKER_SQL = `(owner IN ('apps', 'platform') AND status IS DISTINCT FROM 'ignored'
  AND NOT (kind = 'exception' AND has_stack IS FALSE AND coalesce(owner_source, '') NOT IN ('owner', 'judged')))`;

/** CVL-388 S20/S21: the pages where an error costs results — a shop's product, cart and checkout, a lead site's
 *  contact, booking and sign-up (errors-seer.md item 2). Trusted page types only (page-types/trust.ts). */
export const MONEY_TYPES = ['product', 'cart', 'checkout', 'contact', 'booking', 'signup'] as const;

/**
 * Visits (distinct sessions) in which error `fp` (a SQL expression, workspace `$1`) happened on a money page: its
 * page's trusted type is one of MONEY_TYPES, or its path is a cart or checkout (a checkout is often behind a login
 * the crawler never reaches). Own visits and internal traffic left out. Index-bounded by the fingerprint.
 */
export const moneyVisitsSql = (fp: string, also = ''): string => `(select count(distinct e.session_id)::int from events_v2 e
    left join page_types pt on pt.workspace_id = e.workspace_id and pt.path_key = cvl_page_path_key(e.path)
   where e.workspace_id = $1 and e.issue_fingerprint = ${fp} and not e.is_internal and e.session_id is not null
     and ((case when pt.status = 'confirmed' or (pt.status = 'estimated' and pt.platform_certain is true) then pt.type end)
           in (${MONEY_TYPES.map((t) => `'${t}'`).join(', ')})
       or e.path ~ '(^|/)(cart|checkouts?)(/|$)')${also})`;
