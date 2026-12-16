
// A deep link must land on something readable. Fifteen links across the site
// point at /product#api, and the section behind it is a <details> that ships
// closed — so every one of them scrolled the reader to a single summary line.
// Opening it only when the fragment asks keeps the closed-by-default look for
// anyone who arrives at the page normally.
(function () {
  const api = document.querySelector('#api details');
  const openApi = () => { if (location.hash === '#api' && api) api.open = true; };
  openApi();
  window.addEventListener('hashchange', openApi);
})();
