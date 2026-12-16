import type { MemberStore } from './members';
import type { PgDriver } from './driver';
import { dayInstants } from './behaviour-rules';

/**
 * D21 — the per-site timezone. One source of truth, `workspaces.timezone`,
 * captured from the browser at signup and changeable in Settings.
 *
 * WHAT IS BROKEN TODAY, stated so the fallback below is not mistaken for a
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * describing the wrong day. Repointing those ~105 sites is separate work. This
 * module exists so the VALUE is captured while the person is in front of us —
 * after signup the moment is gone — and so there is one place to read it from
 * when that work happens.
 */

/**
 * What every one of those ~105 hardcoded sites uses today.
 *
 * THIS IS A DESCRIPTION OF THE CODE, NOT A CHOICE ABOUT WHERE CUSTOMERS ARE.
 * It is the fallback for a workspace whose zone was never captured, and it is
 * this value rather than 'UTC' for one reason: changing it would silently move
 * every existing workspace's day boundary, which is a data change dressed as a
 * default. When the ~105 sites are repointed here, this constant is the thing
 * to argue about; until then it must equal what they do.
 */
export const DEFAULT_TIMEZONE = 'Asia/Dubai';

/** Longest name in the IANA database is well under this; the column agrees. */
const MAX_TIMEZONE_LENGTH = 64;

/**
 * The boundary check for a value that arrived from a browser, through JSON,
 * from a person who can edit it.
 *
 * The runtime's OWN tz database decides — `Intl.DateTimeFormat` throws a
 * RangeError on a name it cannot resolve — rather than a list we would have to
 * keep in step with IANA renames. Anything unresolvable returns null, which is
 * the same value "the browser reported nothing" produces, so a junk value and
 * an absent one land in the column identically. That is the right way for this
 * to be wrong: we never store a zone we could not resolve.
 */
export function normalizeTimezone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length < 2 || value.length > MAX_TIMEZONE_LENGTH) return null;
  try {
    // Throws RangeError for an unknown zone. `timeZoneName` is not needed —
    // constructing the formatter is what validates.
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    return null;
  }
  return value;
}

/** What a date boundary should actually read. Never returns null. */
export function effectiveTimezone(stored: string | null | undefined): string {
  return stored ?? DEFAULT_TIMEZONE;
}

export interface WorkspaceTimezone {
  /** Exactly what the column holds. NULL = never captured. */
  stored: string | null;
  /** What to compute a day boundary in. */
  effective: string;
  /**
   * Whether anyone ever told us. Carried separately so a dated surface can say
   * "reported in Gulf Standard Time — change this in Settings" rather than
   * asserting the site is in the Gulf.
   */
  captured: boolean;
}

export async function getWorkspaceTimezone(
  db: MemberStore,
  workspaceId: string,
): Promise<WorkspaceTimezone> {
  const rows = await db.query<{ timezone: string | null }>(
    'SELECT timezone FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  // A workspace that does not exist reads as absent rather than throwing: the
  // callers are date boundaries, and a missing row must not take a report down.
  const stored = rows[0]?.timezone ?? null;
  return { stored, effective: effectiveTimezone(stored), captured: stored !== null };
}

/**
 * K2: the zone a workspace's REPORTS count days in — `workspaces.report_timezone` (0323), not the captured
 * [removed when published: a note that named a real site or a private business detail]
 * changes it (K3). A workspace that does not exist reads as the column default: its reads find nothing.
 */
export async function getReportTimezone(db: Pick<PgDriver, 'query'>, workspaceId: string): Promise<string> {
  const rows = await db.query<{ report_timezone: string }>('SELECT report_timezone FROM workspaces WHERE id = $1', [workspaceId]);
  return rows[0]?.report_timezone ?? 'UTC';
}

/**
 * CVL-758 (owner Q107, 3 Nov 2026): the zone a door's tools count days in. Ask's own step credential (`askStep`, from
 * the ask_step_id only ask_mint_step_credential writes) reads the site's own days, its report zone, as the dashboard
 * does. Every other credential keeps the owner's 2026-10-16 rule: the API and MCP count UTC days on every site.
 */
export async function doorZone(db: Pick<PgDriver, 'query'>, workspaceId: string, askStep: boolean | undefined): Promise<string> {
  return askStep ? getReportTimezone(db, workspaceId) : 'UTC';
}

/**
 * CVL-758: how a zone is said, the dashboard's own words (apps/web/src/dashboard/internals/reportZone.js zoneWords,
 * [removed when published: a note that named a real site or a private business detail]
 * servers cannot import the browser module's types.
 */
export function zoneLabel(zone: string): string {
  if (!zone || zone === 'UTC' || zone === 'Etc/UTC') return 'UTC';
  const parts = zone.split('/');
  if (parts.length > 2) {
    try {
      const name = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longGeneric' })
        .formatToParts(Date.now()).find((p) => p.type === 'timeZoneName')?.value;
      if (name) return name.replace(/\s*\([^)]*\)$/, '');
    } catch { /* the place's own words below */ }
    return `${parts.slice(1).join(' ').replace(/_/g, ' ')} time`;
  }
  return `${parts.pop()!.replace(/_/g, ' ')} time`;
}

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
/**
 * CVL-758: a native door tool counts a date alone as a whole UTC day. For Ask's step credential in a site not on UTC,
 * a date-only `from` / `to` becomes the start / end instant of that day in the site's zone, which those tools take as
 * given. Anything else (a full timestamp, a handle, a UTC site) is left as sent.
 */
