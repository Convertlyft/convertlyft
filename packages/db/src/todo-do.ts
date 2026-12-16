/**
 * THE CHANGE AND THE CHECK FOR A TO-DO THAT IS NOT A FINDING (CVL-388 name-the-fix, owner rule 2026-10-20).
 *
 * An error, the one error to-do and a live alert carry no insight, so their Do lived only in the dashboard
 * (todoView.js) — over the MCP they had none (finding: null), and most said "watch a few visits" or "open the page
 * yourself". Here, once, for every door: the change names what to fix from what the to-do already carries (the page,
 * the element, the error and its file, the usual load time), and the check names the metric and the window that
 * prove it. Never "watch", "investigate" or "check whether": the evidence sits beside it, not in it.
 */

import { LEAVES, checkLine, type Prediction } from './insight/check-line';
import { RESULTS, type ResultWords } from './owner-words';
import { formNamed } from './watch-rules';
import type { SampleElement } from './element-crop';

/** change is null only for a finding with no Do line of its own (a crawl problem: Site audit's how-to-fix says it). */
export interface TodoDo { change: string | null; check: string }

interface DoInput {
  problem_key: string;
  title: string | null;
  finding?: { rule_id?: string | null; subject?: string | null; fix?: string | null; contract?: { do?: string | null } | null; prediction?: Prediction | null;
    evidence?: Array<{ name: string; value: unknown }> | null } | null;
  error?: { message: string; culprit: string | null; count: number } | null;
  errors?: Array<{ message: string; culprit: string | null; count: number }>;
  /** CVL-392: the element a rage or dead-click to-do is opened with (todoDetail); absent everywhere else. */
  element?: SampleElement | null;
}

/** A rage or dead-cta finding's clicked words (its evidence), or null when it has none. */
export function clickedOf(finding: DoInput['finding']): string | null {
  const v = finding?.evidence?.find((e) => e.name === 'What was clicked')?.value;
  return typeof v === 'string' && v.trim() && v !== '—' ? v : null;
}

// CVL-392: an element is named only by a plain word for its tag and a plain id or class. Every value comes from an
// ingested event, so anything else (spaces, quotes, markup, a build's generated class) never reaches the sentence.
const TAG_WORDS: Record<string, string> = {
  img: 'image', picture: 'image', svg: 'icon', button: 'button', a: 'link', input: 'field', select: 'dropdown',
  label: 'label', video: 'video', li: 'list item', h1: 'heading', h2: 'heading', h3: 'heading', h4: 'heading', p: 'paragraph',
};
const PLAIN = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
/** css-1x2y3z, sc-abc123, jsx-4471, a8f3k2: a build makes these, so they name nothing. (The tracker's picker drops any
 *  6+ letter word too; a name keeps "gallery".) */
const GENERATED = /^(css|sc|jsx|emotion|svelte|astro|_)-|\d{3,}|^(?=.*\d)(?=.*[a-z])[a-z0-9]{6,}$/i;
const plain = (v: string | null) => (v && PLAIN.test(v) && !GENERATED.test(v) ? v : null);
export function elementName(e: SampleElement | null | undefined): string | null {
  if (!e) return null;
  const word = TAG_WORDS[String(e.tag ?? '').toLowerCase()] ?? null;
  const id = plain(e.id);
  const cls = id ? null : plain(e.class0);
  const by = id ? ` with id “${id}”` : cls ? ` with class “${cls}”` : '';
  return word || by ? `the ${word ?? 'element'}${by}` : null;
}
const rageNamed = (page: string, name: string) =>
  `The latest repeated clicks on ${page} were on ${name}. Make it respond on the first click: a real button or link that does what it looks like it does.`;

/** A rage or dead-cta finding's Do, said from its element; null keeps the finding's own line. A counted dead click
 *  never has a real address (deadClickAnsweredSql; the tag stores "#" as the page's own address, so only a script link
 *  is left), and the rule's guard holds: never call the control broken. */
function elementDo(t: DoInput): string | null {
  const rule = t.finding?.rule_id;
  const page = t.finding?.subject;
  if (!t.element || !page) return null;
  const clicked = clickedOf(t.finding);
  if (rule === 'friction.rage') {
    const name = clicked ? null : elementName(t.element);
    return name ? rageNamed(page, name) : null;
  }
  if (rule !== 'friction.dead-cta' || !clicked) return null;
  const href = t.element.href;
  if (!href) return `“${clicked}” on ${page} has no link, so we can’t tell whether a tap reached you. If it should call you or open WhatsApp, make it a real phone or WhatsApp link; if it only looks clickable, stop it looking that way.`;
  if (/^javascript:/i.test(href)) return `“${clicked}” on ${page} runs a script instead of linking anywhere, so we can’t tell whether a tap reached you. Make it a phone or WhatsApp link, or point it at your contact page.`;
  return null;
}

