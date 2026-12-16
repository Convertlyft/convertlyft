/**
 * CVL-583 v6 — the skills' own checks, run in code before the writer sees anything, so a cheap model starts from the
 * right reading instead of guessing it. Each signal is a fact (`sig_*`) whose meaning carries the rule that raised it,
 * with the facts it rests on; the writer builds its items from the signals first.
 *  - writing-site-reviews §0 / measuring-with-analytics: clean the base before judging any rate. A segment with many
 *    visits, almost all first visits, almost no engaged time and no results likely cannot buy; the headline rates are
 *    given with and without it.
 *  - optimizing-conversions: payment details sent with no order; Add to cart presses that got no answer.
 *  - fixing-production-errors: an error in the site's own code that people hit.
 *  - improving-search-rankings: pages Google shows often but few click; searches close to the top.
 *  - improving-page-speed: pages slower than the Core Web Vitals "good" line, on enough loads.
 *  - finding-ux-friction: a form people start and do not send.
 */
import { answerRows, fmt, type FactBook, type Part } from './facts';

/** The thresholds, each from its skill (the numbers are the skills', not ours). */
export const RULES = {
  notShoppers: { minVisits: 200, minNew: 0.9, maxEngagedMs: 3_000 },
  /** A surge: at least this many visits, this many times the days before, almost all first visits, no results. */
  surge: { minVisits: 500, times: 3, minNew: 0.95 },
  lowCtr: { minShown: 100, maxCtr: 0.02 },
  nearTop: { minPos: 4, maxPos: 20, minShown: 20 },
  speed: { lcpMs: 2_500, inpMs: 200, minLoads: 30 },
  forms: { minStarts: 10 },
} as const;

const sig = (b: FactBook, part: Part, id: string, display: string, meaning: string, from: string[]) => {
  b.facts.set(id, { id, part, display, value: display, meaning, cls: 'measured', from, how: meaning });
};

