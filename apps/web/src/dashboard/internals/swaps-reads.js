// What the Swaps room reads from OTHER answers (app audit 2026-09-30,
// 05-grow/swaps). Pure: pinned by apps/web/tests/swaps-reads.test.ts.
//
//   the site check   GET /connect/install/detect — one GET of the homepage.
//                    `swap_ready` says whether the line it carries can show a
//                    swap, and hands back that line with the two changes
//   the visit share  GET /analytics — what share of recent visits a rule would
//                    have matched. HISTORY, NEVER REACH: the tag reports no
//                    exposure for a swap, so nothing here says who saw one
//   the page picker  GET /summary — the most-visited pages, with their dates
//   the headline     GET /connect/content/pages — what the crawl read as h1
//
// THE SITE CHECK NEVER NAMES ANOTHER WORKSPACE OR PRINTS ITS KEY. The key on a
// homepage may belong to someone else; "belongs to another workspace" is the
// whole of what the room says about it.
import { dayLabel, full, stamp } from './swaps-logic';
import { optionLabel } from './swaps-draft';
import { isRealTagKey } from '../../../../../packages/db/src/tag-key';

/* ------------------------------------------------------------------------- *
 * The site check
 * ------------------------------------------------------------------------- */

/** `res` is `{ status, body }` from connectCall, or null while it is out. */
export function readSiteCheck(res) {
  if (!res) return { state: 'loading' };
  const body = res.status === 200 ? res.body : null;
  if (!body) return { state: 'unread' };
  const checkedAt = body.checked_at ?? null;
  if (body.fault === 'no_site_url') return { state: 'no_address', checkedAt };
  if (body.fault || !body.report) return { state: 'unread', checkedAt };
  const hosted = (body.report.stacks ?? []).find((s) => s.kind === 'hosted' && s.placement);
  const placement = hosted ? { name: hosted.name, placement: hosted.placement } : null;
  const tag = body.report.tag ?? { state: 'absent' };
  if (tag.state !== 'present') return { state: 'missing', checkedAt, placement };
  // A server from before this field cannot say; the room then claims nothing.
  if (!('swap_ready' in body)) return { state: 'unknown' };
  const ready = body.swap_ready ?? { keyed: false, deferred: false, line: null };
  const keyed = ready.keyed === true;
  const deferred = ready.deferred === true;
  // CVL-500: "another workspace's tag" only with a real key on it (tag-key.ts); no key, or one cut short, claims nothing.
  if (!tag.matchesWorkspace && !isRealTagKey(tag.key)) return { state: 'unknown' };
  if (!tag.matchesWorkspace) return { state: 'other', keyed, deferred, checkedAt };
  if (keyed && !deferred) return { state: 'ok', checkedAt };
  const line = typeof ready.line === 'string' ? ready.line : null;
  return {
    state: 'older',
    keyed,
    deferred,
    inCode: tag.how === 'referenced' || line === null,
    line,
    keeps: { heatmap: Boolean(line?.includes('data-cvl-heatmap')), replay: Boolean(line?.includes('data-cvl-replay')) },
    placement,
    checkedAt,
  };
}

/** true: the homepage loads this workspace's line, keyed and first. false: it
 *  cannot show swaps. null: not known (loading, unreadable, or not said). */
export function siteOk(check) {
  if (check?.state === 'ok') return true;
  if (['older', 'other', 'missing', 'no_address'].includes(check?.state)) return false;
  return null;
}

const plural = (n, one, many) => (n === 1 ? one : many);

/**
 * The card's words. `tone`: 'warn' (amber icon and title), 'neutral' (a plain
 * line), 'ok' (a line in the list's caption). `actions` name the buttons:
 * copy · recheck · settings. `compact` is the one-line form used when the page
 * leads with something else (paused, or a long list).
 *
 * @param {{ state: string } & Record<string, any>} check
 * @param {{ host: string, rows?: number, snippet?: string | null }} where
 */
