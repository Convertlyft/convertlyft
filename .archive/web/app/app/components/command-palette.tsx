'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

/**
 * CVL-202 — the ⌘K command palette, ported from the v9 prototype's `_v9.js`.
 *
 * Part of the FRAMEWORK, not a nicety: the ticket's criterion is "⌘K reachable
 * by keyboard alone", and the shell shipped without it, so the one affordance
 * that lets someone cross the app without a mouse did not exist.
 *
 * WHAT IS PORTED AND WHAT IS NOT. The prototype's behaviour is kept exactly —
 * ⌘K / Ctrl-K toggles, `/` opens when you are not already typing, Escape
 * closes, Up/Down move, Enter runs, a click outside closes. What is dropped is
 * the prototype's fixture rows ("Review the postcode fix — 2 credits"): those
 * are `_story.json` numbers, and no prototype figure reaches this app.
 *
 * THE ITEM LIST IS THE NAV, and deliberately: a palette with its own copy of
 * the routes is a second place for a route to be renamed, and the drift shows
 * up as a command that goes nowhere. The caller passes what the sidebar renders.
 *
 * FOCUS IS RESTORED ON CLOSE. A palette that swallows focus and drops it on the
 * body strands a keyboard user on the next Tab, which is the same failure as
 * not having one.
 */

export interface PaletteItem {
  href: string;
  label: string;
}

/** `INPUT`/`TEXTAREA`/anything contenteditable — where `/` is a character. */
function isTyping(el: Element | null): boolean {
  if (!el) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return true;
  return el instanceof HTMLElement && el.isContentEditable;
}

/**
 * `location.href`, not `useRouter`. The prototype navigates this way and so does
 * this port, for a reason the test suite found immediately: `useRouter` throws
 * outside a Next router context, and this component is mounted by the app shell,
 * which several suites render directly into happy-dom. One hook took every
 * shell-rendering test to an empty document — the palette is a shell primitive,
 * so it must not make the shell un-mountable.
 */
function go(href: string): void {
  window.location.href = href;
}

export function CommandPalette({ items }: { items: readonly PaletteItem[] }): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const openerRef = useRef<Element | null>(null);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q === '' ? items : items.filter((i) => i.label.toLowerCase().includes(q));
  }, [items, query]);

  const close = useCallback(() => {
    setOpen(false);
    // Back where it came from, not onto the body.
    if (openerRef.current instanceof HTMLElement) openerRef.current.focus();
  }, []);

  const show = useCallback(() => {
    openerRef.current = document.activeElement;
    setQuery('');
    setSelected(0);
    setOpen(true);
  }, []);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (open) close();
        else show();
        return;
      }
      // `/` is the second opener the prototype gives, and it must not fire
      // while someone is typing a path into a filter.
      if (e.key === '/' && !open && !isTyping(document.activeElement)) {
        e.preventDefault();
        show();
        return;
      }
      if (!open) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        close();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelected((s) => Math.min(s + 1, Math.max(view.length - 1, 0)));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelected((s) => Math.max(s - 1, 0));
      } else if (e.key === 'Enter') {
        const item = view[selected];
        if (item) {
          e.preventDefault();
          close();
          go(item.href);
        }
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, view, selected, close, show]);

  if (!open) {
    // Rendered as nothing rather than as a hidden dialog: a `hidden` listbox is
    // still in the tab order in some browsers, and the point is keyboard reach.
    return <></>;
  }

  return (
    <>
      <div className="pal-back open" onClick={close} aria-hidden="true" />
      <div className="pal open" role="dialog" aria-modal="true" aria-label="Command palette">
        <input
          ref={inputRef}
          type="text"
          value={query}
          placeholder="Type a command or search…"
          aria-label="Command palette"
          aria-controls="pal-list"
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(0);
          }}
        />
        <ul id="pal-list" role="listbox" aria-label="Commands">
          {view.map((item, i) => (
            <li
              key={item.href}
              role="option"
              aria-selected={i === selected}
              className={i === selected ? 'sel' : undefined}
              onMouseEnter={() => setSelected(i)}
              onClick={() => {
                close();
                go(item.href);
              }}
            >
              {item.label}
            </li>
          ))}
        </ul>
        {view.length === 0 ? <div className="pal-empty">Nothing matches — try a page name.</div> : null}
      </div>
    </>
  );
}