export function zonedDayArgs(args: Record<string, unknown>, zone: string): Record<string, unknown> {
  if (zone === 'UTC') return args;
  const out = { ...args };
  if (typeof args.from === 'string' && DAY_ONLY.test(args.from)) out.from = dayInstants(args.from, args.from, zone).from;
  if (typeof args.to === 'string' && DAY_ONLY.test(args.to)) out.to = dayInstants(args.to, args.to, zone).to;
  return out;
}

/**
 * CVL-770: zonedDayArgs undone. The days [from, to] covers in `zone` when the window is exactly whole days there (from
 * a day's first instant to a day's last second, ending .999 or .000), else null. Ask's step path sends a site's days
 * this way, and the cvl_kpi composer reads them as Home does (composers/kpi.ts).
 */
export function zonedWholeDays(from: string, to: string, zone: string): [string, string] | null {
  const fromDay = zoneParts(from, zone).date;
  const toDay = zoneParts(to, zone).date;
  if (fromDay > toDay) return null;
  const want = dayInstants(fromDay, toDay, zone);
  const end = Date.parse(to);
  const whole = Date.parse(from) === Date.parse(want.from) && (end === Date.parse(want.to) || end === Date.parse(want.to) - 999);
  return whole ? [fromDay, toDay] : null;
}

/* [removed when published: a note that named a real site or a private business detail] */
export function canonicalTimezone(raw: unknown): string | null {
  const value = normalizeTimezone(raw);
  return value === null ? null : new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
}

/**
 * K3: the owner's (or an admin's) choice of report zone. Returns the zone it replaced, for the audit row;
 * null when the workspace does not exist. `zone` must come from canonicalTimezone.
 */
export async function setReportTimezone(db: PgDriver, workspaceId: string, zone: string): Promise<string | null> {
  const rows = await db.query<{ before: string }>(
    `update workspaces w set report_timezone = $2 from (select report_timezone before from workspaces where id = $1 for update) o
      where w.id = $1 returning o.before`,
    [workspaceId, zone],
  );
  return rows[0]?.before ?? null;
}

/**
 * Set (or clear) the zone. `null` clears it back to "never captured" — the
 * Settings screen needs a way to undo a wrong capture without asserting a
 * different wrong one.
 */
export async function setWorkspaceTimezone(
  db: PgDriver,
  workspaceId: string,
  timezone: string | null,
): Promise<void> {
  await db.exec('UPDATE workspaces SET timezone = $1 WHERE id = $2', [timezone, workspaceId]);
}

/** TZ-1 (CVL-388): an instant's wall clock in `zone` (a site's report zone), for the words a person reads. */
export function zoneParts(at: Date | string, zone: string): { year: number; month: number; day: number; weekday: number; hhmm: string; date: string } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(at)).map((x) => [x.type, x.value]),
  );
  const date = `${p.year}-${p.month}-${p.day}`;
  return { year: Number(p.year), month: Number(p.month), day: Number(p.day), weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), hhmm: `${p.hour}:${p.minute}`, date };
}