export function siteCheckCopy(check, { host, rows = 0, snippet = null }) {
  const when = check?.checkedAt ? stamp(check.checkedAt) : '';
  const st = check?.state;
  if (st === 'ok') {
    return { tone: 'ok', title: `Your homepage carries the line changes need (checked ${when}).`, paras: [], line: null, lineNote: null, actions: ['recheck'] };
  }
  if (st === 'unread') {
    return { tone: 'neutral', title: `We could not read ${host} just now, so we cannot say whether changes can show there.`, paras: [], line: null, lineNote: null, actions: ['recheck'] };
  }
  if (st === 'no_address') {
    return {
      tone: 'warn',
      title: 'Changes need your site’s address',
      compact: 'Changes need your site’s address.',
      paras: ['This workspace has no site address yet, so we cannot read its homepage or say whether changes can show there. Add it in Settings.'],
      line: null,
      lineNote: null,
      actions: ['settings'],
    };
  }
  if (st === 'other') {
    const nobody = rows === 0
      ? `Nobody on ${host} would see a swap saved here.`
      : `Nobody on ${host} sees ${plural(rows, 'the swap', 'the swaps')} below.`;
    const older = check.keyed ? '' : ' It is also the older line, which shows no changes at all because its address has no site key.';
    const waits = check.deferred ? ' It also waits for the page to finish loading.' : '';
    const fixes = (check.keyed ? 0 : 1) + (check.deferred ? 1 : 0);
    const there = fixes
      ? `make the swap there; that workspace will show you the ${fixes === 2 ? 'two changes' : 'one change'} its line needs.`
      : 'make the swap there.';
    return {
      tone: 'warn',
      title: `Changes saved here cannot reach ${host}`,
      compact: `Changes saved here cannot reach ${host}.`,
      more: 'Show why',
      paras: [
        `We read ${host} on ${when}. Its Convertlyft tag belongs to another workspace, so it could never show these changes.${older}${waits} ${nobody}`,
        `If ${host} belongs to another of your workspaces, ${there} If this workspace is for a different site, change its address in Settings.`,
      ],
      line: null,
      lineNote: null,
      actions: ['settings', 'recheck'],
    };
  }
  if (st === 'missing') {
    const where = check.placement ? `On ${check.placement.name} it goes in ${check.placement.placement}` : null;
    return {
      tone: 'warn',
      title: `Changes cannot show on ${host} yet`,
      compact: `Changes cannot show on ${host} yet: we found no Convertlyft tag on its homepage.`,
      more: 'Show what to add',
      paras: [`We read ${host} on ${when} and found no Convertlyft tag on its homepage. Changes need the line below on every page.`],
      line: snippet,
      lineNote: snippet ? where : null,
      actions: snippet ? ['copy', 'recheck'] : ['recheck'],
    };
  }
  if (st === 'older') {
    const why = [!check.keyed && 'its address has no site key', check.deferred && 'it waits for the page to finish loading'].filter(Boolean).join(', and ');
    const lead = `We read ${host} on ${when}. Your tag is there and it is yours, but it is the older line: ${why}. Changes need a line that loads first, so they can change the words before anyone reads them. The page waits for that line on every visit.`;
    const base = { tone: 'warn', title: `Changes cannot show on ${host} yet`, compact: `Changes cannot show on ${host} yet: its tag is the older line.`, more: 'Show what to change' };
    if (check.inCode) {
      const asks = [!check.keyed && 'the site key in its address', check.deferred && 'loaded before the page rather than after it'].filter(Boolean).join(', and ');
      return {
        ...base,
        paras: [lead, `Your site adds this line from its own code, not as a pasted line, so whoever built the site makes the change: ${asks}.`],
        line: null,
        lineNote: null,
        actions: ['recheck'],
      };
    }
    const changes = [!check.keyed && 'the site key added to its address', check.deferred && 'the part that makes it wait for the page taken out'].filter(Boolean);
    const keeps = check.keeps?.heatmap && check.keeps?.replay
      ? ', so heatmaps and replays keep running'
      : check.keeps?.heatmap ? ', so heatmaps keep running' : check.keeps?.replay ? ', so replays keep running' : '';
    const where = check.placement ? ` On ${check.placement.name} it goes in ${check.placement.placement}` : '';
    return {
      ...base,
      paras: [lead],
      line: check.line,
      lineNote: `This is your current line with ${changes.length === 2 ? 'two changes' : 'one change'}: ${changes.join(', and ')}. Everything else in it stays${keeps}.${where} Put it where the old line is, and remove the old one.`,
      actions: ['copy', 'recheck'],
    };
  }
  return null;
}

