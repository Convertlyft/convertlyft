// CVL-924 — the "AI at work" room's stylesheet.
//
// The owner's rule for this room is "same as the animation" (15 Nov 2026): the approved mockup's own CSS
// [removed when published: a note that named a real site or a private business detail]
// renamed cvl-desk-*, its white surfaces turned into a token so the dark scheme works, and the rules that fit it into
// the real shell at the end. The room is the one place in the dashboard drawn from a stylesheet rather than sx: it has
// to match a picture rule for rule. DeskPage.jsx injects it once, through MUI's GlobalStyles.
export const DESK_CSS = `/* tokens: Daylight + Look C, as the mockup copied them from shared-theme (themePrimitives.jsx, lookC.js) */
.cvl-desk{
  --brand-50:hsl(210 100% 95%);--brand-100:hsl(210 100% 90%);--brand-400:hsl(210 98% 48%);--brand-500:hsl(210 98% 42%);
  --brand-600:hsl(210 98% 34%);--brand-800:hsl(210 100% 21%);
  --ink:hsl(220 30% 10%);--ink-2:hsl(220 18% 24%);--mute:hsl(220 12% 36%);--faint:hsl(220 10% 46%);
  --line:hsl(220 15% 86%);--line-soft:hsl(220 15% 92%);--bg:hsl(210 20% 99%);--paper:hsl(220 35% 97%);--card:#fff;
  --win:hsl(120 59% 30%);--win-bg:hsl(120 45% 93%);--win-line:hsl(120 40% 80%);
  --leak:hsl(45 91% 25%);--leak-bg:hsl(45 95% 92%);--leak-line:hsl(45 94% 80%);--leak-bar:hsl(45 90% 45%);
  --fix:hsl(0 70% 42%);--fix-bg:hsl(0 100% 97%);--fix-line:hsl(0 80% 92%);--fix-solid:hsl(0 70% 42%);--on-solid:#fff;
  --sans:"Schibsted Grotesk",ui-sans-serif,system-ui,"Segoe UI",Arial,sans-serif;
  --mono:"JetBrains Mono",ui-monospace,"SF Mono","Cascadia Mono",Menlo,monospace;
  --ease:cubic-bezier(.16,1,.3,1);
  font:400 15px/1.5 var(--sans);color:var(--ink);width:100%;min-width:0;-webkit-font-smoothing:antialiased;
}
/* the dark scheme: the same roles, the theme's dark surfaces */
[data-mui-color-scheme="dark"] .cvl-desk{
  --brand-50:hsl(210 60% 14%);--brand-100:hsl(210 60% 24%);--brand-400:hsl(210 98% 58%);--brand-500:hsl(210 98% 46%);
  --brand-600:hsl(210 100% 74%);--brand-800:hsl(210 100% 82%);
  --ink:hsl(220 20% 94%);--ink-2:hsl(220 15% 84%);--mute:hsl(220 12% 70%);--faint:hsl(220 10% 58%);
  --line:hsl(220 15% 26%);--line-soft:hsl(220 15% 19%);--bg:hsl(220 30% 7%);--paper:hsl(220 22% 14%);--card:hsl(220 20% 10%);
  --win:hsl(120 50% 62%);--win-bg:hsl(120 40% 14%);--win-line:hsl(120 35% 26%);
  --leak:hsl(45 90% 62%);--leak-bg:hsl(45 60% 14%);--leak-line:hsl(45 55% 28%);--leak-bar:hsl(45 90% 50%);
  --fix:hsl(0 85% 72%);--fix-bg:hsl(0 45% 14%);--fix-line:hsl(0 45% 26%);
}
.cvl-desk *,.cvl-desk *::before,.cvl-desk *::after{box-sizing:border-box}
/* CVL-942: the resets are the desk's own, at no specificity, and never reach a page of the menu shown as a pane */
:where(.cvl-desk) :where(h1,h2,h3,p,ul,ol):not(:where(.pb.room *)){margin:0}
:where(.cvl-desk) :where(ul,ol):not(:where(.pb.room *)){padding:0;list-style:none}
:where(.cvl-desk) :where(button,input,textarea):not(:where(.pb.room *)){font:inherit;color:inherit}
:where(.cvl-desk) button:not(:where(.pb.room *)){cursor:pointer}
:where(.cvl-desk) button:disabled:not(:where(.pb.room *)){cursor:default}
.cvl-desk :focus-visible:not(.pb.room *){outline:2px solid var(--brand-400);outline-offset:2px;border-radius:6px}

/* ---------- the mockup's own rules (agent-desk/shell.css and desk.css), scoped ---------- */
.cvl-desk .ic{width:18px;height:18px;flex:none;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
.cvl-desk .sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.cvl-desk .bdg{margin-left:auto;font:500 11px/1 var(--mono);padding:3px 7px;border-radius:999px;border:1px solid var(--line);color:var(--mute);background:var(--paper);font-variant-numeric:tabular-nums}
.cvl-desk .bdg.r{color:var(--fix);border-color:hsl(0 80% 85%);background:var(--fix-bg)}
.cvl-desk .bdg.a{color:var(--leak);border-color:var(--leak-line);background:var(--leak-bg)}
.cvl-desk .bdg.live{color:var(--brand-600);border-color:var(--brand-100);background:var(--brand-50)}
.cvl-desk .bdg.bump{animation:cvl-desk-bump .5s var(--ease)}
@keyframes cvl-desk-bump{40%{transform:scale(1.35)}}
.cvl-desk .dot{width:7px;height:7px;border-radius:50%;background:var(--faint);flex:none;margin-left:auto}
.cvl-desk .dot+.bdg{margin-left:6px}
.cvl-desk .dot.green{background:var(--win)}
.cvl-desk .dot.amber{background:var(--leak-bar)}
.cvl-desk .dot.live{background:var(--brand-400);animation:cvl-desk-pulse 1.6s ease-in-out infinite}
@keyframes cvl-desk-pulse{50%{opacity:.35}}
.cvl-desk .demo-pill{display:inline-block;font:500 10.5px/1 var(--mono);letter-spacing:.1em;border:1px dashed hsl(220 15% 70%);border-radius:4px;padding:3px 6px;color:var(--mute);background:var(--card);white-space:nowrap}
.cvl-desk .btn{display:inline-flex;align-items:center;gap:6px;white-space:nowrap;height:36px;padding:0 12px;border-radius:8px;border:1px solid var(--line);background:var(--card);font-weight:500;font-size:14px}
.cvl-desk .btn:hover{background:var(--paper)}
.cvl-desk .btn.sm{height:28px;font-size:12.5px;padding:0 9px;border-radius:6px}
.cvl-desk .btn.sm .ic{width:13px;height:13px}
.cvl-desk .btn:disabled{opacity:.5;cursor:default}
/* ---------- the AI pane: who is working, what they did, ask ---------- */
.cvl-desk .agents{background:var(--card);border-left:1px solid var(--line);border-top:1px solid var(--line);border-top-left-radius:12px;display:grid;grid-template-rows:auto auto minmax(180px,1fr) auto;min-height:0;position:relative;z-index:1}
.cvl-desk .ag-list{padding:8px 8px 6px;border-bottom:1px solid var(--line-soft);max-height:min(320px,34vh);overflow-y:auto;overscroll-behavior:contain}
.cvl-desk .ag button{width:100%;display:grid;grid-template-columns:28px minmax(0,1fr) auto;gap:10px;align-items:center;padding:7px 8px;border:0;background:none;border-radius:8px;text-align:left}
.cvl-desk .ag button:hover{background:var(--paper)}
.cvl-desk .mk{width:22px;height:22px;border-radius:6px;display:inline-grid;place-items:center;flex:none;font:700 9px/1 var(--sans);letter-spacing:.03em}
.cvl-desk .mk.ask{background:var(--brand-500);color:var(--on-solid)}
.cvl-desk .mk.cl{background:var(--ink);color:var(--on-solid)}
.cvl-desk .mk.gp{background:var(--card);color:var(--mute);box-shadow:inset 0 0 0 1px var(--line)}
.cvl-desk .mk .ic{width:13px;height:13px;stroke-width:2}
.cvl-desk .ag .mk{width:28px;height:28px;border-radius:8px;font-size:10.5px}
.cvl-desk .ag-more button{width:100%;display:flex;align-items:center;gap:10px;min-height:36px;padding:4px 8px;border:0;background:none;border-radius:8px;font-size:13px;font-weight:500;color:var(--ink-2);text-align:left}
.cvl-desk .ag-more button:hover{background:var(--paper);color:var(--ink)}
.cvl-desk .ag-more .mks{display:flex;gap:3px;flex:none;min-width:28px}
.cvl-desk .ag-more .mk{width:20px;height:20px;border-radius:6px;font-size:8px}
.cvl-desk .ag-more .lbl{flex:1;min-width:0}
.cvl-desk .ag-more .ic{width:16px;height:16px;color:var(--mute);transition:transform .2s var(--ease)}
.cvl-desk .ag-more [aria-expanded=true] .ic{transform:rotate(90deg)}
.cvl-desk .ag .mk .ic{width:16px;height:16px}
.cvl-desk .agt{min-width:0;line-height:1.3}
.cvl-desk .agt b{font-weight:600}
.cvl-desk .agt .src{font-size:12.5px;color:var(--faint);margin-left:6px}
.cvl-desk .ags{display:block;font-size:13px;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cvl-desk .ag[data-state=work] .ags{color:var(--ink)}
.cvl-desk .ag[data-state=need] .ags{color:var(--leak);font-weight:500}
.cvl-desk .tm{font:500 12px/1 var(--mono);color:var(--faint);font-variant-numeric:tabular-nums;display:flex;align-items:center;gap:6px}
.cvl-desk .tm::before{content:"";width:7px;height:7px;border-radius:50%;background:var(--line)}
.cvl-desk .ag[data-state=work] .tm{color:var(--brand-600)}
.cvl-desk .ag[data-state=work] .tm::before{background:var(--brand-400);animation:cvl-desk-pulse 1.6s ease-in-out infinite}
.cvl-desk .ag[data-state=done] .tm::before{background:var(--win)}
.cvl-desk .ag[data-state=need] .tm::before{background:var(--leak-bar)}

.cvl-desk .st-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px 6px}
.cvl-desk .st-head h2{font-size:15px;font-weight:600}
.cvl-desk .seg{display:flex;padding:2px;border-radius:8px;background:var(--paper);border:1px solid var(--line-soft)}
.cvl-desk .seg button{border:0;background:none;font-size:12.5px;font-weight:500;color:var(--mute);padding:3px 9px;border-radius:6px}
.cvl-desk .seg button[aria-pressed=true]{background:var(--card);color:var(--ink);box-shadow:0 1px 2px hsl(220 30% 10% / .12)}
.cvl-desk .seg span{font-family:var(--mono);font-size:11.5px}

.cvl-desk .stream{padding:2px 16px 14px;overflow:auto;display:flex;flex-direction:column;min-height:0;overscroll-behavior:contain}
.cvl-desk .it{animation:cvl-desk-in .4s var(--ease) both}
@keyframes cvl-desk-in{from{opacity:0;transform:translateY(8px)}}
.cvl-desk .it.step{display:grid;grid-template-columns:22px minmax(0,1fr);gap:10px;padding:7px 0}
.cvl-desk .it.step p{font-size:13.5px;line-height:1.4;color:var(--ink-2)}
.cvl-desk .it.step small{font:400 11px/1.5 var(--mono);color:var(--faint);display:block}
.cvl-desk .it.found{padding:8px 0}
.cvl-desk .it.found.wait{visibility:hidden;animation:none}
.cvl-desk .fc{border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--card)}
.cvl-desk .fc.fix{background:var(--fix-bg);border-color:var(--fix-line)}
.cvl-desk .fc.grow{background:var(--brand-50);border-color:var(--brand-100)}
.cvl-desk .fh{display:flex;align-items:center;gap:8px;margin-bottom:8px}
.cvl-desk .tag{font:700 11.5px/1 var(--sans);color:var(--on-solid);padding:4px 8px;border-radius:6px}
.cvl-desk .tag.fix{background:var(--fix)}
.cvl-desk .tag.grow{background:var(--brand-500)}
.cvl-desk .ev{font:500 10.5px/1 var(--mono);letter-spacing:.02em;color:var(--mute);border:1px solid var(--line);border-radius:999px;padding:3px 7px;background:var(--card);white-space:nowrap}
.cvl-desk .fc p{font-size:14px;line-height:1.4;font-weight:500;overflow-wrap:anywhere}
.cvl-desk .ff{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin-top:10px;font-size:12.5px;color:var(--mute)}
.cvl-desk .by{display:inline-flex;align-items:center;gap:6px}
.cvl-desk .by .mk{width:18px;height:18px;border-radius:5px;font-size:7.5px}
.cvl-desk .by .mk .ic{width:11px;height:11px}
.cvl-desk .by time{font-family:var(--mono);font-size:11.5px}
.cvl-desk .st{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;padding:2px 7px;border-radius:999px}
.cvl-desk .st:empty{display:none}
.cvl-desk .st.ok{color:var(--win);background:var(--win-bg)}
.cvl-desk .st.need{color:var(--leak);background:var(--leak-bg)}
.cvl-desk .st .ic{width:12px;height:12px;stroke-width:2.4}
.cvl-desk .lnk{margin-left:auto;border:0;background:none;padding:2px 0;font-size:13px;font-weight:600;color:var(--brand-600);text-decoration:underline;text-underline-offset:3px}
.cvl-desk .it.q{align-self:flex-end;max-width:88%;background:var(--paper);border:1px solid var(--line-soft);border-radius:12px 12px 4px 12px;padding:8px 12px;font-size:14px;margin:10px 0 4px}
.cvl-desk .it.a{display:grid;grid-template-columns:22px minmax(0,1fr);gap:10px;padding:8px 0}
.cvl-desk .it.a p{font-size:14px;line-height:1.45}
.cvl-desk .it.a p b{font-weight:650}
.cvl-desk .ans{font-size:14px;line-height:1.5;color:var(--ink);overflow-wrap:anywhere}
.cvl-desk .ans>*+*{margin-top:8px}
.cvl-desk .ans h3{font-size:14px;line-height:1.4;font-weight:650;margin-top:14px}
.cvl-desk .ans ul,.cvl-desk .ans ol{padding-left:20px;display:flex;flex-direction:column;gap:5px}
.cvl-desk .ans ul{list-style:disc}
.cvl-desk .ans ol{list-style:decimal}
.cvl-desk .ans li{padding-left:2px}
.cvl-desk .ans li::marker{color:var(--faint);font-variant-numeric:tabular-nums}
.cvl-desk .ans strong{font-weight:650}
.cvl-desk .ans .tbl{overflow-x:auto}
.cvl-desk .ans table{border-collapse:collapse;font-size:13px;min-width:100%}
.cvl-desk .ans th,.cvl-desk .ans td{padding:4px 10px 4px 0;border-bottom:1px solid var(--line-soft);text-align:left;vertical-align:top}
.cvl-desk .ans th{font-weight:600;color:var(--mute)}
.cvl-desk .ans td{font-variant-numeric:tabular-nums}
.cvl-desk .ans code{font:500 12.5px/1.4 var(--mono);background:var(--paper);border:1px solid var(--line-soft);padding:0 4px;border-radius:4px}
.cvl-desk .it.a .ff{margin-top:8px}
.cvl-desk .it.a .note{font-size:12px;color:var(--faint);margin-top:6px;font-weight:400}
.cvl-desk .agents[data-filter=found] .it:not(.found){display:none}
.cvl-desk .agents[data-filter=found] .stream:not(:has(.found))::before{content:"Nothing found yet. It will be listed here.";font-size:13.5px;color:var(--faint);padding:8px 0}

.cvl-desk .composer{border-top:1px solid var(--line);padding:10px 16px 12px;background:var(--card)}
.cvl-desk .starters{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px}
.cvl-desk .starters button{font-size:12.5px;font-weight:500;color:var(--ink-2);padding:5px 10px;border-radius:999px;border:1px solid var(--line);background:var(--card)}
.cvl-desk .starters button:hover{background:var(--paper)}
.cvl-desk .starters button:disabled{opacity:.5;cursor:default}
.cvl-desk .box{display:flex;align-items:flex-end;gap:8px;border:1px solid var(--line);border-radius:12px;padding:6px 6px 6px 12px;background:var(--card)}
.cvl-desk .box:focus-within{border-color:var(--brand-400);box-shadow:0 0 0 3px var(--brand-50)}
.cvl-desk .box textarea{flex:1;min-width:0;border:0;outline:0;resize:none;background:none;line-height:1.4;padding:7px 0;max-height:96px}
.cvl-desk .box textarea::placeholder{color:var(--faint)}
.cvl-desk .box .stop{flex:none;align-self:center}
.cvl-desk .send{width:36px;height:36px;border:0;border-radius:8px;background:var(--brand-500);color:var(--on-solid);display:grid;place-items:center;flex:none}
.cvl-desk .send:hover{background:var(--brand-600)}
.cvl-desk .send .ic{stroke-width:2.2}
.cvl-desk .foot{font-size:12px;color:var(--faint);margin-top:8px}

/* The desk: roll-up sentence, movable panes, what is inside each pane, the AIs' cursors. */
.cvl-desk .stage{display:flex;flex-direction:column;gap:14px;padding:0 24px 24px;min-width:0;min-height:0;position:relative;z-index:2}
.cvl-desk .titlebar{display:flex;align-items:center;gap:16px;min-height:38px}
.cvl-desk .titlebar h1{font-size:24px;font-weight:650;letter-spacing:-.02em;line-height:1.1;flex:none;white-space:nowrap}
.cvl-desk .tally{display:flex;gap:16px;margin-left:auto;font-size:13.5px;color:var(--mute)}
.cvl-desk .tally li{display:flex;align-items:center;gap:6px;white-space:nowrap}
.cvl-desk .tally b{font:600 13.5px var(--mono);color:var(--ink);font-variant-numeric:tabular-nums}
.cvl-desk .tally .dot{margin:0}
.cvl-desk .pmenu{position:relative}
.cvl-desk .pmenu summary{list-style:none}
.cvl-desk .pmenu summary::-webkit-details-marker{display:none}
.cvl-desk .pmenu .pop{position:absolute;right:0;top:calc(100% + 6px);z-index:50;width:232px;background:var(--card);border:1px solid var(--line);border-radius:12px;padding:6px;box-shadow:0 14px 32px -12px hsl(220 30% 10% / .28),0 2px 6px -2px hsl(220 30% 10% / .1)}
.cvl-desk .pmenu label{display:flex;align-items:center;gap:10px;padding:8px;border-radius:8px;cursor:pointer}
.cvl-desk .pmenu label:hover{background:var(--paper)}
.cvl-desk .pmenu input{width:16px;height:16px;accent-color:var(--brand-500);margin:0}
.cvl-desk .pmenu .pop{max-height:min(70vh,560px);overflow:auto}
.cvl-desk .pmenu hr{border:0;border-top:1px solid var(--line-soft);margin:6px 4px}
.cvl-desk .pb.room{padding:12px 16px 16px}
.cvl-desk .pmenu small{margin-left:auto;font-size:12.5px;color:var(--faint)}

/* Look C's answer banner, used here as the roll-up of what the AIs found */
.cvl-desk .answer{display:flex;align-items:center;gap:14px;padding:11px 16px;border-radius:12px;background:var(--brand-50);border:1px solid var(--brand-100)}
.cvl-desk .bulb{width:36px;height:36px;border-radius:50%;background:var(--brand-500);color:var(--on-solid);display:grid;place-items:center;flex:none}
.cvl-desk .answer p{font-size:18px;font-weight:600;line-height:1.3;letter-spacing:-.01em;text-wrap:pretty}
.cvl-desk .answer p.swap{animation:cvl-desk-swap .5s var(--ease)}
@keyframes cvl-desk-swap{from{opacity:0;transform:translateY(6px);filter:blur(3px)}}

.cvl-desk .desk-wrap{position:relative;min-height:0;flex:1 1 0}
.cvl-desk .desk{position:relative;height:100%;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);grid-template-rows:minmax(0,1.25fr) minmax(0,.75fr);gap:16px}
.cvl-desk .desk[data-rows="0"],.cvl-desk .desk[data-rows="1"]{grid-template-rows:minmax(0,1fr)}
/* CVL-942: a pane's size; past two rows the worksheet scrolls, each row half the desk's height as before */
.cvl-desk .pane[data-w=full]{grid-column:1/-1}
.cvl-desk .pane[data-h=tall]{grid-row:span 2}
.cvl-desk .desk-wrap[data-scroll]{overflow-y:auto;container-type:size;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.cvl-desk .desk[data-scroll]{height:auto;grid-template-rows:none;grid-auto-rows:calc((100cqh - 16px) / 2)}
.cvl-desk .psize{position:absolute;right:4px;bottom:4px;z-index:2;width:22px;height:22px;display:grid;place-items:center;border:0;background:none;border-radius:6px;color:var(--faint);cursor:nwse-resize;touch-action:none;opacity:0;transition:opacity .15s}
.cvl-desk .pane:hover .psize,.cvl-desk .psize:focus-visible{opacity:1}
.cvl-desk .psize:hover{background:var(--paper);color:var(--ink)}
.cvl-desk .psize .ic{width:14px;height:14px}
.cvl-desk .desk-empty{grid-column:1/-1;align-self:center;text-align:center;color:var(--faint);font-size:14px}

/* CVL-942: the worksheet tabs, in the segmented control's language; a tab added since the room opened slides in */
.cvl-desk .sheets{display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto}
.cvl-desk .tabs{display:flex;align-items:center;gap:2px;min-width:0;overflow-x:auto;padding:2px;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.cvl-desk .titlebar.many{flex-wrap:wrap;row-gap:10px}
.cvl-desk .titlebar.many .sheets{order:9;flex:1 1 100%}
.cvl-desk .tabs.over{-webkit-mask-image:linear-gradient(to right,transparent,#000 18px,#000 calc(100% - 18px),transparent);mask-image:linear-gradient(to right,transparent,#000 18px,#000 calc(100% - 18px),transparent)}
.cvl-desk .tab{display:flex;align-items:center;flex:none;border:1px solid transparent;border-radius:8px;transition:background .2s,border-color .2s}
.cvl-desk .tab:hover{background:var(--paper)}
.cvl-desk .tab.on{background:var(--card);border-color:var(--line);box-shadow:0 1px 2px hsl(220 30% 10% / .06)}
.cvl-desk .tab [role=tab]{display:flex;align-items:center;gap:7px;height:32px;max-width:240px;padding:0 10px;border:0;background:none;font-size:13.5px;font-weight:500;color:var(--mute);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cvl-desk .tab.on [role=tab]{color:var(--ink);font-weight:600}
.cvl-desk .tab .dot{margin:0}
.cvl-desk .tab-more{display:grid;place-items:center;width:24px;height:24px;margin:0 4px 0 -6px;border:0;background:none;border-radius:6px;color:var(--faint)}
.cvl-desk .tab-more:hover,.cvl-desk .tab-more[aria-expanded=true]{background:var(--line-soft);color:var(--ink)}
.cvl-desk .tab-more .ic{width:14px;height:14px}
.cvl-desk .tab-name{height:32px;width:200px;padding:0 10px;border:1.5px solid var(--brand-400);border-radius:8px;background:var(--card);color:var(--ink);font:500 13.5px var(--sans)}
.cvl-desk .tab.new{animation:cvl-desk-tab-in .45s var(--ease) both}
@keyframes cvl-desk-tab-in{from{opacity:0;transform:translateY(6px) scale(.96);filter:blur(2px)}}
.cvl-desk .tab-add{width:32px;height:32px;padding:0;justify-content:center;flex:none;color:var(--mute)}
.cvl-desk .tab-add .ic{width:16px;height:16px}
.cvl-desk .undo{display:flex;align-items:center;gap:10px;margin-left:auto;font-size:13px;color:var(--mute);white-space:nowrap;min-width:0;overflow:hidden;text-overflow:ellipsis}
.cvl-desk .undo .lnk{margin-left:0}
.cvl-desk .it small .lnk{margin-left:12px}

/* CVL-942: the AI panel's edge (react-resizable-panels), and the panel folded to a thin rail */
.cvl-desk .work-fit{height:max(660px,calc(100dvh - 176px));min-height:0}
.cvl-desk .work[data-group]{gap:0}
/* The library's panel wraps its content in a scrolling div; here the stage and the panel fill it, and the pointer's
   name tag may cross a pane's edge, so that div does not clip (its inline overflow is the one style we override). */
.cvl-desk .work [data-panel]>div{display:flex;flex-direction:column;min-height:0;overflow:visible!important}
.cvl-desk .work [data-panel]>div>.stage,.cvl-desk .work [data-panel]>div>.agents{flex:1 1 auto;min-width:0;min-height:0}
.cvl-desk .work-sep{position:relative;flex:none;width:16px;cursor:col-resize;outline:none}
.cvl-desk .work-sep::after{content:"";position:absolute;inset:12px 7px;border-radius:2px;transition:background .2s}
.cvl-desk .work-sep:hover::after,.cvl-desk .work-sep:focus-visible::after,.cvl-desk .work-sep[data-separator=active]::after{background:var(--brand-400)}
.cvl-desk .agents.rail{display:flex}
.cvl-desk .rail-open{flex:1;display:flex;flex-direction:column;align-items:center;gap:12px;padding:14px 0;border:0;background:none;color:var(--mute)}
.cvl-desk .rail-open:hover{background:var(--paper)}
.cvl-desk .rail-open .dot{margin:0}
.cvl-desk .rail-open .ic{margin-top:auto}
.cvl-desk .rail-need{display:grid;place-items:center;min-width:24px;height:24px;padding:0 6px;border-radius:999px;font:600 12.5px var(--mono);color:var(--ink);background:var(--line-soft);font-variant-numeric:tabular-nums}
.cvl-desk .rail-need.amber{color:var(--leak);background:var(--leak-bg)}
.cvl-desk .ai-fold{width:36px;padding:0;justify-content:center;flex:none}

.cvl-desk .pane{background:var(--card);border:1px solid var(--line);border-radius:12px;display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr);min-width:0;min-height:0;position:relative;overflow:hidden;container-type:inline-size;transition:border-color .3s,box-shadow .3s}
.cvl-desk .pane[hidden]{display:none}
.cvl-desk .pane[data-agent=ask]{border-color:var(--brand-400)}
.cvl-desk .pane[data-agent=claude]{border-color:var(--ink-2)}
.cvl-desk .pane.dragging{z-index:30;cursor:grabbing;transition:none;box-shadow:0 22px 44px -14px hsl(220 30% 10% / .32),0 6px 12px -6px hsl(220 30% 10% / .16)}
.cvl-desk .pane.drop{border-style:dashed;border-color:var(--brand-400);background:var(--brand-50)}
.cvl-desk .pane.drop>*{opacity:.45}
.cvl-desk .pane.max{position:absolute;inset:0;z-index:25}
.cvl-desk .pane.flash{animation:cvl-desk-flash 1s var(--ease)}
@keyframes cvl-desk-flash{from{outline:3px solid var(--brand-400);outline-offset:1px}to{outline:3px solid transparent;outline-offset:7px}}
.cvl-desk .ph{display:flex;align-items:center;gap:6px;padding:6px 6px 6px 4px;border-bottom:1px solid var(--line-soft);cursor:grab;user-select:none;touch-action:none}
.cvl-desk .grip{width:26px;height:32px;border:0;background:none;display:grid;place-items:center;color:var(--faint);cursor:grab;border-radius:6px}
.cvl-desk .grip .ic{width:14px;height:14px;fill:currentColor;stroke:none}
.cvl-desk .ph:hover .grip{color:var(--ink)}
.cvl-desk .pt{min-width:0;display:flex;align-items:baseline;gap:8px;flex:1}
.cvl-desk .pt h2{font-size:15px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.cvl-desk .pt small{font-size:12.5px;color:var(--faint);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cvl-desk .ptag{align-self:center;flex:none;font:500 11.5px/1 var(--sans);color:var(--brand-600);background:var(--brand-50);border:1px solid var(--brand-100);padding:3px 7px;border-radius:999px;white-space:nowrap;animation:cvl-desk-tab-in .45s var(--ease) both}
.cvl-desk .pres{display:none;align-items:center;gap:6px;font-size:12px;font-weight:600;padding:3px 9px 3px 3px;border-radius:999px;white-space:nowrap;background:var(--paper);color:var(--mute)}
.cvl-desk .pres.on,.cvl-desk .pres.was{display:inline-flex}
.cvl-desk .pres .mk{width:18px;height:18px;border-radius:999px;font-size:7.5px}
.cvl-desk .pres .mk .ic{width:11px;height:11px}
.cvl-desk .pres.on.ask{background:var(--brand-50);color:var(--brand-600)}
.cvl-desk .pres.on.cl{background:hsl(220 15% 92%);color:var(--ink)}
.cvl-desk .pres.on::after{content:"";width:6px;height:6px;border-radius:50%;background:currentColor;animation:cvl-desk-pulse 1.4s ease-in-out infinite}
.cvl-desk .pres.was .mk{opacity:.6}
.cvl-desk .pbtn{width:30px;height:30px;border:0;background:none;border-radius:6px;display:grid;place-items:center;color:var(--faint)}
.cvl-desk .pbtn:hover{background:var(--paper);color:var(--ink)}
.cvl-desk .pbtn .ic{width:15px;height:15px}
.cvl-desk .pb{overflow:auto;padding:10px 16px 14px;min-height:0;overscroll-behavior:contain}
/* Owner, 17 Nov: each pane's own ask box, at its foot (the body above it scrolls) */
.cvl-desk .pane:has(>.pask){grid-template-rows:auto minmax(48px,1fr) minmax(0,auto)}
.cvl-desk .pask{border-top:1px solid var(--line-soft);padding:8px 12px 10px;display:flex;flex-direction:column;gap:6px;min-height:0;overflow:hidden;background:var(--card);animation:cvl-desk-in .3s var(--ease) both}
.cvl-desk .pask .box{flex:none}
.cvl-desk .pthread{flex:0 1 auto;min-height:0;max-height:280px;overflow:auto;display:flex;flex-direction:column;gap:4px;margin:0;padding:0;list-style:none;overscroll-behavior:contain}
.cvl-desk .pthread .it.q{margin:4px 0 2px}
.cvl-desk .pthread .it.a{padding:4px 0}
.cvl-desk .pthread .it.note{font-size:13px;color:var(--mute)}
.cvl-desk .sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0;padding:0}
.cvl-desk .pthread .ev{display:block;margin-top:4px;font:400 11px/1.4 var(--mono);color:var(--faint);white-space:normal}
.cvl-desk .pbtn[data-act=ask][aria-expanded=true]{color:var(--brand-600);background:var(--brand-50)}
.cvl-desk .it.act .undone{color:var(--mute)}
.cvl-desk .pb:not(.room) h3{font-size:12.5px;font-weight:600;color:var(--mute);margin:14px 0 2px}
.cvl-desk .pnote{display:flex;gap:8px;align-items:center;font-size:12.5px;color:var(--mute);margin-top:12px}
.cvl-desk .read{animation:cvl-desk-readrow .9s ease-out}
@keyframes cvl-desk-readrow{from{background:var(--brand-50)}to{background:transparent}}
.cvl-desk .pane[data-agent=claude] .read{animation-name:cvl-desk-readrow-ink}
@keyframes cvl-desk-readrow-ink{from{background:hsl(220 15% 92%)}to{background:transparent}}
.cvl-desk .pin{position:absolute;left:-9px;top:-9px;width:20px;height:20px;border-radius:50%;display:grid;place-items:center;font:700 11px/1 var(--sans);color:var(--on-solid);box-shadow:0 0 0 2px var(--card),0 3px 6px -2px hsl(220 30% 10% / .4);animation:cvl-desk-pinin .45s var(--ease);z-index:2}
.cvl-desk .pin.ask{background:var(--brand-500)}
.cvl-desk .pin.cl{background:var(--ink)}
@keyframes cvl-desk-pinin{from{transform:scale(0)}60%{transform:scale(1.25)}}
.cvl-desk .has-pin{position:relative}
.cvl-desk .fl .pin{left:-24px;top:-3px}
.cvl-desk .chg .pin{left:auto;right:-8px;top:-11px}

/* funnel */
.cvl-desk .fhead,.cvl-desk .fun li{display:grid;grid-template-columns:22px minmax(0,1fr) 64px 100px;gap:10px;align-items:center}
.cvl-desk .fhead{font-size:12px;color:var(--faint);padding-bottom:4px}
.cvl-desk .fhead span:first-of-type{grid-column:1/3}
.cvl-desk .fhead span:nth-of-type(n+2){text-align:right}
.cvl-desk .fun li{padding:8px 0;border-top:1px solid var(--line-soft)}
.cvl-desk .fi{width:22px;height:22px;border-radius:50%;border:1px solid var(--line);font:500 11px/1 var(--mono);display:grid;place-items:center;color:var(--mute);transition:all .3s}
.cvl-desk .fun li.read .fi{background:var(--brand-50);border-color:var(--brand-100);color:var(--brand-600)}
.cvl-desk .fn b{display:block;font-weight:500;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cvl-desk .bar{display:block;height:8px;border-radius:999px;background:var(--paper);margin-top:5px;overflow:hidden}
.cvl-desk .bar i{display:block;height:100%;min-width:4px;border-radius:999px;background:var(--brand-400)}
.cvl-desk .fv{font:500 13px/1.2 var(--mono);text-align:right;font-variant-numeric:tabular-nums}
.cvl-desk .fl{font:400 12.5px/1.3 var(--mono);color:var(--mute);text-align:right;justify-self:end;font-variant-numeric:tabular-nums}
.cvl-desk .fl small{font-size:11.5px;color:var(--faint)}
.cvl-desk .most .bar i{background:var(--leak-bar)}
.cvl-desk .most .fl,.cvl-desk .most .fl small{color:var(--leak);font-weight:600}
.cvl-desk .most em{display:block;font:600 11px/1 var(--sans);background:var(--leak-bg);color:var(--leak);padding:3px 6px;border-radius:6px;margin-top:4px;width:max-content;margin-left:auto}

/* SEO */
.cvl-desk .kline{font-size:13.5px;color:var(--mute);display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px}
.cvl-desk .kline b{font-size:22px;font-weight:650;color:var(--ink);letter-spacing:-.02em;line-height:1.1}
.cvl-desk .kline .ink{color:var(--ink);font-weight:500}
.cvl-desk .up,.cvl-desk .down{display:inline-flex;align-items:center;gap:3px;font:600 12px/1 var(--mono)}
.cvl-desk .up{color:var(--win)}
.cvl-desk .down{color:var(--leak)}
.cvl-desk .tri{width:8px;height:8px;fill:currentColor}
.cvl-desk .rows li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:10px;align-items:center;padding:7px 0;border-top:1px solid var(--line-soft)}
.cvl-desk .rows li:first-of-type{border-top:0}
.cvl-desk .pg{font:400 12.5px/1.3 var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cvl-desk .pg.q{font-family:var(--sans);font-size:14px;font-weight:500}
.cvl-desk .mv{font:400 12px/1.3 var(--mono);color:var(--mute);white-space:nowrap}
.cvl-desk .chg{padding:3px 7px;border-radius:6px;border:1px solid var(--line);min-width:50px;justify-content:center}
.cvl-desk .chg.up{border-color:var(--win-line);background:hsl(120 80% 98%)}
.cvl-desk .chg.down{border-color:var(--leak-line);background:hsl(45 100% 97%)}
[data-mui-color-scheme="dark"] .cvl-desk .chg.up{background:var(--win-bg)}
[data-mui-color-scheme="dark"] .cvl-desk .chg.down{background:var(--leak-bg)}
[data-mui-color-scheme="dark"] .cvl-desk .tag.grow{background:hsl(210 98% 40%)}
.cvl-desk .chg.flat{font:500 12px/1 var(--mono);color:var(--mute);background:var(--paper);display:inline-flex}
.cvl-desk li.flag .pg{font-weight:600}
.cvl-desk li.flag .chg.down{background:var(--leak-bg)}
.cvl-desk .draft{margin-top:14px;padding-top:12px;border-top:1px solid var(--line)}
.cvl-desk .dh{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:600;color:var(--mute);margin-bottom:8px}
.cvl-desk .dh .st{margin-left:auto}
.cvl-desk .serp{font-family:Arial,sans-serif;padding:2px 0 0}
.cvl-desk .serp cite{display:block;font:400 12px/1.3 var(--mono);color:var(--mute)}
.cvl-desk .serp .d-title{font-size:17px;line-height:1.3;color:var(--brand-600);min-height:22px;margin:2px 0}
.cvl-desk .serp .d-desc{font-size:13px;line-height:1.45;color:var(--ink-2);min-height:38px}
.cvl-desk .typing::after{content:"";display:inline-block;width:2px;height:1em;background:var(--ink);margin-left:1px;vertical-align:-.15em;animation:cvl-desk-caret .7s steps(1) infinite}
@keyframes cvl-desk-caret{50%{opacity:0}}
.cvl-desk .da{display:flex;align-items:center;gap:10px;margin-top:10px}
.cvl-desk .da small{font-size:12px;color:var(--faint);line-height:1.35}

/* recordings */
.cvl-desk .pb.rec{padding:0;display:grid;grid-template-columns:minmax(0,320px) minmax(0,1fr)}
.cvl-desk .visits li{padding:9px 16px;border-top:1px solid var(--line-soft);display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 10px;align-items:center;transition:background .3s}
.cvl-desk .visits li:first-of-type{border-top:0}
.cvl-desk .visits li.on{background:var(--brand-50)}
.cvl-desk .visits time{font:400 12px/1.3 var(--mono);color:var(--mute)}
.cvl-desk .visits b{font:500 12.5px/1.3 var(--mono)}
.cvl-desk .visits .flags{grid-column:1/-1;display:flex;gap:6px;flex-wrap:wrap}
.cvl-desk .flagc{font-size:12px;font-weight:500;padding:1px 7px;border-radius:6px;background:var(--leak-bg);color:var(--leak)}
.cvl-desk .flagc.err{background:hsl(0 80% 95%);color:hsl(0 90% 30%)}
.cvl-desk .visits small{grid-column:1/-1;font-size:12.5px;color:var(--faint)}
.cvl-desk .replay{background:var(--paper);border-left:1px solid var(--line-soft);display:flex;gap:18px;padding:12px 18px;align-items:center;min-height:0;min-width:0}
.cvl-desk .phone{height:100%;max-height:200px;min-height:150px;aspect-ratio:9/16.5;border:2px solid var(--ink-2);border-radius:16px;background:var(--card);padding:12px 8px 8px;display:flex;flex-direction:column;gap:6px;flex:none;position:relative}
.cvl-desk .phone i{display:block;height:5px;border-radius:3px;background:var(--line-soft)}
.cvl-desk .phone .row{display:grid;grid-template-columns:20px 1fr;gap:6px;align-items:center}
.cvl-desk .phone .row>b{height:20px;border-radius:4px;background:var(--line-soft)}
.cvl-desk .phone .row span{display:grid;gap:4px}
.cvl-desk .w60{width:60%}.w40{width:40%}.w80{width:80%}
.cvl-desk .cta{margin-top:auto;position:relative;background:var(--ink);color:var(--on-solid);font-size:9.5px;font-weight:600;text-align:center;border-radius:6px;padding:5px 0}
.cvl-desk .tap{position:absolute;left:50%;top:50%;width:14px;height:14px;margin:-7px;border-radius:50%;background:hsl(220 10% 46% / .55);animation:cvl-desk-tap .9s ease-out forwards;pointer-events:none}
@keyframes cvl-desk-tap{0%{transform:scale(.4);opacity:1;box-shadow:0 0 0 0 hsl(45 90% 45% / .9)}100%{transform:scale(1);opacity:0;box-shadow:0 0 0 14px hsl(45 90% 45% / 0)}}
.cvl-desk .rside{min-width:0;flex:1;display:grid;gap:10px;align-content:center}
.cvl-desk .rt{display:flex;align-items:center;gap:8px;font:500 13px var(--mono)}
.cvl-desk .scrub{height:6px;border-radius:999px;background:var(--line);position:relative;overflow:hidden}
.cvl-desk .scrub i{position:absolute;inset:0;transform-origin:left;transform:scaleX(var(--p,0));background:var(--ink-2);border-radius:999px}
.cvl-desk .keys li{font-size:13px;color:var(--ink-2);display:flex;gap:8px;align-items:baseline}
.cvl-desk .keys li.idle{color:var(--faint)}
.cvl-desk .keys .n{font:600 11px var(--mono);color:var(--leak);background:var(--leak-bg);border-radius:6px;padding:1px 6px;white-space:nowrap}
@container (max-width:600px){.cvl-desk .pb.rec{grid-template-columns:1fr;overflow:auto}.cvl-desk .replay{border-left:0;border-top:1px solid var(--line-soft);min-height:190px}}

/* traffic */
.cvl-desk .src li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 10px;padding:8px 0;border-top:1px solid var(--line-soft)}
.cvl-desk .src li:first-of-type{border-top:0}
.cvl-desk .src b{font-weight:500;font-size:14px}
.cvl-desk .src span{font:500 13px var(--mono);font-variant-numeric:tabular-nums}
.cvl-desk .src span small{color:var(--faint);font-size:12px}
.cvl-desk .src .bar{grid-column:1/-1;margin-top:3px}

/* the AIs' cursors, and a finding on its way to the list */
.cvl-desk .cursors{position:absolute;inset:0;pointer-events:none;z-index:28}
.cvl-desk .acur{position:absolute;left:0;top:0;opacity:0;transition:transform .85s var(--ease),opacity .3s;will-change:transform}
.cvl-desk .acur.on{opacity:1}
.cvl-desk .acur svg{width:20px;height:20px;display:block;filter:drop-shadow(0 2px 3px hsl(220 30% 10% / .3))}
.cvl-desk .acur path{stroke:#fff;stroke-width:1.5;stroke-linejoin:round}
.cvl-desk .acur.ask path{fill:var(--brand-500)}
.cvl-desk .acur.cl path{fill:var(--ink)}
.cvl-desk .ctag{position:absolute;left:15px;top:17px;white-space:nowrap;font-size:12px;line-height:1;padding:5px 8px;border-radius:3px 9px 9px 9px;color:var(--on-solid);display:flex;gap:6px;box-shadow:0 5px 12px -5px hsl(220 30% 10% / .45)}
.cvl-desk .ask .ctag{background:var(--brand-500)}
.cvl-desk .cl .ctag{background:var(--ink)}
.cvl-desk .ctag b{font-weight:650}
.cvl-desk .ctag i{font-style:normal;opacity:.88}
.cvl-desk .ctag i:empty{display:none}
.cvl-desk .acur.flip .ctag{left:auto;right:6px;border-radius:9px 3px 9px 9px}
.cvl-desk .flychip{position:fixed;left:0;top:0;z-index:90;pointer-events:none;font:700 12px/1 var(--sans);color:var(--on-solid);padding:7px 11px;border-radius:999px;box-shadow:0 10px 22px -8px hsl(220 30% 10% / .5);white-space:nowrap}
.cvl-desk .flychip.fix{background:var(--fix)}
.cvl-desk .flychip.grow{background:var(--brand-500)}
::view-transition-group(*){animation-duration:.42s;animation-timing-function:cubic-bezier(.16,1,.3,1)}

/* ---------- in the real shell: the app has its own sidebar, top bar and page padding ---------- */
.cvl-desk .work{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:16px;min-height:0;height:max(660px,calc(100dvh - 176px))}
.cvl-desk .stage{padding:0}
.cvl-desk .agents{border:1px solid var(--line);border-radius:12px;overflow:hidden}
.cvl-desk .tag.fix,.cvl-desk .flychip.fix{background:var(--fix-solid)}
[data-mui-color-scheme="dark"] .cvl-desk .mk.cl,[data-mui-color-scheme="dark"] .cvl-desk .pin.cl,[data-mui-color-scheme="dark"] .cvl-desk .cl .ctag,[data-mui-color-scheme="dark"] .cvl-desk .cta{color:var(--bg)}
.cvl-desk .pane[data-here=here]{border-color:var(--brand-400)}
.cvl-desk .it.note{font-size:13.5px;color:var(--mute);padding:7px 0}
.cvl-desk .it.note[role=alert]{color:var(--fix)}
.cvl-desk .fc .add{border:1px solid var(--line);background:var(--card);border-radius:6px;font-size:12.5px;font-weight:600;padding:3px 9px}
.cvl-desk .fc .add:hover{background:var(--paper)}
.cvl-desk .pb:not(.room) .empty{font-size:13.5px;color:var(--mute)}
.cvl-desk .pb:not(.room) .empty[role=alert]{color:var(--fix)}

/* Convertlyft's own mark, pointer and pins (the mockup drew Ask's in the brand blue); a connected AI app's mark */
.cvl-desk .mk.cv{background:var(--brand-500);color:var(--on-solid)}
.cvl-desk .mk.app{background:var(--card);color:var(--mute);box-shadow:inset 0 0 0 1px var(--line)}
.cvl-desk .pres.on.cv{background:var(--brand-50);color:var(--brand-600)}
.cvl-desk .pin.cv{background:var(--brand-500)}
.cvl-desk .acur.cv path{fill:var(--brand-500)}
.cvl-desk .cv .ctag{background:var(--brand-500)}
.cvl-desk .ag[data-agent=app] button{cursor:default}
.cvl-desk .ag[data-agent=app] button:hover{background:none}
.cvl-desk .replay-empty{grid-column:1/-1;padding:12px 16px}
.cvl-desk .send:disabled{opacity:.45}
.cvl-desk .fc .note{font-size:12.5px;color:var(--fix);margin-top:6px;font-weight:400}

/* a narrow pane on a computer: the title keeps the room, the dates move to the pane's last line */
@media (min-width:900px){@container (max-width:560px){.cvl-desk .pres.on{font-size:0;gap:0;padding:3px}.cvl-desk .pres.on::after{display:none}}}
@media (min-width:900px){@container (max-width:480px){.cvl-desk .pt small{display:none}.cvl-desk .ptag{font-size:0;width:9px;height:9px;padding:0;background:var(--brand-400);border:0}.cvl-desk .pres.was{font-size:0;gap:0;padding:3px}}}

/* ---------- smaller screens ---------- */
@media (max-width:1279px){.cvl-desk .work{grid-template-columns:minmax(0,1fr) 328px}}
@media (max-width:899px){
  .cvl-desk .work{display:flex;flex-direction:column;height:auto;gap:0}
  .cvl-desk .stage,.cvl-desk .agents{display:contents}
  /* CVL-942: the title row opens up so the worksheet tabs sit right above the panes */
  .cvl-desk .titlebar{display:contents}
  .cvl-desk .titlebar h1{order:1;width:100%;margin:4px 0 8px}
  .cvl-desk .tally{order:1;margin:0 0 8px;gap:12px}
  .cvl-desk .pmenu{order:1;align-self:flex-end;margin:0 0 12px}
  .cvl-desk .answer{order:2;margin:0 0 12px;align-items:flex-start}
  .cvl-desk .answer p{font-size:17px}
  .cvl-desk .composer{order:3;border:1px solid var(--line);border-radius:12px;margin:0 0 12px}
  .cvl-desk .ag-list{order:4;margin:0 0 12px;border:1px solid var(--line);border-radius:12px;background:var(--card);max-height:none;overflow:visible}
  .cvl-desk .sheets,.cvl-desk .titlebar.many .sheets{order:5;margin:0 0 10px;flex-wrap:wrap}
  .cvl-desk .tabs{flex-wrap:wrap;overflow:visible}
  .cvl-desk .tab [role=tab]{height:40px}
  .cvl-desk .tab-add{width:40px;height:40px}
  .cvl-desk .tab-x{width:36px;height:36px;opacity:1}
  .cvl-desk .desk-wrap{order:5;margin:0 0 8px;flex:none}
  .cvl-desk .desk,.cvl-desk .desk[data-n]{display:flex;flex-direction:column;height:auto}
  .cvl-desk .pane{max-height:none}
  .cvl-desk .pane.max{position:relative}
  .cvl-desk .pb{overflow:visible}
  .cvl-desk .grip,.cvl-desk .pbtn[data-act=max],.cvl-desk .psize{display:none}
  .cvl-desk .desk-wrap[data-scroll]{overflow:visible;container-type:normal}
  .cvl-desk .ph{cursor:default;padding-left:14px;min-height:46px;touch-action:auto}
  .cvl-desk .pbtn{width:44px;height:44px}
  .cvl-desk .pt{flex-wrap:wrap;gap:0 8px}
  .cvl-desk .fhead,.cvl-desk .fun li{grid-template-columns:22px minmax(0,1fr) 58px 84px;gap:8px}
  .cvl-desk .st-head{order:6;border:1px solid var(--line);border-bottom:0;border-radius:12px 12px 0 0;margin-top:8px;padding-top:16px;background:var(--card)}
  .cvl-desk .stream{order:7;overflow:visible;background:var(--card);min-height:120px;border:1px solid var(--line);border-top:0;border-radius:0 0 12px 12px}
  .cvl-desk .foot{display:none}
  .cvl-desk .starters{flex-wrap:wrap}
  .cvl-desk .ag button,.cvl-desk .starters button{min-height:44px}
  .cvl-desk .seg button{min-height:36px;padding:3px 12px}
  .cvl-desk .send{width:44px;height:44px}
  .cvl-desk .lnk{min-height:32px}
  .cvl-desk .cursors{display:none}
  .cvl-desk .rows li{grid-template-columns:minmax(0,1fr) auto}
  .cvl-desk .rows .mv{display:none}
}
@media (prefers-reduced-motion:reduce){
  .cvl-desk .acur{transition:opacity .2s}
  .cvl-desk .it,.cvl-desk .tab.new,.cvl-desk .pin,.cvl-desk .read,.cvl-desk .answer p.swap,.cvl-desk .bdg.bump,.cvl-desk .pane.flash{animation:none}
  .cvl-desk .dot.live,.cvl-desk .pres.on::after,.cvl-desk .tm::before,.cvl-desk .typing::after{animation:none}
}
`;
