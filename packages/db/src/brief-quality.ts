import type { PgDriver } from './driver';
import { SEARCH_HOST } from '../../../apps/web/search-hosts.mjs';

/**
 * CVL-626 B2 (owner 2026-10-30): a quality check on every SEO content brief that ends, raising an alert through CVL
 * [removed when published: a note that named a real site or a private business detail]
 * when the brief is bad:
 *   - it failed (an off-target brief, failed on purpose with no model call, is not one: CVL-491);
 *   - its plan came back empty or near empty, or without a title, an H1 or an outline;
 *   - the fact gate blanked FILL_SHARE or more of the lines it checked (blanked / (kept + blanked)). CVL-1067 (owner
 *     2 Dec, CVA-278): this is the only fill-in rule; the count of [Fill in: …] gaps no longer alerts (most of them are
 *     the writer's own, for facts the site never states) and stays on the brief as its "N facts needed" label;
 *   - a search engine's own address is among its top pages (google.com/goto and the like, CVL-621).
 * Only a brief that has ENDED is read (failed, or Ready / not enough evidence with its plan ready or failed): a brief
 * being made again keeps its last build's fields until it ends, and is never judged on them (review #1806).
 * One alert per brief, build and outcome (the key), deduplicated BEFORE anything is counted. At most HOURLY_SENDS
 * alerts a UTC hour; past that, one roll-up for the hour names its briefs (each brief's key is recorded, so none comes
 * back), and a bad brief after the hour's roll-up waits for the next hour (LOOKBACK_HOURS holds it). Every text stays
 * within MAX_TEXT, the relay's limit. One group a UTC day, 'brief_quality:YYYY-MM-DD', so the relay adds a day's
 * repeats to one CVA task, and the next day's open a new one (the group has no recover event to close it).
 * The message carries the brief's id, its site's id and its search, as the owner asked; never its content.
 */

export const FILL_SHARE = 0.2;
/** Under this many characters of body text a written brief is near empty. */
export const NEAR_EMPTY_CHARS = 300;
/** Alerts a UTC hour before the rest of the hour's bad briefs become one roll-up. */
export const HOURLY_SENDS = 3;
/**
 * How far back a tick reads ended briefs: an unalerted one is still found after the hour's roll-up. The limit: a brief
 * that ended during an alerter outage longer than this is never alerted.
 */
export const LOOKBACK_HOURS = 2;
/** cvl-alerts-relay refuses a text longer than this (readEvent). */
export const MAX_TEXT = 4000;
/** The relay's group: one CVA task a UTC day. */
export const groupOf = (iso: string) => `brief_quality:${iso.slice(0, 10)}`;

interface Gate { kept?: number; blanked?: unknown[]; dropped?: unknown[] }
interface Suggestions { title?: string | null; outline?: string[]; body?: Array<{ heading?: string; text?: string }>; faq?: Array<{ q?: string; a?: string }>; fillIns?: number; gate?: Gate }
export interface BriefRow {
  id: string;
  workspace_id: string;
  keyword: string;
  build_id: string | null;
  status: string;
  suggestions_status: string;
  reason?: string | null;
  relevance?: { offTarget?: boolean } | null;
  suggestions?: Suggestions | null;
  top_urls?: Array<{ url?: string; domain?: string }> | null;
}

const hostOf = (u: string | undefined): string => { try { return new URL(String(u)).hostname.toLowerCase(); } catch { return ''; } };
const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Why a brief that ended is bad, in plain words; [] when it is fine. A stored shape it cannot read is itself a reason. */
export function briefProblems(b: BriefRow): string[] {
  try {
    if (b.relevance?.offTarget) return [];
    const out: string[] = [];
    if (b.status === 'failed' || b.suggestions_status === 'failed') out.push(`failed${b.reason ? ` (${b.reason})` : ''}`);
    const s = b.suggestions && typeof b.suggestions === 'object' ? b.suggestions : null;
    if ((b.status === 'ready' || b.status === 'not-enough-evidence') && b.suggestions_status === 'ready') {
      if (!s) out.push('no plan was stored');
      else {
        if (!String(s.title ?? '').trim()) out.push('no title');
        if (!list<string>(s.outline).some((h) => String(h ?? '').trim())) out.push('no H1 or outline');
        const chars = [...list<{ text?: string }>(s.body).map((x) => String(x?.text ?? '')), ...list<{ a?: string }>(s.faq).map((x) => String(x?.a ?? ''))].join('').trim().length;
        if (chars < NEAR_EMPTY_CHARS) out.push(chars === 0 ? 'empty: no body text' : `near empty: ${chars} characters of body text`);
        const blanked = list(s.gate?.blanked).length;
        const checked = (Number(s.gate?.kept ?? 0) || 0) + blanked;
        const share = checked > 0 ? blanked / checked : 0;
        if (share >= FILL_SHARE) {
          // Whole numbers, so 29 of 100 reads 29% (0.29 * 100 is 28.999… in floating point).
          out.push(`blanked-lines rule (${Math.round(FILL_SHARE * 100)}% or more): ${blanked} of ${checked} checked lines blanked (${Math.floor((blanked * 100) / checked)}%)`);
        }
      }
    }
    const engines = [...new Set(list<{ url?: string; domain?: string }>(b.top_urls).map((t) => hostOf(t?.url) || String(t?.domain ?? '').toLowerCase()).filter((h) => SEARCH_HOST.test(h)))];
    if (engines.length) out.push(`a search engine's own address among its top pages (${engines.join(', ')})`);
    return out;
  } catch {
    return ['its stored plan could not be read'];
  }
}