/* ------------------------------------------------------------------------- *
 * The share of recent visits a rule would have matched
 * ------------------------------------------------------------------------- */

const isoDay = (d) => d.toISOString().slice(0, 10);

/** The 28 days that ended yesterday (UTC). */
export function sizingWindow(now = new Date()) {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const from = new Date(to.getTime() - 27 * 86_400_000);
  return { from: isoDay(from), to: isoDay(to) };
}

function pctWords(ratio, digits) {
  const p = ratio * 100;
  if (p > 0 && p < 10 ** -digits) return `<${(10 ** -digits).toFixed(digits)}%`;
  return p === 0 ? '0%' : `${p.toFixed(digits)}%`;
}

const note = (text) => ({ kind: 'note', text });

/**
 * One line under the rules. Sized only where the counts are whole: channels
 * and click identifiers come complete from /analytics; its campaign tags are
 * the top ten only, so a sum over them would undercount without saying so.
 */
export function sizeRule(draft, analytics, window) {
  if (draft?.who !== 'some') return null;
  const rules = draft.audience ?? [];
  if (rules.length === 0) return note('Add a rule to say who sees it.');
  if (rules.length > 1) return note('We cannot size a mix of rules yet.');
  const { t, op, v } = rules[0];
  if (t === 'device') {
    return note('We cannot size this one: Analytics counts the device, and this rule checks the width of the window.');
  }
  const sizable = (t === 'channel' && (op === 'is' || op === 'is_not')) || (t === 'ad_click' && op === 'is');
  if (!sizable) return note('We cannot size this rule from your data yet.');
  if (!v) return note('Choose a value to see how many recent visits it would have matched.');
  const total = Number(analytics?.sessions ?? 0);
  const dates = `from ${dayLabel(window.from)} to ${dayLabel(window.to)}`;
  if (total === 0) return note(`There were no visits ${dates}, so there is nothing to size this rule against.`);
  const channels = analytics?.channels ?? [];
  let n;
  let verb;
  if (t === 'channel') {
    const hit = Number(channels.find((c) => c.channel === v)?.sessions ?? 0);
    n = op === 'is' ? hit : total - hit;
    verb = `${op === 'is' ? 'came' : 'did not come'} from ${optionLabel('channel', v)}`;
  } else {
    const clicks = channels.reduce((sum, c) => sum + Number(c.withClickId ?? 0), 0);
    n = v === 'yes' ? clicks : total - clicks;
    verb = v === 'yes' ? 'arrived from an ad click' : 'did not arrive from an ad click';
  }
  return {
    kind: 'share',
    text: `${full(n)} of ${full(total)} visits ${dates} ${verb} (${pctWords(n / total, 1)}).`,
    title: `${full(n)} of ${full(total)} visits (${pctWords(n / total, 2)})`,
  };
}

/* ------------------------------------------------------------------------- *
 * The page picker and the headline
 * ------------------------------------------------------------------------- */

/** The five most-visited pages, and the dates their people were counted over. */
export function topPages(summary, n = 5) {
  const pages = summary?.pages;
  if (!Array.isArray(pages)) return null;
  const top = [...pages]
    .filter((p) => typeof p?.path === 'string')
    .sort((a, b) => Number(b.visitors ?? 0) - Number(a.visitors ?? 0) || a.path.localeCompare(b.path))
    .slice(0, n)
    .map((p) => ({ path: p.path, visitors: Number(p.visitors ?? 0) }));
  const w = summary.window ?? {};
  const dates = w.from && w.to ? `People from ${dayLabel(w.from)} to ${dayLabel(w.to)}. ` : '';
  return { pages: top, caption: `${dates}You can also type any path on your site.` };
}

const ENTITIES = { '&amp;': '&', '&quot;': '"', '&#39;': '’', '&#x27;': '’', '&lt;': '<', '&gt;': '>', '&nbsp;': ' ' };
const decode = (s) => String(s).replace(/&(?:amp|quot|#39|#x27|lt|gt|nbsp);/g, (m) => ENTITIES[m]);

/** What the crawl read as the page's main headline, and when — or null. */
export function headlineFor(content, path) {
  const hit = (content?.pages ?? []).find((p) => p?.path === path && p.h1);
  if (!hit) return null;
  return { h1: decode(hit.h1), crawled: dayLabel(content?.crawl?.started_at) };
}
