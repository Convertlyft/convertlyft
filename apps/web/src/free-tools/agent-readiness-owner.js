/**
 * CVL-558 — what an owner can act on: the sentence, the tally, the next changes and the MCP answer for the free /agent-readiness result, split out of agent-readiness-result.js (review 2026-10-29:
 * that file was over the 500-line rule). Text only: every node is built with createElement and filled with textContent.
 */

import { checkResult } from '../dashboard/seo/agent-words';
import { copyText } from '../dashboard/internals/fixPrompt';
import {
  CHANGES_HEAD, COPIED, COPY_PROMPT, COPY_REFUSED, COPY_THIS, MARKS, MCP_BLURB, MCP_HEAD, NOTHING_CAVEAT, PROMPT_COPIED,
  agentPrompt, checkMark, coverageLine, headline as summaryHeadline, mcpRows, nextChanges, readLines, tally, tallyLine,
} from '../dashboard/seo/agent-next';
import { el, p } from './agent-readiness-dom';

/** A check's mark, with its words beside it: the colour never travels alone. */
export function mark(kind) {
  const m = MARKS[kind];
  return el('span', { className: `ar-mark ar-mark-${kind}`, 'data-mark': kind },
    el('span', { 'aria-hidden': 'true', text: m.symbol }), el('span', { className: 'ar-mark-words', text: m.words }));
}

/** A button that copies `text`; when the browser refuses, the text is shown, selected, to copy by hand. */
export function copyButton(label, text, doneWords = COPIED) {
  const wrap = el('div', { className: 'ar-copy' });
  const btn = el('button', { type: 'button', className: 'btn ghost small', text: label });
  const said = el('span', { className: 'ar-mute ar-small', role: 'status', 'aria-live': 'polite' });
  btn.addEventListener('click', async () => {
    if (await copyText(text)) {
      said.textContent = doneWords;
    } else {
      if (!wrap.querySelector('textarea')) {
        const area = el('textarea', { className: 'ar-copy-area', readonly: 'readonly', rows: '6', 'aria-label': label });
        area.value = text;
        wrap.appendChild(area);
      }
      wrap.querySelector('textarea')?.select();
      said.textContent = COPY_REFUSED;
    }
  });
  wrap.appendChild(btn);
  wrap.appendChild(said);
  return wrap;
}

export function originOf(view) {
  try { return new URL(String(view?.target ?? view?.pages?.[0]?.url ?? '')).origin; } catch { return 'https://your-site.example'; }
}

export function lead(a, view) {
  const box = el('div', { className: 'ar-lead', id: 'arSummary', 'data-evidence': 'agent-summary' });
  box.appendChild(el('p', { className: 'ar-headline', id: 'arHeadline', text: summaryHeadline(a, view) }));
  const lines = readLines(a, view);
  if (lines.length) {
    const ul = el('ul', { className: 'ar-lines' });
    for (const l of lines) ul.appendChild(el('li', { text: l }));
    box.appendChild(ul);
  }
  return box;
}

export function tiles(a) {
  const t = tally(a);
  const box = el('div', { className: 'ar-tally', id: 'arTally', 'data-evidence': 'agent-tally' });
  box.appendChild(el('p', { className: 'ar-tally-num', id: 'arTallyLine', text: tallyLine(t) }));
  box.appendChild(el('p', { className: 'ar-mute ar-small', id: 'arCoverage', text: coverageLine(t) }));
  const row = el('div', { className: 'ar-tiles' });
  for (const [kind, n] of [['pass', t.passed], ['fix', t.toFix], ['gap', t.notSetUp], ['seen', t.recorded], ['none', t.notChecked]]) {
    row.appendChild(el('div', { className: `ar-tile ar-tile-${kind}`, 'data-tile': kind }, mark(kind), el('p', { className: 'ar-tile-n', text: String(n) })));
  }
  box.appendChild(row);
  return box;
}

export function changes(a, view) {
  const origin = originOf(view);
  const list = nextChanges(a, view, origin);
  const box = el('section', { className: 'ar-block ar-next', id: 'arNext', 'aria-labelledby': 'ar-next', 'data-evidence': 'next-changes' });
  box.appendChild(el('h3', { id: 'ar-next', text: CHANGES_HEAD(list.length) }));
  if (!list.length) {
    box.appendChild(p(NOTHING_CAVEAT, 'body ar-mute'));
    return box;
  }
  const ol = el('ol', { className: 'ar-changes' });
  for (const c of list) {
    const li = el('li', { className: 'ar-change', 'data-change-for': c.check });
    li.appendChild(el('p', { className: 'ar-change-title' }, mark(c.kind), el('b', { text: c.title })));
    if (c.why) li.appendChild(p(c.why, 'body ar-mute'));
    li.appendChild(p(c.how));
    if (c.snippet) {
      li.appendChild(el('pre', { className: 'ar-snippet' }, el('code', { text: c.snippet })));
      li.appendChild(copyButton(COPY_THIS, c.snippet));
    }
    ol.appendChild(li);
  }
  box.appendChild(ol);
  const prompt = copyButton(COPY_PROMPT, agentPrompt(origin, list), PROMPT_COPIED);
  prompt.id = 'arPrompt';
  box.appendChild(prompt);
  return box;
}

export function mcp(a) {
  const box = el('section', { className: 'ar-block', id: 'arMcp', 'aria-labelledby': 'ar-mcp', 'data-evidence': 'mcp' });
  box.appendChild(el('h3', { id: 'ar-mcp', text: MCP_HEAD }));
  box.appendChild(p(MCP_BLURB, 'body ar-mute'));
  const ul = el('ul', { className: 'ar-rows' });
  for (const r of mcpRows(a)) {
    ul.appendChild(el('li', { 'data-mcp-check': r.id }, mark(r.mark), el('span', { className: 'ar-row-label', text: r.label }), el('span', { className: 'ar-mute', text: ` — ${r.words}${r.note ? `: ${r.note}` : ''}` })));
  }
  box.appendChild(ul);
  return box;
}

/** A row's state with its mark first: the colour always travels with the mark's own word. */
export function resultCell(c) {
  const span = el('span', { className: 'ar-result' }, mark(checkMark(c)));
  span.appendChild(el('span', { 'data-result': '', text: checkResult(c) }));
  return span;
}
