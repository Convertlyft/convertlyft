/**
 * THE VERDICT LIST (CVL-846 S24; Orchestrator 12 Nov 23:24Z, read (a)): S23's ledger, loop_verdicts, for the dashboard.
 * One read for both kinds of verdict: a fix ("I fixed it" on a to-do) and a marked change. One row shape, newest
 * first, pages of 50 (index loop_verdicts_newest). A reading still open is not a verdict and is not listed.
 *
 * Not in this list: the weekly insights.verdict and todos.worked. They are a different rule (the weekly move band), and
 * S23's words are not theirs.
 *
 * The page cursor is the last row's (decided_at, id): rows decided at the same moment are split by id, so a page break
 * inside them repeats nothing and skips nothing. decided_at travels as the database's own epoch microseconds (a
 * millisecond ISO string would skip rows inside one microsecond-precise moment, BL #2531), checked before the query.
 */
import type { PgDriver } from '../driver';

export const VERDICT_PAGE = 50;

export interface VerdictRow {
  id: string;
  kind: 'fix' | 'change';
  todo_id: string | null;
  change_marker_id: string | null;
  /** The to-do's title, or the marked change's note. */
  title: string | null;
  marked_at: string;
  decided_at: string;
  metric: string;
  word: 'better' | 'worse' | 'no_clear_change' | 'not_judged';
  reason: string | null;
  days: number;
  before: { n: number; d: number } | null;
  after: { n: number; d: number } | null;
  says: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Epoch microseconds of a moment from 2001 to 2286: every decided_at this list can hand out. */
const MICROS = /^\d{16}$/;
const cursorOf = (us: string, id: string) => Buffer.from(`${us}|${id}`).toString('base64url');
function readCursor(c: string): [string, string] {
  const [us, id, ...rest] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  if (rest.length || !us || !id || !MICROS.test(us) || !UUID.test(id)) throw new Error('bad cursor');
  return [us, id];
}

const VERDICTS_SQL = `
select v.id::text id, (extract(epoch from v.decided_at) * 1000000)::bigint::text decided_us, r.todo_id::text todo_id, r.change_marker_id::text change_marker_id, coalesce(t.title, m.note) title,
       r.marked_at, v.decided_at, v.metric, v.word, v.reason, v.days, v.before_n, v.before_d, v.after_n, v.after_d, v.says
  from loop_verdicts v
  join change_readings r on r.id = v.reading_id and r.workspace_id = $1
  left join todos t on t.id = r.todo_id and t.workspace_id = $1
  left join change_markers m on m.id = r.change_marker_id and m.workspace_id = $1
 where v.workspace_id = $1
   and ($2::bigint is null or (v.decided_at, v.id) < (timestamptz 'epoch' + $2::bigint * interval '1 microsecond', $3::uuid))
 order by v.decided_at desc, v.id desc
 limit ${VERDICT_PAGE + 1}`;

const iso = (x: unknown) => new Date(x as string).toISOString();
const pair = (n: unknown, d: unknown) => (n == null || d == null ? null : { n: Number(n), d: Number(d) });

/** One page of the site's verdicts, newest first; `next` is the cursor for the page after, null on the last. */
export async function listVerdicts(db: Pick<PgDriver, 'query'>, ws: string, { after = null }: { after?: string | null } = {}): Promise<{ verdicts: VerdictRow[]; next: string | null }> {
  const [at, id] = after ? readCursor(after) : [null, null];
  const rows = await db.query<Record<string, unknown>>(VERDICTS_SQL, [ws, at, id]);
  const page = rows.slice(0, VERDICT_PAGE);
  const verdicts = page.map((r): VerdictRow => ({
    id: r.id as string,
    kind: r.todo_id ? 'fix' : 'change',
    todo_id: (r.todo_id as string | null) ?? null,
    change_marker_id: (r.change_marker_id as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    marked_at: iso(r.marked_at),
    decided_at: iso(r.decided_at),
    metric: r.metric as string,
    word: r.word as VerdictRow['word'],
    reason: (r.reason as string | null) ?? null,
    days: Number(r.days),
    before: pair(r.before_n, r.before_d),
    after: pair(r.after_n, r.after_d),
    says: r.says as string,
  }));
  const last = page[VERDICT_PAGE - 1];
  return { verdicts, next: rows.length > VERDICT_PAGE && last ? cursorOf(last.decided_us as string, last.id as string) : null };
}
