// AI TRAFFIC BY ITS TAG, AT READ TIME (fix batch m3-4, Analytics issue 2).
//
// ChatGPT tags the links in its answers `utm_source=chatgpt.com`, and the person
// often arrives with no referrer, so the tracker — which names AI traffic by
// referrer host only (packages/tracker/src/channel.ts, isLlm) — filed most of
// them as 'campaign': 102 of 135 such sessions on prod, 2026-10-05. The fix
// belongs in the tracker, but tracker-main.js sits 3 bytes under its gzip budget
// and the change measured 10 over, so the /analytics channel table maps it here
// instead, which also covers the visits already stored.
//
// Same hosts as the tracker's list (pinned by tests/analytics-ai-channel.test.ts),
// anchored the same way, and the same ladder: an agent fetch, a paid click or an
// email keeps its channel. Plain .mjs, loaded by raw node (live-sql.mjs imports it).
import { CHANNEL_THIS_VISIT } from './rollup-flag.mjs';

export const AI_SOURCE_HOSTS = [
  'chatgpt.com', 'chat.openai.com', 'perplexity.ai', 'claude.ai', 'copilot.microsoft.com', 'gemini.google.com',
];

const AI_SOURCE_RE = `(^|\\.)(${AI_SOURCE_HOSTS.map((h) => h.replaceAll('.', '\\.')).join('|')})$`;

const LADDER = `case when coalesce(entry_channel, '') not in ('ai_referral', 'paid', 'email')
      and lower(entry_utm_source) ~ '${AI_SOURCE_RE}' then 'llm_referral'
    else coalesce(entry_channel, 'unknown') end`;

/**
 * CVL-484 (owner decision 2026-10-26, "Only this visit"; CVL_CHANNEL_THIS_VISIT): whether a visit came from no channel
 * of its own THIS time, so it is Typed or bookmarked (direct): its channel was carried forward from an earlier visit
 * (entry_inherited, the 90-day carry-over that attribution keeps on purpose), or it came back from a Google sign-in
 * (an accounts.google.com referrer, which the tag-era ladder filed as search). Over `sessions`.
 */
export const CAME_BACK = `(coalesce(entry_inherited, false) or (coalesce(entry_channel, '') = 'organic_search'
      and lower(coalesce(entry_referring_domain, '')) ~ '(^|\\.)accounts\\.google\\.[a-z.]{2,6}$'))`;
/** A session's channel as the channel table counts it — a SQL expression over `sessions`. */
export const ENTRY_CHANNEL = CHANNEL_THIS_VISIT ? `case when ${CAME_BACK} then 'direct' else ${LADDER} end` : LADDER;
/** The columns ENTRY_CHANNEL reads beyond entry_channel and entry_utm_source, as a derived row's select list adds them. */
export const CAME_BACK_COLS = CHANNEL_THIS_VISIT ? ', false entry_inherited, null::text entry_referring_domain' : '';
/** CVL-484: From Google leaves out a Google sign-in bounce (stored as a google.* search referrer before the rule). */
export const NOT_SIGN_IN = CHANNEL_THIS_VISIT ? ` and not lower(coalesce(entry_referring_domain, '')) ~ '(^|\\.)accounts\\.google\\.[a-z.]{2,6}$'` : '';
/** CVL-469 A10: and a visit whose channel was carried forward (entry_inherited), which Sources count as Typed or
 *  bookmarked: From Google is this visit's Google only, so it is Sources' Google search (Home said 20, Sources 19). */
export const NOT_CARRIED = CHANNEL_THIS_VISIT ? ' and not coalesce(entry_inherited, false)' : '';
/**
 * Whether this visit itself carried an ad click id. A carried-forward visit copies the earlier visit's click id, so under
 * the flag it does not count ("with click id" on direct stays honest). The old text when the flag is off.
 */
export const CLICK_SEEN = CHANNEL_THIS_VISIT ? `(entry_click_id is not null and not ${CAME_BACK})` : 'entry_click_id is not null';
/** Any of these expressions over a joined sessions alias. */
export const aliasOf = (sql, alias) =>
  sql.replace(/\b(entry_channel_detail|entry_channel|entry_utm_source|entry_inherited|entry_referring_domain|entry_click_id)\b/g, `${alias}.$1`);
