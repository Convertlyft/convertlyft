/**
 * CVL-583 v6 — the facts of parts C (what they did, and where results came from) and D (where they struggled).
 */
import { answerRows, at, daysWords, fmt, label, path, type FactBook } from './facts';

const visits = (v: number) => fmt.count(v, 'visit', 'visits');
const people = (v: number) => fmt.count(v, 'person', 'people');
const STEP: Record<string, string> = { visit: 'visits', pageview: 'saw a page', add_to_cart: 'added to cart', checkout_start: 'started checkout',
  payment_info: 'entered payment', purchase: 'bought', sign_up: 'signed up', lead: 'enquired', form_submit: 'sent a form', contact_click: 'tapped to get in touch' };

/** What a visit at a step did, so a step's count says it ("8 visits on Phones added to cart"). */
const DID: Record<string, string> = { visit: 'arrived', pageview: 'saw a page', product_view: 'viewed a product', add_to_cart: 'added to cart', checkout_start: 'started checkout', payment_info: 'entered payment details', purchase: 'bought', sign_up: 'signed up', lead: 'enquired', form_submit: 'sent a form' };

export function partC(b: FactBook): void {
  const { W, B } = b.g.windows; const w = daysWords(W.from, W.to); const p = daysWords(B.from, B.to);
  for (const [label, who, days] of [['funnel_main_w', '', w], ['funnel_main_phones_w', ' on Phones', w], ['funnel_main_computers_w', ' on Computers', w],
    ['funnel_main_phones_b', ' on Phones', p], ['funnel_main_computers_b', ' on Computers', p]] as const) {
    const tag = label.replace('funnel_main', 'main');
    answerRows(b.g, label, 'steps').slice(0, 6).forEach((s, i) => {
      const step = STEP[String(s.event)] ?? String(s.event).replace(/_/g, ' ');
      b.read('c', `${tag}_s${i}`, label, `steps[${i}].visits`, `main funnel step ${i + 1} (${step}${s.page_type ? `, ${String(s.page_type).replace(/_/g, ' ')}` : ''})${who}, ${days}`, 'measured', (v) => `${visits(v)}${who} ${DID[String(s.event)] ?? `at ${step}`}`);
    });
  }
  // The main funnel before, step by step, from the funnel list's own report of the window before.
  const mainId = b.g.answers.funnel_main_w?.funnel?.id;
  const k = answerRows(b.g, 'funnels', 'funnels').findIndex((f) => f.id === mainId);
  if (k >= 0) answerRows(b.g, `funnel_${k}_b`, 'steps').slice(0, 6).forEach((_, i) => b.read('c', `main_b_s${i}`, `funnel_${k}_b`, `steps[${i}].visits`, `main funnel step ${i + 1}, ${p}`, 'measured', visits));
  b.read('c', 'main_most_lost', 'funnel_main_w', 'most_lost.lost', `visits lost at the main funnel’s biggest drop, ${w}`, 'measured', visits);
  for (const [k2, days] of [['w', w], ['b', p]] as const) {
    const L = `checkout_health_${k2}`;
    b.read('c', `cart_presses_${k2}`, L, 'add_to_cart.presses', `presses of Add to cart, ${days}`, 'measured', (v) => fmt.count(v, 'Add to cart press', 'Add to cart presses'));
    b.read('c', `cart_unanswered_${k2}`, L, 'add_to_cart.unanswered', `presses of Add to cart that got no answer, ${days}`, 'measured', (v) => fmt.count(v, 'press', 'presses'));
    b.read('c', `paid_visits_${k2}`, L, 'payment.paid_visits', `visits that sent their payment details, ${days}`, 'measured', visits);
    b.read('c', `paid_no_order_${k2}`, L, 'payment.paid_no_order', `of those, visits with no order, ${days}`, 'measured', visits);
  }
  answerRows(b.g, 'checkout_values_w', 'currencies').slice(0, 1).forEach((c) => {
    b.read('c', 'checkout_currency', 'checkout_values_w', 'currencies[0].currency', 'the shop’s currency', 'measured');
    b.read('c', 'checkouts_w', 'checkout_values_w', 'currencies[0].checkouts', `checkouts started, ${w}`, 'measured', (v) => fmt.count(v, 'checkout', 'checkouts'));
    void c;
  });
  answerRows(b.g, 'page_conversions_w', 'pages').slice(0, 8).forEach((r, i) => {
    b.read('c', `conv${i}_path`, 'page_conversions_w', `pages[${i}].path`, 'a landing page', 'measured');
    b.read('c', `conv${i}_visits`, 'page_conversions_w', path('pages', i, 'sessions'), `visits that started there, ${w}`, 'measured', visits);
    b.read('c', `conv${i}_bought`, 'page_conversions_w', `pages[${i}].purchase_sessions`, `of those, visits that bought, ${w}`, 'measured', visits);
    b.read('c', `conv${i}_goal`, 'page_conversions_w', `pages[${i}].goal_sessions`, `of those, visits that enquired or signed up, ${w}`, 'measured', visits);
  });
  // Pages with fewer results than their kind's rate gives, where at least 3 were expected (the v4 rule, pages.ts).
  const base = answerRows(b.g, 'baselines_w', 'pages');
  base.filter((r) => Number(r.expected) >= 3 && Number(r.converted) < Number(r.expected))
    .sort((x, y) => (Number(y.expected) - Number(y.converted)) - (Number(x.expected) - Number(x.converted))).slice(0, 6).forEach((r) => {
    const i = base.indexOf(r);
    b.read('c', `base${i}_path`, 'baselines_w', `pages[${i}].path`, `a page with fewer results than its kind (${String(r.page_type ?? 'page').replace(/_/g, ' ')})`, 'measured');
    b.read('c', `base${i}_visits`, 'baselines_w', `pages[${i}].visits`, `visits to it, ${w}`, 'measured', visits);
    b.read('c', `base${i}_results`, 'baselines_w', `pages[${i}].converted`, `of those, with a result, ${w}`, 'measured', label.results(b));
    b.read('c', `base${i}_expected`, 'baselines_w', `pages[${i}].expected`, `results expected at its kind’s rate, ${w}`, 'measured', (v) => fmt.n(v, 1));
  });
  b.read('c', 'site_search_w', 'site_search_w', 'totals.searches', `searches made on the site, ${w}`, 'measured', (v) => fmt.count(v, 'search', 'searches'));
  b.read('c', 'site_search_b', 'site_search_b', 'totals.searches', `searches made on the site, ${p}`, 'measured', (v) => fmt.count(v, 'search', 'searches'));
}

