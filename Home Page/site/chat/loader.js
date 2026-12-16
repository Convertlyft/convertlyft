// The chat launcher on every marketing page (DESIGN v2 D10).
//
// ONE BUTTON AT LOAD, NOTHING ELSE. The widget itself — the React app at
// /app/widget.html — is only fetched the first time somebody presses the
// button; a visitor who never opens the chat never pays for it. No prefetch.
//
// The iframe talks back with one message, {type:'cvl-chat', action:'close'},
// and it is accepted only from this page's own origin AND from that iframe's
// window. Anything else on the message bus is ignored.
(function () {
  'use strict';
  var frame = null;
  var open = false;
  var button;

  function narrow() {
    return window.innerWidth < 640;
  }

  /**
   * THE LAUNCHER GOES AWAY UNDER A FULL-BLEED PANEL.
   *
   * Below the breakpoint the frame is sized to the whole viewport, and this
   * button is fixed ABOVE it (z-index 2147483001 against the frame 2147483000).
   * MEASURED at 390x844: the 52x52 launcher sat at x 314-366 / y 768-820 and
   * the widget Send at x 326-358 / y 792-824 — the same corner. A tap on Send
   * hit the launcher, so the chat closed and the typed question was lost.
   *
   * Moving either box would leave two controls a few pixels apart in the one
   * corner a thumb is least precise about. The launcher has nothing to do
   * while the panel covers the page: the panel carries its own Close in its
   * header, which posts the very message this file listens for, and Escape
   * inside the frame posts it too. So it stops being painted — display:none
   * takes it out of hit testing AND out of the tab order, and no two controls
   * ever share a point. Desktop is untouched: there the panel is a 420px card
   * and the launcher sits below it, doing its job as the toggle.
   */
  function place() {
    if (button) button.style.display = open && narrow() ? 'none' : 'flex';
    if (!frame) return;
    if (narrow()) {
      frame.style.inset = '0';
      frame.style.width = '100%';
      frame.style.height = '100%';
      frame.style.borderRadius = '0';
    } else {
      frame.style.inset = 'auto 24px 88px auto';
      frame.style.width = '420px';
      frame.style.height = 'min(680px, calc(100vh - 112px))';
      frame.style.borderRadius = '16px';
    }
  }

  function create() {
    frame = document.createElement('iframe');
    frame.src = '/app/widget';
    frame.title = 'Ask Convertlyft';
    frame.setAttribute('allow', 'clipboard-write');
    frame.style.cssText =
      'position:fixed;z-index:2147483000;border:0;background:#fff;' +
      'box-shadow:0 12px 40px rgba(16,24,40,.18),0 0 0 1px rgba(16,24,40,.08);';
    place();
    document.body.appendChild(frame);
    window.addEventListener('resize', place);
  }

  function show(next) {
    open = next;
    if (open && !frame) create();
    if (frame) frame.style.display = open ? 'block' : 'none';
    place();
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    button.setAttribute('aria-label', open ? 'Close the chat' : 'Ask Convertlyft');
    if (!open) button.focus();
  }

  function onMessage(event) {
    if (event.origin !== window.location.origin) return;
    if (!frame || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || data.type !== 'cvl-chat' || data.action !== 'close') return;
    show(false);
  }

  function mount() {
    button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', 'Ask Convertlyft');
    button.setAttribute('aria-expanded', 'false');
    button.style.cssText =
      'position:fixed;right:24px;bottom:24px;z-index:2147483001;width:52px;height:52px;' +
      'border:0;border-radius:999px;background:hsl(210,98%,42%);color:#fff;cursor:pointer;' +
      'box-shadow:0 4px 16px rgba(16,24,40,.22);display:flex;align-items:center;justify-content:center;padding:0;';
    button.innerHTML =
      '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M21 12a8 8 0 0 1-8 8H8l-5 3 1.4-4.2A8 8 0 1 1 21 12z"/></svg>';
    button.addEventListener('click', function () {
      show(!open);
    });
    document.body.appendChild(button);
    window.addEventListener('message', onMessage);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && open) show(false);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
