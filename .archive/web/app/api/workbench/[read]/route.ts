import { randomUUID } from 'node:crypto';
import { getDb, isUuid, VERCEL_POOL } from '@convertlyft/db';
import { claimLease, releaseLease } from '../../../../../../packages/db/src/job-lease';
import { workbenchReads, type WorkbenchReads } from '../../../../../../packages/db/src/workbench/reads.mjs';
import { authErrorResponse, authorizeNamedWorkspace } from '../../../../lib/auth';
import { sharedRateLimit } from '../../../../lib/rate-limit';

/**
 * GET /api/workbench/{read}?ws=&question= — the workbench's reads for the app's own screen (CVL-994 C8 S3).
 *
 * One call of the workbench module (packages/db/src/workbench/reads.mjs) for ONE site: the one `ws` names, and only
 * for a member of it (any role; a view-only member reads). `question` is the lab's question text
 * ("range=7d&g=device&f=country:is:AE"), sent as the lab's screen sends it to its own server. A source or a site
 * named INSIDE the question is overwritten by the module, so the seat's site is the only one a statement can name.
 *
 * The reads and their own arguments are the lab server's, by name (serve.mjs at the pinned commit): `model` (the whole
 * answer the screen draws; `offset` pages the users of an open number), `answer` (its headline), `fields`, `values`
 * (`field`), `funnel` (`step`, repeated), `users` (`offset`, `recorded=1`), `user` (`id`), and what people did on a
 * page: `pages`, `clicks` (`path`, `device`), `scroll` (`path`, `device`), `outbound` (`path`), `friction` (`device`).
 * Not here: the terminal, Ask, notes, SEO runs and the shared screen. They stay in the lab.
 *
 * 400 bad_workspace when `ws` is missing or is not a site's id: without it the seat check would fall back to the site
 * last opened, and a read must say which site it is for. 404 not_found for a read, a field or a visitor that is not
 * there. 400 bad_request with the module's sentence for an argument it refuses (a page that is not a path, a funnel
 * of one step, a funnel of more than 28 days at any hour). 504 too_slow when the database stopped the read for time;
 * 503 busy_hours for another read of more than 28 days asked between 04:45 and 06:30 UTC; 503 unavailable when the
 * database cannot make the read. Anything else is a fault and is thrown, so it is logged and answered as one.
 *
 * A member's reads of one site are limited (CVL-994 C7), because one read can hold the database for many seconds:
 *   - 30 a minute. Past that, 429 too_many_reads with the seconds to the next minute. Every call a seat makes is
 *     counted, a read that is not there too;
 *   - one at a time. A second read while one runs is 429 read_in_progress. It is a lease row (0619's wb_read_leases:
 *     the route runs on many instances, and a row holds across them), given back when the read ends. A function that
 *     dies holding one leaves it to run out, 60 seconds at most. `fields` reads nothing and takes none.
 * Both come with Retry-After. A limit that cannot be asked of the database refuses: 503 unavailable.
 */
const READS_PER_MINUTE = 30;
const LEASE_SECONDS = 60;
/* [removed when published: a note that named a real site or a private business detail]
 *  median, 4.2 s at the longest, 3 Dec 2026): at 2 more than half of them were still running. The lease's end is not read for it. */
const BUSY_RETRY_SECONDS = 5;
type Read = (reads: WorkbenchReads, question: string, asked: URLSearchParams) => unknown;
const READS: Record<string, Read> = {
  model: (r, q, p) => r.model(q, { offset: Number(p.get('offset')) }),
  answer: (r, q) => r.answer(q),
  fields: (r, q) => r.fields(q),
  values: (r, q, p) => r.values(q, p.get('field') ?? ''),
  funnel: (r, q, p) => r.funnel(q, p.getAll('step')),
  users: (r, q, p) => r.users(q, { offset: Number(p.get('offset')), recorded: p.get('recorded') === '1' }),
  user: (r, q, p) => r.user(q, p.get('id') ?? ''),
  pages: (r, q) => r.pages(q),
  clicks: (r, q, p) => r.clicks(q, { path: p.get('path') ?? '', device: p.get('device') || null }),
  scroll: (r, q, p) => r.scroll(q, { path: p.get('path') ?? '', device: p.get('device') || null }),
  outbound: (r, q, p) => r.outbound(q, { path: p.get('path') || null }),
  friction: (r, q, p) => r.friction(q, { device: p.get('device') || null }),
};