const times = (n: number): string => (n === 1 ? 'once' : `${Math.round(n).toLocaleString('en-US')} times`);
/** The file an error happens in, from its culprit ("Ve (https://cdn…/theme.min.js?v=12)" → theme.min.js). */
export function errorFile(culprit: string | null | undefined): string | null {
  const m = /([A-Za-z0-9_.-]+\.(?:m?js|ts|jsx|tsx))(?:[?#:)]|$)/.exec(String(culprit ?? ''));
  return m ? m[1]! : null;
}
const errorFix = (e: { message: string; culprit: string | null; count: number }): string => {
  const file = errorFile(e.culprit);
  return `Fix “${e.message}”${file ? ` in ${file}` : ' in your site’s code'} (${times(e.count)}): send it, with the page it happens on, to whoever builds your site.`;
};
/** "it usually takes 2.5s" in a slow-page alert's own sentence. */
const usualTime = (title: string | null): string | null => /usually takes ([\d.]+\s?s)\b/.exec(String(title ?? ''))?.[1] ?? null;
const quoted = (el: string | undefined): string | null => (el && el !== 'an element' ? `“${el}”` : null);

/** How an error closes (error-quiet-close.ts): never on days alone — only once its pages had enough loads since it was
 *  last seen that it would have shown up again. Said as it is, so the check we promise is the check we run. */
export const ERROR_CHECK = 'We check: it stays gone across enough visits to the pages it happened on to be sure. On a busy page that is about a week; on a quiet one it takes longer.';
/** How a live alert closes: the sweep runs every few minutes and clears it the first time its rule no longer fires —
 *  to Fixed only if the owner pressed "I fixed it" (todos.ts syncTodos); otherwise it leaves the list. */
const live = (when: string): string => `We check every few minutes: ${when}, this leaves your list (under Fixed, if you pressed “I fixed it”).`;
/** A finding with no prediction this file has words for: how its run really looks again. */
export const WEEKLY_CHECK = `We check: the weekly check looks again on Monday. ${LEAVES}`;
export const CRAWL_CHECK = `We check: the next crawl reads these pages again. ${LEAVES}`;
const fileName = (url: string): string => {
  try { return new URL(url).pathname.split('/').filter(Boolean).pop() || url; } catch { return url.split('/').filter(Boolean).pop() || url; }
};

/** The change and the check for any to-do the site raised; null for the owner's own (they wrote it). A finding's
 *  change is its own Do line; its check comes from the prediction it stored, when check-line.ts has words for it. */
export function doFor(t: DoInput, words: ResultWords = RESULTS.unknown): TodoDo | null {
  const key = String(t.problem_key ?? '');
  if (key.startsWith('insight:')) {
    const change = elementDo(t) ?? (t.finding?.contract?.do || t.finding?.fix || null);
    const crawl = String(t.finding?.rule_id ?? '').startsWith('seo.crawl');
    return { change, check: checkLine(t.finding?.prediction, words) ?? (crawl ? CRAWL_CHECK : WEEKLY_CHECK) };
  }
  if (key === 'errors:site') {
    const top = (t.errors ?? [])[0];
    return {
      change: top ? `Start with the error hit most: ${errorFix(top)}` : 'Send the errors in Errors, top one first, to whoever builds your site.',
      check: ERROR_CHECK,
    };
  }
  if (key.startsWith('error:')) {
    return {
      change: t.error ? errorFix(t.error) : 'Send this error, with the page it happens on, to whoever builds your site.',
      check: ERROR_CHECK,
    };
  }
  if (!key.startsWith('watch:')) return null;
  const [, kind, ...rest] = key.split(':');
  const subject = rest.join(':');
  const [path, element] = subject.split('::');
  const page = path && path.startsWith('/') ? path : 'the page';
  const el = quoted(element);
  // CVL-392: an alert with no words names the element it is opened with, when it has a plain name.
  const named = el ? null : elementName(t.element);
  switch (kind) {
    case 'rage_clicks':
      return {
        change: named ? rageNamed(page, named) : `Make ${el ?? 'the spot people keep clicking'} on ${page} respond on the first click: a real button or link that does what it looks like it does.`,
        check: live(`when repeated clicks on ${page} stop`),
      };
    case 'dead_clicks':
      return {
        change: named ? `The latest clicks that did nothing on ${page} were on ${named}. Make it a real link or button, or stop it looking clickable.`
          : `Make ${el ?? 'what people click'} on ${page} a real link or button, or stop it looking clickable.`,
        check: live(`when clicks that do nothing on ${page} stop`),
      };
    case 'page_slow': {
      const usual = usualTime(t.title);
      return {
        // What is measured, and nothing more: what makes the page slow is in Site health's row for it (Show me).
        change: `Bring ${page} back to its usual ${usual ?? 'speed'} for the slowest quarter of visits: undo anything added to it today, or make the slowest thing it loads lighter.`,
        check: live(`when the slowest quarter of visits loads ${page} ${usual ? `in about ${usual}` : 'at its usual speed'} again`),
      };
    }
    case 'tag_quiet':
      return {
        change: 'Put the Convertlyft tag back on every page of your site: the snippet is under Install.',
        check: live('as soon as visits arrive again'),
      };
    case 'checkout_drop':
      return {
        change: 'If anything changed in your checkout today (a theme, an app, a payment or shipping setting), undo it. If nothing did, the payment or shipping provider may be down.',
        check: live('when checkouts are back to their usual level'),
      };
    case 'form_abandon': {
      const form = subject && subject !== '*' ? formNamed(subject) : 'the form';
      return {
        change: `Make ${form} shorter and clearer: only the fields you need to reply, and every error says what to type.`,
        check: live(`when people finish ${form} as often as usual again`),
      };
    }
    case 'resource_broken': {
      const file = subject && subject !== '*' ? fileName(subject) : null;
      return {
        change: file ? `Fix or remove ${file} (${subject}): it fails to load on your pages.` : 'Fix or remove the file that fails to load on your pages.',
        check: live(`when ${file ?? 'the file'} loads again`),
      };
    }
    case 'new_error_group':
      return { change: 'Send this new error, with the page it happens on, to whoever builds your site.', check: ERROR_CHECK };
    default:
      return null;
  }
}