/** One alert's words and its dedup key. */
export interface BriefAlert { text: string; key: string }

/** A bad brief's key: one alert per brief, build and outcome (a sweep retry keeps the build id, CVL-626 #1806). */
export const keyOf = (b: BriefRow) => `brief_quality:${b.id}:${b.build_id ?? 'none'}:${b.status}/${b.suggestions_status}`;
const line = (b: BriefRow, why: string[]) => `brief ${b.id.slice(0, 8)} (site ${b.workspace_id.slice(0, 8)}, "${b.keyword}"): ${why.join('; ')}`;

/** The bad briefs among `rows` whose key is not in `fired`, each with its alert. */
export function badBriefs(rows: BriefRow[], fired: ReadonlySet<string> = new Set()): Array<BriefAlert & { b: BriefRow }> {
  return rows.map((b) => ({ b, why: briefProblems(b), key: keyOf(b) }))
    .filter((x) => x.why.length && !fired.has(x.key))
    .map(({ b, why, key }) => ({ b, key, text: `Bad SEO content brief: ${line(b, why)}.`.slice(0, MAX_TEXT) }));
}

/**
 * The hour's roll-up, within MAX_TEXT: the first 10 with why, then the 8-character id of as many more as fit, then how
 * many are left (each one's key is recorded in ops_alert_fires, so the full list is there).
 */
export function rollup(bad: Array<{ b: BriefRow; text: string }>, hourIso: string): BriefAlert {
  const why = bad.slice(0, 10).map((x) => `- ${x.text.replace(/^Bad SEO content brief: /, '').replace(/\.$/, '')}`.slice(0, 200));
  const more = (n: number) => ` and ${n} more (recorded in ops_alert_fires for this hour)`;
  let text = [`Bad SEO content briefs: ${bad.length} more this hour (alerts are capped at ${HOURLY_SENDS} an hour).`, ...why].join('\n');
  const rest = bad.slice(why.length);
  let shown = 0;
  for (const x of rest) {
    const next = `${text}${shown ? ',' : '\nAlso:'} ${x.b.id.slice(0, 8)}`;
    if (next.length + more(rest.length).length > MAX_TEXT) break;
    text = next;
    shown += 1;
  }
  if (shown < rest.length) text += more(rest.length - shown);
  return { text, key: `brief_quality:rollup:${hourIso.slice(0, 13)}` };
}

/** The briefs that ended in the last LOOKBACK_HOURS up to `until`: failed, or Ready / not enough evidence with the plan settled. */
export const ENDED_BRIEFS_SQL = `select id::text, workspace_id::text, keyword, build_id::text, status, suggestions_status, reason, relevance,
    suggestions, top_urls
  from seo_briefs
 where updated_at > $1::timestamptz - interval '${LOOKBACK_HOURS} hours' and updated_at <= $1::timestamptz
   and (status = 'failed' or (status in ('ready', 'not-enough-evidence') and suggestions_status in ('ready', 'failed')))
 order by updated_at limit 500`;

/**
 * The rule's tick at `untilIso`: the ended briefs not alerted yet; up to the hour's budget each is sent, past it one
 * roll-up for the hour (its briefs recorded), and after the hour's roll-up the rest wait. `send` delivers and records
 * one alert (Telegram, the CVA relay, the fire); `record` writes a fire that was not sent (a brief inside a roll-up).
 */
export async function briefQualityTick(db: PgDriver, untilIso: string, send: (a: BriefAlert) => Promise<void>, record: (key: string, text: string) => Promise<void>): Promise<number> {
  const rows = await db.query<BriefRow>(ENDED_BRIEFS_SQL, [untilIso]);
  const keys = rows.map(keyOf);
  const fired = new Set((await db.query<{ dedup_key: string }>(
    `select dedup_key from ops_alert_fires where kind = 'event' and dedup_key = any($1::text[])`, [keys])).map((r) => r.dedup_key));
  const bad = badBriefs(rows, fired);
  if (!bad.length) return 0;
  const hour = `${untilIso.slice(0, 13)}:00:00.000Z`;
  const [r] = await db.query<{ sent: number; rolled: boolean }>(
    `select count(*) filter (where delivery <> 'recorded' and dedup_key not like 'brief_quality:rollup:%')::int as sent,
            bool_or(dedup_key like 'brief_quality:rollup:%') as rolled
       from ops_alert_fires where rule = 'brief_quality' and at >= $1::timestamptz`, [hour]);
  if (r?.rolled) return 0;
  if ((r?.sent ?? 0) + bad.length <= HOURLY_SENDS) {
    for (const a of bad) await send(a);
    return bad.length;
  }
  await send(rollup(bad, hour));
  for (const a of bad) await record(a.key, a.text);
  return 1;
}
