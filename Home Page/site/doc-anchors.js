// CVL-388 S34 (/developers): the reference sections are folded (<details class="doc">). A link to an anchor inside
// one (/developers#claude-ai, #sign-in …) opens that section and scrolls to it: on the next frame, so it lands after
// the browser's own jump to the fragment, and again once the page has loaded (fonts and images move it).
(() => {
  const open = () => {
    const id = decodeURIComponent(location.hash.slice(1));
    const el = id && document.getElementById(id);
    const d = el && el.closest('details.doc');
    if (!d) return;
    d.open = true;
    requestAnimationFrame(() => el.scrollIntoView());
  };
  addEventListener('hashchange', open);
  addEventListener('load', open);
  open();
})();
