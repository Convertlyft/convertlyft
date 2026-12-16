/**
 * G7 (SPEED-SCALE-BUILD) — the point-and-click picker, as its own small file
 * (`/picker.js`). The boot loads it ONLY when the page was opened with
 * `?cvl_pick` by another window — the Swaps room, which opened it — so a
 * normal visit never downloads it.
 *
 * The owner hovers (outlined), clicks (the click does nothing else), and the
 * element's selector, words and path are posted to the window that opened
 * this one, addressed to OUR origin only (the origin this script came from):
 * a page that opened the site itself cannot read the pick. Esc cancels.
 */
import { uniqueSelector } from './picker-select';

(function picker(): void {
  try {
    if (!window.opener || !/[?&]cvl_pick(=|&|$)/.test(location.search)) return;
    const script = document.currentScript as HTMLScriptElement | null;
    const target = new URL(script?.src || location.href, location.href).origin;
    const box = document.createElement('div');
    box.setAttribute('style', 'position:fixed;pointer-events:none;z-index:2147483647;outline:3px solid #16a34a;outline-offset:2px;border-radius:2px;transition:all 60ms');
    const bar = document.createElement('div');
    bar.setAttribute('style', 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;background:#111;color:#fff;font:14px/1.4 system-ui,sans-serif;padding:8px 14px;border-radius:6px');
    bar.textContent = 'Convertlyft: click the part of the page you want to change. Esc to cancel.';
    document.body.appendChild(box);
    document.body.appendChild(bar);

    const over = (ev: MouseEvent): void => {
      const el = ev.target as Element | null;
      if (!el || el === box || el === bar) return;
      const r = el.getBoundingClientRect();
      box.style.left = `${r.left}px`;
      box.style.top = `${r.top}px`;
      box.style.width = `${r.width}px`;
      box.style.height = `${r.height}px`;
    };
    const done = (text: string): void => {
      removeEventListener('mouseover', over, true);
      removeEventListener('click', click, true);
      removeEventListener('keydown', key, true);
      box.remove();
      bar.textContent = text;
    };
    const click = (ev: MouseEvent): void => {
      const el = ev.target as Element | null;
      if (!el || el === bar) return;
      ev.preventDefault();
      ev.stopPropagation();
      const selector = uniqueSelector(el, document);
      if (!selector) {
        bar.textContent = 'Convertlyft: that part cannot be pointed at on its own. Try the element around it.';
        return;
      }
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      (window.opener as Window).postMessage({ type: 'cvl-pick', selector, text, path: location.pathname }, target);
      done('Convertlyft: picked. You can close this tab.');
    };
    const key = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') done('Convertlyft: cancelled. You can close this tab.');
    };
    addEventListener('mouseover', over, true);
    addEventListener('click', click, true);
    addEventListener('keydown', key, true);
  } catch {
    /* never break the host page */
  }
})();