/** An error as an owner reads it: "a script error in the Recently Viewed Products code (theme.js)", "an image that did not load (hero.jpg)". */
export function plainError(title: string, where: string): string {
  const base = (u: string) => u.split(/[?#]/)[0]!.split('/').filter(Boolean).at(-1) ?? u;
  if (/^https?:\/\//.test(title)) return /\.(?:jpe?g|png|webp|gif|svg|avif)$/i.test(base(title)) ? `an image that did not load on some visits (${base(title)})` : `a file that did not load on some visits (${base(title)})`;
  if (!/\b\w*Error\b|\bis not\b|Cannot /.test(title)) return 'an error';
  const block = /^([A-Za-z]\w+)[.(\s]/.exec(where)?.[1]; const file = /\(([^)]+)\)/.exec(where)?.[1];
  const words = block && !/^(?:Object|Array|HTMLElement|window|anonymous)$/.test(block) ? ` in the ${block.replace(/([a-z])([A-Z])/g, '$1 $2')} code` : '';
  return words || file ? `a script error${words}${file ? ` (${base(file)})` : ''}` : 'a script error with no file recorded';
}

export function partD(b: FactBook): void {
  const { W, B } = b.g.windows; const w = daysWords(W.from, W.to); const p = daysWords(B.from, B.to);
  for (const kind of ['rage', 'dead'] as const) {
    const what = kind === 'rage' ? 'repeated quick clicks' : 'clicks that did nothing';
    for (const [k, days] of [['w', w], ['b', p]] as const) b.read('d', `${kind}_people_${k}`, `${kind}_${k}`, 'total_people', `people with ${what}, ${days}`, 'measured', people);
    answerRows(b.g, `${kind}_w`, 'targets').slice(0, 5).forEach((t, i) => {
      b.read('d', `${kind}${i}_path`, `${kind}_w`, `targets[${i}].path`, `a page where people made ${what}`, 'measured');
      b.read('d', `${kind}${i}_label`, `${kind}_w`, `targets[${i}].label`, 'what they clicked', 'measured');
      b.read('d', `${kind}${i}_people`, `${kind}_w`, `targets[${i}].people`, `people who did it there, ${w}`, 'measured', people);
    });
  }
  for (const [k, days] of [['w', w], ['b', p]] as const) answerRows(b.g, `form_friction_${k}`, 'forms').slice(0, 4).forEach((f, i) => {
    b.read('d', `form${i}_name_${k}`, `form_friction_${k}`, `forms[${i}].form`, 'a form', 'measured');
    b.read('d', `form${i}_page_${k}`, `form_friction_${k}`, `forms[${i}].path`, 'the page it is on', 'measured');
    b.read('d', `form${i}_started_${k}`, `form_friction_${k}`, `forms[${i}].starts`, `visits that started it, ${days}`, 'measured', visits);
    b.read('d', `form${i}_sent_${k}`, `form_friction_${k}`, `forms[${i}].submits`, `of those, visits that sent it, ${days}`, 'measured', visits);
  });
  answerRows(b.g, 'issues_w', 'issues').slice(0, 5).forEach((g, i) => {
    b.read('d', `err${i}_title`, 'issues_w', `issues[${i}].title`, 'the raw error message: for a developer’s fix step only', 'measured');
    // The same error named plainly for the owner; the raw message and file stay in the developer's fix.
    const named = b.read('d', `err${i}_name`, 'issues_w', `issues[${i}].title`, 'the error, named plainly for the owner', 'measured');
    if (named) {
      // Two errors that would read the same are told apart: "a script error with no file recorded (a second one)".
      const name = plainError(String(named.value), String(at(b.g.answers[`issue_detail_${i}`], 'issue.culprit') ?? ''));
      const same = [...Array(i).keys()].filter((j) => b.get(`err${j}_name`)?.display.startsWith(name)).length;
      named.display = same ? `${name} (${['a second', 'a third', 'a fourth', 'a fifth'][same - 1] ?? 'another'} one)` : name;
    }
    b.read('d', `err${i}_owner`, 'issues_w', `issues[${i}].owner`, 'whose code it is', 'measured');
    b.read('d', `err${i}_people`, 'issues_w', `issues[${i}].people`, `people who hit it, ${w}`, 'measured', people);
    b.read('d', `err${i}_visits`, 'issues_w', `issues[${i}].visits`, `visits that hit it, ${w}`, 'measured', visits);
    if (i < 3) b.read('d', `err${i}_where`, `issue_detail_${i}`, 'issue.culprit', 'where the error is raised', 'measured');
  });
  answerRows(b.g, 'speed_w', 'pages').slice(0, 8).forEach((s, i) => {
    b.read('d', `speed${i}_path`, 'speed_w', `pages[${i}].path`, 'a page timed in visitors’ browsers', 'measured');
    b.read('d', `speed${i}_samples`, 'speed_w', `pages[${i}].samples`, `page loads timed, ${w}`, 'measured', (v) => fmt.count(v, 'load', 'loads'));
    b.read('d', `speed${i}_lcp`, 'speed_w', `pages[${i}].lcp_p75_ms`, 'largest content shown (75th percentile)', 'measured', (v) => `main content in ${fmt.ms(v)}`);
    b.read('d', `speed${i}_inp`, 'speed_w', `pages[${i}].inp_p75_ms`, 'reply to a tap or click (75th percentile)', 'measured', (v) => `taps answered in ${fmt.ms(v)}`);
  });
  answerRows(b.g, 'attention_w', 'pages').slice(0, 6).forEach((a, i) => {
    b.read('d', `att${i}_path`, 'attention_w', `pages[${i}].path`, 'a page read on screen', 'measured');
    b.read('d', `att${i}_views`, 'attention_w', `pages[${i}].views`, `views, ${w}`, 'measured', (v) => fmt.count(v, 'view', 'views'));
    b.read('d', `att${i}_scroll`, 'attention_w', `pages[${i}].scroll_depth_median`, 'median depth scrolled', 'measured', (v) => `scrolled ${fmt.pct(v > 1 ? v / 100 : v, 0)} of the page (median)`);
    b.read('d', `att${i}_scroll_n`, 'attention_w', `pages[${i}].scroll_samples`, 'views that sent a scroll reading', 'measured', (v) => fmt.count(v, 'view', 'views'));
  });
  for (const [label, name] of [['moment_rage_0', 'the top repeated-click spot'], ['moment_dead_0', 'the top did-nothing click'], ['moment_error_0', 'the top error']] as const) {
    const steps = answerRows(b.g, label, 'timeline').slice(0, 6).map((s) => `${s.kind}${s.label ? ` "${s.label}"` : ''}${s.path ? ` on ${s.path}` : ''}`).join(', then ');
    if (steps) b.facts.set(`${label}_story`, { id: `${label}_story`, part: 'd', display: steps, value: steps, meaning: `what one recorded visit shows around ${name}`, cls: 'measured', src: { label, path: '' }, how: 'the recorded visit’s timeline, in order' });
  }
}
