/**
 * CVL-770 speed cut #2 (Orch GO, 7 Nov): THE READS A QUESTION'S SHAPE ALWAYS STARTS WITH. The worker reads them before
 * the first model call, beside cvl_recall (ask-loop-worker.ts), so the model usually answers on its first call instead
 * of spending a round reading first. Not answer mode: the model may still read on.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * cvl_sessions_summary or cvl_kpi for "how is the site doing" (39), install_verify + issues + to-dos + watch for "what
 * should I fix first" (13), the three friction reads for "where do people get stuck" (7), cvl_paths for exit pages (3),
 * and funnels plus the named pages for "create a funnel" (4). The arguments are the ones the model used most: the
 * tool's defaults; this week or today when the question says so; a page type when the question names one.
 *
 * ponytail: word lists, as needsAttention; widen them from what owners ask. Each turn's first step names the shape it
 * matched (its trail's `prefetch`), so the hit rate and the rounds saved can be counted.
 */
export type Read = readonly [string, Record<string, unknown>];

/** At most this many shape reads beside recall, whatever the overlap (Orch condition 3). */
export const SHAPE_READ_CAP = 5;

/** One area, read its own way: "what should we fix first" about SEO or a funnel is not the general fix-first set. */
const ONE_AREA = /\b(seo|search|google|rank\w*|keywords?|speed|slow|funnels?|checkout|forms?|pages?|traffic|sign-?ups?|sales|revenue)\b/i;

const window = (q: string, today: string): Record<string, unknown> => {
  if (/\btoday\b/i.test(q)) return { from: today, to: today };
  if (/\bthis week\b/i.test(q)) {
    const t = new Date(`${today}T00:00:00Z`);
    const monday = new Date(t.getTime() - ((t.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
    return { from: monday, to: today };
  }
  return {};
};

const PAGE_TYPES: ReadonlyArray<readonly [RegExp, string]> = [[/\bpricing\b/i, 'pricing'], [/\bsign-?ups?\b|\bregist\w*/i, 'signup'], [/\bcheckout\b/i, 'checkout']];

const SHAPES: ReadonlyArray<{ name: string; match: (q: string) => boolean; reads: (q: string, today: string) => Read[] }> = [
  {
    name: 'overview',
    match: (q) => /\bhow (is|are|was|were) (the |our |my )?(site|website|shop|store|traffic|we)\b|\bwhere .*\b(visitors?|traffic|visits) .*\bcome from\b|\b(phone|mobile) (vs\.?|or|versus) (computer|desktop)\b|\b(which|what) devices?\b|\b(visits|visitors|traffic|people) by device\b/i.test(q),
    reads: (q, today) => [['cvl_kpi', window(q, today)], ['cvl_sessions_summary', window(q, today)]],
  },
  {
    name: 'fix_first',
    match: (q) => /\bwhat should (i|we) (fix|do|work on)\b|\bfix first\b/i.test(q) && !ONE_AREA.test(q),
    reads: () => [['cvl_install_verify', {}], ['cvl_issues_list', {}], ['cvl_todos_list', {}], ['cvl_watch', {}]],
  },
  {
    name: 'stuck',
    match: (q) => /\b(stuck|struggl\w*|frustrat\w*|friction|rage|dead clicks?|confus\w*|give up|gave up)\b/i.test(q),
    reads: () => [['cvl_dead_clicks', {}], ['cvl_form_friction', {}], ['cvl_rage_clicks', {}]],
  },
  {
    name: 'exits',
    match: (q) => /\b(leave|leaving|exit\w*|drop(ping)? off|bounce\w*)\b/i.test(q) && /\bpages?\b/i.test(q),
    reads: () => [['cvl_paths', {}]],
  },
  {
    name: 'funnel_create',
    match: (q) => /\b(create|make|build|set up|add)\b.*\bfunnel\b/i.test(q),
    reads: (q) => {
      const types = PAGE_TYPES.filter(([re]) => re.test(q)).map(([, t]) => t);
      return [['cvl_funnels_list', {}], ...(types.length ? types.map((type): Read => ['cvl_site_pages', { type }]) : [['cvl_site_pages', {}] as Read])];
    },
  },
];

/** The shapes a question matches, in order, and the union of their reads, each once, at most SHAPE_READ_CAP. */
export function shapeReads(question: string, today: string): { shapes: string[]; reads: Read[] } {
  const matched = SHAPES.filter((s) => s.match(question));
  const seen = new Set<string>();
  const reads: Read[] = [];
  for (const s of matched) {
    for (const r of s.reads(question, today)) {
      const key = `${r[0]}:${JSON.stringify(r[1])}`;
      if (seen.has(key) || reads.length >= SHAPE_READ_CAP) continue;
      seen.add(key);
      reads.push(r);
    }
  }
  return { shapes: matched.map((s) => s.name), reads };
}