/** The stored channel as the session rollup holds it: a came-back visit is direct (the bare column when the flag is off). */
export const STORED_CHANNEL = CHANNEL_THIS_VISIT ? `(case when ${CAME_BACK} then 'direct' else entry_channel end)` : 'entry_channel';
/**
 * An event's channel on a row alias `e` (events_v2 columns, $1 the workspace): its VISIT's channel as Traffic names it
 * (CVL-700: TRAFFIC_CHANNEL over the visit's sessions row, found by the sessions key), so a slow load or a click counts
 * where Traffic counts its visit: a ChatGPT-tagged visit with no referrer (stored as campaign) is AI tools, a free
 * shopping listing its own row, and under CHANNEL_THIS_VISIT a came-back visit direct (CVL-485). An event whose visit
 * has no row keeps the channel ingest stored on it.
 * STORED: Site health's slow-load grains (rollup-core-sql.mjs slowLoadJson, slowSplitOf) and the click rollup
 * (rollup_heat_hour) keep it, so a change here moves the event rule version (eventsV) and rebuilds them.
 * ponytail: one key lookup per event read (heat clicks, slow loads); store the visit's own channel at ingest if it shows.
 */
export const eventChannelOf = (e) => `coalesce((select ${trafficChannelOf('cbs')} from sessions cbs where cbs.workspace_id = $1
      and cbs.session_id = ${e}.session_id limit 1), ${e}.channel_type)`;
/** eventChannelOf as a select-list column named channel_type. */
export const eventChannelCol = (e) => `${eventChannelOf(e)} channel_type`;

// HOME'S SPLIT (owner request 2026-10-13). Every value ENTRY_CHANNEL can answer: the
// tracker's ladder (packages/tracker/src/channel.ts) and 'unknown' for a visit with no
// channel. /summary and /live count each one, so Home's tiles and the channel table agree.
export const CHANNEL_CODES = [
  'paid', 'direct', 'organic_search', 'social', 'campaign', 'llm_referral', 'referral', 'email', 'ai_referral', 'unknown',
];

// Devices as Home counts them. Phones are mobile AND tablet together, as every other room
// counts them (sessions-sql.mjs 'phone-or-tablet', heatmap-sql.mjs): iPhones were stored as
// 'tablet' until 2026-10-04, so those dates cannot tell the two apart. Anything else,
// NULL included, is not recorded.
export const DEVICE_CODES = ['phone', 'desktop', 'unrecorded'];
/** A visit's device class — a SQL expression over a device column. */
export const deviceClass = (col) =>
  `case when ${col} in ('mobile', 'tablet') then 'phone' when ${col} = 'desktop' then 'desktop' else 'unrecorded' end`;

/** One summed column per code, `"<prefix><code>"`: the weight of the rows whose `col` is that code. */
export const sumEach = (col, codes, prefix, weight = '1') =>
  codes.map((c) => `sum(case when ${col} = '${c}' then ${weight} else 0 end) "${prefix}${c}"`).join(', ');
/** Those columns as one JSON object, every code present, 0 where there were no rows. */
export const jsonEach = (alias, codes, prefix) =>
  `json_build_object(${codes.map((c) => `'${c}', coalesce(${alias}."${prefix}${c}", 0)`).join(', ')})`;

/**
 * A session's channel as Traffic's sources split it (owner decision 2026-10-19): ENTRY_CHANNEL, except a free
 * shopping listing (detail organic_shopping) that it counts as organic_search reads organic_shopping. Recordings'
 * channel filter, its menu and its row label use this, so a Traffic row's link lists exactly the visits that row
 * counted (shoppingSplitCtes below moves the same visits).
 */
export const TRAFFIC_CHANNEL = `case when entry_channel_detail = 'organic_shopping' and (${ENTRY_CHANNEL}) = 'organic_search'
    then 'organic_shopping' else ${ENTRY_CHANNEL} end`;
/**
 * CVL-388 S15a: Traffic › Sources' source of a session — TRAFFIC_CHANNEL with the two AI codes as one (ai_tools) and
 * any code outside these (an old tracker's word) as unknown, "We couldn't tell". organic_shopping is a row only where
 * a site has such visits (the readers drop it at 0). Stored by the source_entry grain (rollup-v389-grains.mjs), read
 * by sources-sql.mjs, so the rollup and raw name a visit's source by the same expression.
 * STORED: a change to TRAFFIC_SOURCE or TRAFFIC_CHANNEL changes what the stored source_entry rows mean, so it needs the
 * session rule's version to move (rollup-write-sql.mjs sessionsV) and a rebuild, or parity reddens on the old days.
 */
