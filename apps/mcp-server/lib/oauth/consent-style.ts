/**
 * The consent screen's look (Agent Surface S3, F2 + F3). Inline, because the
 * page loads nothing from anywhere (see consent.ts).
 *
 * DARK FIRST, light when the browser asks for it — the brand's primary scheme.
 * Every value is the dashboard theme's own (apps/web/src/shared-theme/
 * themePrimitives.jsx): canvas, paper, text, divider, primary, and the
 * product-UI amber the voice law names for each scheme. Amber is used for one
 * thing only, the unverified-app warning and a refused address: warn, never
 * decoration.
 *
 * F3: no rule here breaks prose at any character. Only machine strings that
 * can run long with no space in them (an id, a scope, a host) may wrap
 * anywhere; words wrap at spaces.
 */
export const CONSENT_STYLE = `
:root { color-scheme: dark light;
  --canvas:hsl(220,25%,7%); --paper:hsl(220,20%,10%); --ink:hsl(220,30%,94%);
  --muted:hsl(220,15%,72%); --line:hsl(220,12%,20%); --accent:hsl(210,98%,55%);
  --on-accent:hsl(220,30%,7%); --leak:hsl(45,90%,55%); --arrow:#0B7A55; }
@media (prefers-color-scheme: light) {
  :root { --canvas:hsl(210,20%,99%); --paper:#fff; --ink:hsl(220,30%,10%);
    --muted:hsl(220,12%,36%); --line:hsl(220,15%,86%); --accent:hsl(210,98%,42%);
    --on-accent:#fff; --leak:hsl(45,91%,25%); }
}
* { box-sizing:border-box; }
html { -webkit-text-size-adjust:100%; }
body { margin:0; background:var(--canvas); color:var(--ink); font:16px/1.55 -apple-system,
  BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; overflow-wrap:break-word; }
main { max-width:36rem; margin:0 auto; padding:1.5rem 1rem 4rem; }
a { color:var(--accent); }
.top { display:flex; align-items:center; margin:0 0 1.75rem; }
.wordmark { display:inline-flex; align-items:center; gap:.4rem; font-weight:650; font-size:1.05rem;
  letter-spacing:-.01em; }
.mark { width:1.4rem; height:1.4rem; flex:none; }
.pair { display:flex; align-items:center; gap:.75rem; margin:0 0 1rem; }
.icon { width:2.75rem; height:2.75rem; border-radius:12px; display:inline-flex; align-items:center;
  justify-content:center; border:1px solid var(--line); background:var(--paper); font-weight:700;
  font-size:1.2rem; flex:none; }
.icon .mark { width:1.7rem; height:1.7rem; }
.swap { color:var(--muted); font-size:1.2rem; }
h1 { font-size:1.4rem; line-height:1.3; margin:0 0 .6rem; font-weight:650; letter-spacing:-.01em; }
h2 { font-size:.8rem; text-transform:uppercase; letter-spacing:.06em; color:var(--muted);
  font-weight:600; margin:0 0 .7rem; }
p { margin:0 0 1rem; }
.muted { color:var(--muted); font-size:.9rem; }
.who { font-size:.9rem; margin:0 0 .6rem; }
.who.warn, .problem { color:var(--leak); }
.card { border:1px solid var(--line); border-radius:12px; padding:1rem; margin:0 0 1rem;
  background:var(--paper); }
.ws { display:flex; gap:.65rem; align-items:flex-start; border:1px solid var(--line); border-radius:10px;
  padding:.7rem .8rem; margin:0 0 .5rem; cursor:pointer; }
.ws:last-of-type { margin-bottom:0; }
.ws input, .opt input { margin:.3rem 0 0; flex:none; }
.ws-body, .opt-body { display:flex; flex-direction:column; min-width:0; }
.name { font-weight:600; }
.meta { font-size:.85rem; color:var(--muted); }
.wsid { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.7rem; color:var(--muted);
  overflow-wrap:anywhere; }
ul.perms { margin:0; padding:0; list-style:none; }
ul.perms li { border-top:1px solid var(--line); }
ul.perms li:first-child { border-top:0; }
details { padding:.5rem 0; }
summary { display:flex; gap:.6rem; align-items:flex-start; cursor:pointer; list-style:none; }
summary::-webkit-details-marker { display:none; }
.ico { width:1.1rem; height:1.1rem; flex:none; margin-top:.2rem; color:var(--muted); }
details code { display:block; margin:.35rem 0 0 1.7rem; }
code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:.75rem; color:var(--muted);
  overflow-wrap:anywhere; }
.opt { border-top:1px solid var(--line); padding:.75rem 0 0; margin:.75rem 0 0; }
.opt:first-of-type { border-top:0; padding-top:0; margin-top:0; }
.opt label { display:flex; gap:.65rem; align-items:flex-start; cursor:pointer; }
.note { font-size:.88rem; color:var(--muted); }
.opt details { padding:.2rem 0 0 1.7rem; font-size:.8rem; color:var(--muted); }
.opt details code { margin-left:0; }
.host { overflow-wrap:anywhere; }
.field { display:flex; flex-direction:column; gap:.35rem; margin:0 0 .75rem; font-size:.9rem; }
.field input { font:inherit; color:var(--ink); background:var(--canvas); border:1px solid var(--line);
  border-radius:8px; padding:.6rem .7rem; width:100%; }
.row { display:flex; flex-wrap:wrap; gap:.6rem; margin-top:1.25rem; }
button { font:inherit; padding:.65rem 1.1rem; border-radius:8px; border:1px solid var(--line);
  cursor:pointer; background:transparent; color:var(--ink); }
button.primary { background:var(--accent); color:var(--on-accent); border-color:var(--accent);
  font-weight:600; }
:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
`;
