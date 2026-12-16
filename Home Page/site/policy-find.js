// CVL-446 (owner): the legal pages' WebMCP tool, find_in_policy. Its form sends ?q= to the same page; on load this
// finds the first heading, paragraph, list item or table row of the document that mentions every word asked for,
// scrolls to it and marks it, or says no section mentions them. Text only: the words are never written as HTML.
// The scroll follows the page's own scroll-behavior, which is smooth unless the visitor asks for reduced motion.
(() => {
  const q = (new URLSearchParams(location.search).get('q') || '').trim().slice(0, 200);
  const msg = document.getElementById('policyFindMsg');
  const input = document.getElementById('policyFindQ');
  if (!q || !msg) return;
  if (input) input.value = q;
  const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');
  const words = norm(q).split(' ').filter(Boolean);
  const doc = document.querySelector('.legal-doc');
  const parts = doc ? doc.querySelectorAll('h2, h3, p:not(#policyFindMsg), li, tr') : [];
  let hit = null;
  for (const el of parts) {
    const t = norm(el.textContent || '');
    if (words.every((w) => t.includes(w))) { hit = el; break; }
  }
  if (!hit) {
    msg.textContent = `No section mentions “${q}”.`;
    return;
  }
  hit.classList.add('policy-hit');
  hit.setAttribute('tabindex', '-1');
  msg.textContent = `Showing the first section that mentions “${q}”.`;
  const go = () => { hit.scrollIntoView({ block: 'start' }); hit.focus({ preventScroll: true }); };
  // After the browser's own restore of the scroll position, and again once fonts and images have moved the page,
  // unless the visitor has started moving the page themselves by then (never snap them back).
  let moved = false;
  const mark = () => { moved = true; };
  for (const e of ['wheel', 'touchstart', 'keydown', 'mousedown']) addEventListener(e, mark, { once: true, passive: true });
  requestAnimationFrame(go);
  addEventListener('load', () => { if (!moved) go(); }, { once: true });
})();