export const TRAFFIC_SOURCES = ['paid', 'direct', 'organic_search', 'organic_shopping', 'social', 'campaign', 'ai_tools', 'referral', 'email', 'unknown'];
export const TRAFFIC_SOURCE = `(case when (${TRAFFIC_CHANNEL}) in ('llm_referral', 'ai_referral') then 'ai_tools'
    when (${TRAFFIC_CHANNEL}) in (${TRAFFIC_SOURCES.filter((c) => c !== 'ai_tools' && c !== 'unknown').map((c) => `'${c}'`).join(', ')})
    then (${TRAFFIC_CHANNEL}) else 'unknown' end)`;
/** TRAFFIC_CHANNEL on a joined sessions alias (replay-sql's `s`), so every reader names a visit's source the same way. */
export const trafficChannelOf = (alias) => aliasOf(TRAFFIC_CHANNEL, alias);

/**
 * CVL-388, owner decision 2026-10-19: Traffic's sources show "Free shopping listings" (organic_shopping, CVL-340's
 * detail channel, GA4 "Organic Shopping") as its own row, ONLY when the window has such visits. They are counted out
 * of "Google & other search" (the tag-era organic_search they are stored under), so the totals never move.
 *
 * CTEs `shop` and `ch_split` over a channel table `ch (channel, sessions, conversions, with_click_id)`: `shop` counts
 * the window's visits whose detail channel is organic_shopping AND that `ch` counts as organic_search (ENTRY_CHANNEL),
 * from `sessions` (the visits that started in [from, to), Home's VISIT); `ch_split` is `ch` with them moved.
 * [removed when published: a note that named a real site or a private business detail]
 * it into a V389 session grain if sessions outgrows that.
 */
export const shoppingSplitCtes = (from, to) => `shop as (select count(*)::bigint sessions,
    count(*) filter (where converted)::bigint conversions, count(*) filter (where ${CLICK_SEEN})::bigint with_click_id
  from sessions where workspace_id = $1 and not is_internal and is_visit and not likely_bot
    and started_at >= ${from} and started_at < ${to}
    and entry_channel_detail = 'organic_shopping' and ${ENTRY_CHANNEL} = 'organic_search'),
ch_split as (select channel,
      sessions - case when channel = 'organic_search' then (select sessions from shop) else 0 end sessions,
      conversions - case when channel = 'organic_search' then (select conversions from shop) else 0 end conversions,
      with_click_id - case when channel = 'organic_search' then (select with_click_id from shop) else 0 end with_click_id
    from ch
  union all select 'organic_shopping', sessions, conversions, with_click_id from shop where sessions > 0)`;

/**
 * CVL-484: Home's "came back" line (CVL_CHANNEL_THIS_VISIT). Per day, the visits whose channel was carried forward from
 * an earlier visit, by that earlier channel (the tag-era ladder, as attribution names it); they count as direct above.
 * Counted from `sessions` by both the raw and the rollup summary, so the two agree by construction. `dayOf` is the
 * reader's own day expression and `visit` its visit filter (summary-sql.mjs VISIT), so the line counts the tiles' visits. Off, all three are empty: the summary's text is the old one.
 * ponytail: one scan of the window's sessions per read (like shoppingSplitCtes); fold it into a session grain if
 * sessions outgrows that.
 */
export const cameBackCte = (dayOf, visit, from, to) => (CHANNEL_THIS_VISIT ? `cb as (select ${dayOf('started_at')} d, ${sumEach('cbch', CHANNEL_CODES, 'b_')}
  from (select started_at, ${LADDER} cbch from sessions where workspace_id = $1 and not is_internal and ${visit}
    and entry_inherited and started_at >= ${from} and started_at < ${to}) cbz group by 1),
` : '');
export const CAME_BACK_DAILY = CHANNEL_THIS_VISIT ? `'cameBack', ${jsonEach('cb', CHANNEL_CODES, 'b_')}, ` : '';
export const CAME_BACK_JOIN = CHANNEL_THIS_VISIT ? ' left join cb using (d)' : '';