const no = (status: number, body: Record<string, unknown>, retryAfter?: number) =>
  Response.json(body, { status, ...(retryAfter === undefined ? {} : { headers: { 'retry-after': String(retryAfter) } }) });
// CVL-1070: "ask again", because the first read of some days is the slow one and the same read asked again is quick
// [removed when published: a note that named a real site or a private business detail]
const tooSlow = (seconds: number) => no(504, { error: 'too_slow', seconds, message: `This took longer than ${seconds} seconds. Ask again: the first read of these days is the slow one. If it is slow again, ask for fewer days.` });

export async function GET(req: Request, { params }: { params: Promise<{ read: string }> }): Promise<Response> {
  const asked = new URL(req.url).searchParams;
  if (!isUuid(asked.get('ws'))) return no(400, { error: 'bad_workspace' });

  const authz = await authorizeNamedWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  const seat = `wb-read:${authz.account.userId}:${authz.workspaceId}`;
  const cap = await sharedRateLimit(seat, READS_PER_MINUTE);
  if (!cap.ok) return cap.unavailable ? no(503, { error: 'unavailable' }, cap.retryAfter) : no(429, { error: 'too_many_reads', retry_after: cap.retryAfter }, cap.retryAfter);

  const { read } = await params;
  if (!Object.hasOwn(READS, read)) return no(404, { error: 'not_found' });
  const db = (await getDb()).rawDriver(), holder = randomUUID(), leased = read !== 'fields';
  if (leased) {
    let mine: boolean;
    try {
      mine = await claimLease(db, seat, holder, LEASE_SECONDS, 'wb_read_leases');
    } catch (error) {
      console.error('[workbench] the read lease could not be asked:', error);
      return no(503, { error: 'unavailable' }, 30);
    }
    if (!mine) return no(429, { error: 'read_in_progress', retry_after: BUSY_RETRY_SECONDS }, BUSY_RETRY_SECONDS);
  }
  try {
    const reads = workbenchReads(db, authz.workspaceId);
    const answer = await READS[read]!(reads, asked.get('question') ?? '', asked);
    return answer == null ? no(404, { error: 'not_found' }) : Response.json(answer, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    // The module's own refusals carry a status as `code`. Its sentences for time and for the busy hours are the
    // lab's, written for a terminal, so they are said here as the MCP door says them (apps/mcp-server/lib/tools/workbench.ts).
    const { code, message: said } = error as { code?: unknown; message?: unknown };
    const message = String(said ?? '');
    if (code === 400 || code === 422) return no(400, { error: 'bad_request', message });
    if (code === 404) return no(404, { error: 'not_found' });
    if (code === 504) return tooSlow(Number(/longer than (\d+(?:\.\d+)?) seconds/.exec(message)?.[1] ?? 20));
    // On the platform the pool gives a query up after its own cap (VERCEL_POOL.query_timeout), before the database's
    // limit ends the statement. That error carries no code, and it is the same answer: these days take too long.
    if (message.includes('Query read timeout')) return tooSlow(VERCEL_POOL.query_timeout / 1000);
    if (code === 503 && message.startsWith('Between 04:45 and 06:30 UTC')) {
      return no(503, { error: 'busy_hours', max_days: 28, until_utc: '06:30', message: 'Between 04:45 and 06:30 UTC a reading of more than 28 days waits. Ask for 28 days or fewer, or ask again after 06:30 UTC.' });
    }
    if (code === 503) return no(503, { error: 'unavailable' });
    throw error;
  } finally {
    // A release that fails leaves the lease to run out by itself. It must not turn an answer into a fault.
    if (leased) await releaseLease(db, seat, holder, 'wb_read_leases').catch((error) => console.error('[workbench] the read lease was not given back:', error));
  }
}