export function signals(b: FactBook): void {
  // 1. Visits that likely cannot buy: by device and by source.
  const groups: string[] = [];
  for (const [label, kind] of [['traffic_device_w', 'device'], ['traffic_source_w', 'source']] as const) {
    const before = new Map(answerRows(b.g, label.replace(/_w$/, '_b'), 'rows').map((x) => [String(x.key), Number(x.visits)]));
    answerRows(b.g, label, 'rows').forEach((r) => {
      const key = String(r.key);
      const ids = kind === 'device' ? [`device_${key}_visits_w`, `device_${key}_new_w`, `device_${key}_engaged_w`, `device_${key}_results_w`] : [`src_${key}_visits_w`, `src_${key}_new_w`, `src_${key}_engaged_w`, `src_${key}_results_w`];
      if (!ids.every((id) => b.get(id))) return;
      const R = RULES.notShoppers; const S = RULES.surge;
      const quiet = Number(r.visits) >= R.minVisits && Number(r.new_share) >= R.minNew && Number(r.engaged_ms_median ?? Infinity) <= R.maxEngagedMs;
      const surge = Number(r.visits) >= S.minVisits && Number(r.visits) >= S.times * (before.get(key) ?? 0) && Number(r.new_share) >= S.minNew;
      if ((quiet || surge) && Number(r.converted) <= Math.max(1, Number(r.visits) / 1000)) {
        const id = `sig_not_shoppers_${kind}_${key}`; groups.push(id);
        sig(b, 'a', id, b.get(ids[0]!)!.display,
          `JUDGE WITHOUT THEM (writing-site-reviews §0): ${b.get(ids[0]!)!.display}, ${b.get(ids[1]!)!.display}, ${b.get(ids[2]!)!.display}, ${b.get(ids[3]!)!.display}. Likely not shoppers (bots, monitors or prefetch): name the group and judge every rate without it. Its step is to learn who sends it (watch a few recordings of these visits, see their countries), never a page change, a broken button, or a server or firewall change the facts do not show`, ids);
      }
    });
  }
  // The headline with and without the computer visits when they are the group (the funnel by device is read).
  if (groups.some((g) => /device_desktop/.test(g))) b.derive('a', 'sig_rate_phones', ['device_phone_results_w', 'device_phone_visits_w'], 'visits with a result ÷ visits, Phones', (a, v) => (v ? a / v : null), (v) => `${fmt.pct(v, 2)} of visits on Phones with ${/^[aeiou]/.test(b.result) ? 'an' : 'a'} ${b.result}`, 'share of visits on Phones that ended in a result (the headline rate without the computer visits)');
  const all = b.get('main_w_s0'); const phones = b.get('main_phones_w_s0'); const comp = b.get('main_computers_w_s0');
  if (groups.some((g) => /device_desktop/.test(g)) && all && phones && comp) {
    // The add-to-cart step by its event, not its place in the funnel.
    const cart = answerRows(b.g, 'funnel_main_w', 'steps').findIndex((x) => x.event === 'add_to_cart');
    if (cart > 0 && b.get(`main_w_s${cart}`) && b.get(`main_phones_w_s${cart}`)) {
      b.derive('a', 'sig_cart_rate_all', [`main_w_s${cart}`, 'main_w_s0'], 'visits that added to cart ÷ visits, all devices', (a, v) => (v ? a / v : null), (v) => `${fmt.pct(v, 2)} of visits added to cart`, 'share of visits that added to cart, all devices');
      b.derive('a', 'sig_cart_rate_phones', [`main_phones_w_s${cart}`, 'main_phones_w_s0'], 'visits that added to cart ÷ visits, Phones', (a, v) => (v ? a / v : null), (v) => `${fmt.pct(v, 2)} of visits on Phones added to cart`, 'the same share on Phones only (the base without the computer visits)');
    }
  }
  // 2. The way to buy.
  const paid = b.get('paid_visits_w'); const lost = b.get('paid_no_order_w');
  if (paid && lost && Number(lost.value) > 0) sig(b, 'c', 'sig_payment_lost', `${fmt.n(Number(lost.value))} of ${paid.display} that entered payment details but placed no order`, 'a loss at the last step: check the shop’s abandoned checkouts and declined payments before anything else on the way to buy', ['paid_visits_w', 'paid_no_order_w']);
  const presses = b.get('cart_presses_w'); const dead = b.get('cart_unanswered_w');
  if (presses && dead && Number(dead.value) >= 2 && Number(presses.value) >= 10) sig(b, 'c', 'sig_cart_unanswered', `${fmt.n(Number(dead.value))} of ${presses.display} with no answer`, 'Add to cart pressed and nothing added: a repair, measured', ['cart_presses_w', 'cart_unanswered_w']);
  // 3. Errors in the site's own code that people hit.
  answerRows(b.g, 'issues_w', 'issues').slice(0, 5).forEach((g, i) => {
    // A file that failed to load with no HTTP status is mostly the visitor's connection (CVL-620, owner 30 Oct): not a repair.
    if (g.kind === 'resource' && !(Number(g.http_status) >= 400)) return;
    if (g.owner === 'site' || g.owner === 'yours' || g.owner_source === 'site') {
      const ppl = b.get(`err${i}_people`); const name = b.get(`err${i}_name`);
      if (ppl && name && Number(ppl.value) >= 2) sig(b, 'd', `sig_error_own_${i}`, `${name.display}, hit by ${ppl.display}`, 'an error in the site’s own code that people hit: a repair for the developer, at the location given', [`err${i}_name`, `err${i}_people`]);
    }
  });
  // 4. Search: shown often, rarely clicked; close to the top.
  answerRows(b.g, 'gsc_pages_w', 'rows').slice(0, 10).forEach((r, i) => {
    const shown = Number(r.impressions); const ctr = shown ? Number(r.clicks) / shown : 0;
    if (shown >= RULES.lowCtr.minShown && ctr < RULES.lowCtr.maxCtr) sig(b, 'e', `sig_low_ctr_${i}`, `${b.get(`gp${i}`)?.display}: ${b.get(`gp${i}_clicks`)?.display} from ${b.get(`gp${i}_shown`)?.display}`, 'shown often, rarely clicked (under 2% of times shown): rewrite the title and description to the searches it is shown for', [`gp${i}`, `gp${i}_clicks`, `gp${i}_shown`]);
  });
  answerRows(b.g, 'gsc_queries_w', 'rows').slice(0, 10).forEach((r, i) => {
    const pos = Number(r.position);
    if (pos >= RULES.nearTop.minPos && pos <= RULES.nearTop.maxPos && Number(r.impressions) >= RULES.nearTop.minShown) sig(b, 'e', `sig_near_top_${i}`, `${b.get(`q${i}`)?.display} at ${b.get(`q${i}_pos`)?.display}`, 'close to the top of Google (positions 4 to 20): one page made the clear answer could win it', [`q${i}`, `q${i}_pos`]);
  });
  // 5. Speed and forms.
  answerRows(b.g, 'speed_w', 'pages').slice(0, 8).forEach((s, i) => {
    if (Number(s.samples) >= RULES.speed.minLoads && (Number(s.lcp_p75_ms) > RULES.speed.lcpMs || Number(s.inp_p75_ms) > RULES.speed.inpMs)) sig(b, 'd', `sig_slow_${i}`, `${b.get(`speed${i}_path`)?.display}`, 'slower than the "good" line for real visitors (largest content over 2.5 s or a reply over 200 ms, 75th percentile)', [`speed${i}_path`, `speed${i}_lcp`, `speed${i}_inp`]);
  });
  answerRows(b.g, 'form_friction_w', 'forms').slice(0, 4).forEach((f, i) => {
    if (Number(f.starts) >= RULES.forms.minStarts && Number(f.submits) < Number(f.starts) / 2) sig(b, 'd', `sig_form_${i}`, `${b.get(`form${i}_name_w`)?.display}`, 'a form more people start than send', [`form${i}_started_w`, `form${i}_sent_w`]);
  });
}

/** The signals, for the writer: first in every part's table. */
export const signalIds = (b: FactBook): string[] => [...b.facts.keys()].filter((id) => id.startsWith('sig_'));
