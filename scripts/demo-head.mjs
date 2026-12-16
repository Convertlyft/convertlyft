// /demo's <head> (CVL-398). /demo is the stills harness (scripts/app-stills) built for the /try frame; its
// own index.html is the harness's, titled "stills harness". The served copy gets a visitor-facing title,
// a noindex meta beside the X-Robots-Tag staging/vercel.json already sends, and the site's favicon.
// The harness source stays as it is, so the stills (scripts/app-stills/shoot.mjs) are untouched.
export function demoHead(html) {
  const title = /<title>[^<]*<\/title>/;
  if (!title.test(html)) throw new Error('the demo index.html has no <title>');
  return html.replace(
    title,
    '<title>Convertlyft demo dashboard (sample data)</title>\n' +
      '    <meta name="robots" content="noindex" />\n' +
      '    <link rel="icon" href="/favicon.ico" sizes="32x32" />\n' +
      '    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />\n' +
      `    <style>${DEMO_BACK_CSS}</style>\n` +
      '    <script src="/demo/back-link.js" defer></script>',
  );
}

// CVL-487: /demo opened on its own had no way back to the site. Inside /try the frame already shows
// "← Back to site", so the link is added only when /demo is the top window. A file, not an inline
// script: the site's CSP allows scripts from 'self' only (build-staging.mjs writes it beside index.html).
export const DEMO_BACK_JS = `if (window.top === window) {
  var a = document.createElement('a');
  a.href = '/';
  a.className = 'demo-back';
  a.textContent = '\\u2190 Back to site';
  document.body.appendChild(a);
}
`;

// CVL-614 #14: the site's own secondary button (site.css .btn: white, hairline, radius 6, 600 14.5px on 22px, 12x24 =
// 48px), not a green pill 37px tall outside the button system.
const DEMO_BACK_CSS =
  '.demo-back{position:fixed;right:16px;bottom:16px;z-index:50;padding:12px 24px;border-radius:6px;border:1px solid hsl(220,15%,86%);' +
  'background:#fff;color:hsl(220,30%,10%);font:600 14.5px/22px system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 8px rgba(0,0,0,.2)}' +
  '.demo-back:focus-visible{outline:3px solid #111;outline-offset:2px}' +
  // CVL-614 review: below 900px the app's bottom bar (PhoneBar, fixed, 64px) covered the link; it sits 12px above it.
  '@media (max-width:899.95px){.demo-back{bottom:calc(64px + 12px + env(safe-area-inset-bottom))}}' +
  // CVL-699: fixed in the corner, the link covered a page's LAST control for good (Site audit › Advanced's "Upload a
  // log" on live, 31 Oct): there was nothing more to scroll. While the link is on the page, the page ends with the
  // link's own room (16px + 48px + 8px), so at the end of any page nothing sits under it. On a phone the room above
  // the bottom bar (the app's own 96px) covers the rest. Content still passes under it mid-scroll, as under any
  // corner button.
  'body:has(>a.demo-back){padding-bottom:72px}';
