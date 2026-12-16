// CVL-942 — the "AI at work" room's later rules (deskStyles.js reached its size cap): the This week plan, the dock at
// the worksheet's foot (persona round 2, 17 Nov), and the title row that folds its words away on a narrow desk.
export const DESK_MORE_CSS = `
.cvl-desk .plan ol{margin:0;padding:0;list-style:none;display:flex;flex-direction:column}
.cvl-desk .plan li{display:grid;grid-template-columns:24px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--line-soft)}
.cvl-desk .plan li:last-child{border-bottom:0}
.cvl-desk .plan .n{width:24px;height:24px;border-radius:50%;display:grid;place-items:center;font:600 12px/1 var(--mono);background:var(--brand-50);color:var(--brand-600)}
.cvl-desk .plan .what b{display:block;font-size:14.5px;font-weight:600;line-height:1.35}
.cvl-desk .plan .what small{display:block;font-size:12.5px;color:var(--mute);margin-top:2px}
.cvl-desk .plan .acts{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end}
.cvl-desk .plan .acts .lnk{margin-left:4px}
.cvl-desk .plan .all{margin:8px 0 0}
/* ux3: one line each, whole on hover, so three rows fit a laptop's pane */
.cvl-desk .plan li{padding:7px 0}
.cvl-desk .plan .what{min-width:0}
.cvl-desk .plan .what b,.cvl-desk .plan .what small{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
/* rc4 M5: the note takes the footer's place, so no row moves when it comes */
.cvl-desk .plan-foot{display:flex;align-items:center;gap:8px;min-height:28px;margin-top:4px}
.cvl-desk .plan-foot .all{margin:0}
.cvl-desk .plan-note{margin:0;font-size:12.5px;color:var(--mute)}
.cvl-desk .plan-note:empty{display:none}
.cvl-desk .plan .btn[aria-disabled=true]{opacity:.55;cursor:default}

/* ui-7: the headline keeps two lines' height, so the panes do not move each time it changes */
.cvl-desk .answer p{min-height:2.6em;display:flex;align-items:center}

/* ui-3 / ui-10 / ss2-1: on a narrow desk the counts keep their numbers and dots; their words stay for a screen reader */
.cvl-desk .stage{container:desk-stage/inline-size}
.cvl-desk .titlebar{flex-wrap:wrap;row-gap:10px}
.cvl-desk .titlebar:not(.many) .sheets{flex:0 0 auto}
@container desk-stage (max-width:768px){
  .cvl-desk .tally{gap:12px}
  .cvl-desk .tally .tl{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
}

/* ui-5: past two rows the first two keep the heights they had (the desk's own 1.25 : .75), so a pane put on below
   does not shrink the panes in view; the rows after them are half the desk each */
@media (min-width:900px){.cvl-desk .desk[data-scroll]{grid-template-rows:calc((100cqh - 16px) * .625) calc((100cqh - 16px) * .375)}}

/* the dock: where Convertlyft is when that is out of view, and the Undo after a take-off or a close */
.cvl-desk .dock{position:absolute;left:24px;right:24px;bottom:36px;z-index:40;display:flex;flex-direction:column;align-items:center;gap:8px;pointer-events:none}
.cvl-desk .dock>*{pointer-events:auto}
.cvl-desk .edge button{display:flex;align-items:center;gap:8px;min-height:32px;padding:0 14px;border-radius:999px;border:1px solid var(--brand-400);background:var(--card);color:var(--brand-600);font-size:13px;font-weight:600;cursor:pointer;box-shadow:0 8px 22px -10px hsl(220 30% 10% / .35);animation:cvl-desk-swap .3s var(--ease)}
.cvl-desk .edge button:hover{background:var(--brand-50)}
.cvl-desk .toast .undo{margin:0;padding:8px 8px 8px 14px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:13px;max-width:min(560px,100%);box-shadow:0 10px 26px -10px hsl(220 30% 10% / .45)}
.cvl-desk .toast .lnk{font-weight:600}
.cvl-desk .it .times{margin-left:6px;font:600 12px var(--mono);color:var(--faint)}
/* ui3 B1: on a phone (and at 200% zoom) the bottom bar is 64px tall and over everything; the dock sits above it */
@media (max-width:899px){.cvl-desk .dock{position:fixed;left:16px;right:16px;bottom:calc(64px + 12px + env(safe-area-inset-bottom));z-index:1101}}
/* ui3 M4: a worksheet that scrolls keeps room under its last row, so nothing has to stay under the dock */
@media (min-width:900px){.cvl-desk .desk[data-scroll]{padding-bottom:56px}.cvl-desk .desk-wrap[data-scroll]{scroll-padding-bottom:56px}}
/* ui3 M3: a narrow desk keeps three lines for the headline */
@container desk-stage (max-width:600px){.cvl-desk .answer p{min-height:3.9em}}
@media (prefers-reduced-motion:reduce){.cvl-desk .edge button{animation:none}}

/* CVL-942 (owner, 18 Nov; "beside your work"): a content brief between the worksheet and Convertlyft's panel. The
   worksheet narrows and stays usable; on a phone the brief is a sheet over the page. */
.cvl-desk .work [data-panel]>div>.with-brief{flex:1 1 auto;min-width:0;min-height:0;display:flex;gap:16px}
.cvl-desk .with-brief>.stage{flex:1 1 auto;min-width:0}
.cvl-desk .bpane{flex:0 0 clamp(360px,44%,520px);display:flex;flex-direction:column;min-width:0;min-height:0;margin-bottom:24px;background:var(--card);border:1px solid var(--brand-400);border-radius:14px;box-shadow:0 10px 28px -14px hsl(220 30% 10% / .3);overflow:hidden;animation:cvl-desk-swap .3s var(--ease)}
.cvl-desk .bpane .bh{position:relative;padding:14px 16px 12px;border-bottom:1px solid var(--line)}
.cvl-desk .bpane .kick,.cvl-desk .bpane h2{padding-right:64px}
.cvl-desk .bpane .kick{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--brand-600)}
.cvl-desk .bpane h2{margin:2px 0 4px;font-size:19px;line-height:1.25;font-weight:600;overflow-wrap:anywhere;outline:none}
.cvl-desk .bpane .meta{font-size:12.5px;color:var(--mute)}
.cvl-desk .bpane .acts{display:flex;gap:6px;margin-top:10px;flex-wrap:wrap;align-items:center}
.cvl-desk .bpane .acts .bbtn{display:flex;gap:6px;margin-left:auto}
.cvl-desk .bpane .btn.pri{background:var(--brand-500);border-color:var(--brand-500);color:var(--on-solid);font-weight:600}
.cvl-desk .bpane .btn.pri:hover{background:var(--brand-600)}
.cvl-desk .bpane .bx{position:absolute;top:8px;right:8px;display:flex;gap:2px}
.cvl-desk .bpane .bx button{width:32px;height:32px;border:0;border-radius:8px;background:none;color:var(--mute);font-size:18px;line-height:1;display:grid;place-items:center}
.cvl-desk .bpane .bx button:hover{background:var(--paper);color:var(--ink)}
.cvl-desk .bpane .chip{display:inline-flex;align-items:center;font-size:11.5px;font-weight:600;border-radius:999px;padding:2px 8px;white-space:nowrap}
.cvl-desk .bpane .chip.warn{background:var(--leak-bg);color:var(--leak)}
.cvl-desk .bpane .chip.ok{background:var(--win-bg);color:var(--win)}
.cvl-desk .bpane .chip.src{background:var(--paper);color:var(--mute);font-size:11px;font-weight:500;white-space:normal;text-align:right;max-width:9.5em}
.cvl-desk .bpane .toc,.cvl-desk .bpane .btabs{display:flex;gap:2px;padding:6px 10px;border-bottom:1px solid var(--line);overflow-x:auto;scrollbar-width:none;flex:none}
.cvl-desk .bpane .toc button{font-size:12.5px;padding:4px 8px;border:0;border-radius:6px;background:none;color:var(--mute);white-space:nowrap}
.cvl-desk .bpane .toc button:hover{background:var(--brand-50);color:var(--brand-600)}
.cvl-desk .bpane .btabs{padding:0 12px;gap:4px}
.cvl-desk .bpane .btabs button{padding:9px 8px 7px;border:0;border-bottom:2px solid transparent;background:none;font-size:13.5px;font-weight:600;color:var(--mute)}
.cvl-desk .bpane .btabs button[aria-selected=true]{color:var(--brand-600);border-bottom-color:var(--brand-400)}
.cvl-desk .bpane .bb{overflow:auto;padding:0 16px 16px;flex:1;min-height:0;overscroll-behavior:contain}
.cvl-desk .bpane .bb.pb.room{padding:12px 16px 16px}
.cvl-desk .bpane .sec{padding:14px 0;border-bottom:1px solid var(--line-soft);scroll-margin-top:2px}
.cvl-desk .bpane .sec:last-child{border-bottom:0}
.cvl-desk .bpane .sec.pb.room{padding:14px 0 0}
.cvl-desk .bpane .sec h3{margin:0 0 8px;font-size:14px;font-weight:600}
.cvl-desk .bpane .why li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:start;padding:5px 0;font-size:13.5px;line-height:1.45}
.cvl-desk .bpane .serp{border:1px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--card)}
.cvl-desk .bpane .serp .u{font-size:12px;color:var(--ink-2);overflow-wrap:anywhere}
.cvl-desk .bpane .serp .u small{font-size:12px;color:var(--mute)}
.cvl-desk .bpane .serp .t{color:var(--brand-600);font-size:17px;line-height:1.3;margin:3px 0 2px;overflow-wrap:anywhere}
.cvl-desk .bpane .serp .d{font-size:13px;line-height:1.45;color:var(--mute);overflow-wrap:anywhere}
.cvl-desk .bpane .f{margin-top:12px}
.cvl-desk .bpane .f .lbl{display:block;font-size:12px;font-weight:600;color:var(--mute);margin-bottom:4px}
.cvl-desk .bpane .f .box{border:1px solid var(--line);border-radius:8px;padding:7px 9px;font-size:13.5px;line-height:1.45;overflow-wrap:anywhere}
.cvl-desk .bpane .f .hint{display:flex;gap:4px 12px;flex-wrap:wrap;font-size:12px;margin-top:4px;color:var(--mute)}
.cvl-desk .bpane .ok{color:var(--win)}
.cvl-desk .bpane .warn{color:var(--leak)}
.cvl-desk .bpane .note{font-size:12px;line-height:1.45;color:var(--mute);margin-top:8px}
.cvl-desk .bpane .ol li{display:flex;gap:8px;align-items:baseline;padding:4px 0;font-size:13.5px;border-bottom:1px dashed var(--line-soft)}
.cvl-desk .bpane .ol li:last-child{border-bottom:0}
.cvl-desk .bpane .ol .n{font:600 11px var(--mono);color:var(--faint);width:22px;flex:none}
.cvl-desk .bpane .ol .h1{font-weight:700}
.cvl-desk .bpane .ol .chip{margin-left:auto;flex:none}
.cvl-desk .bpane .qs{list-style:decimal;padding-left:20px}
.cvl-desk .bpane .qs li{padding:2px 0;font-size:13.5px}
.cvl-desk .bpane .kw li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:10px;align-items:center;min-height:34px;font-size:13.5px}
.cvl-desk .bpane .kw .v{font:12px var(--mono);color:var(--mute)}
.cvl-desk .bpane .kw .kwa{display:flex;gap:12px}
.cvl-desk .bpane .kw .lnk{margin-left:0}
.cvl-desk .bpane [data-draft-grid]{grid-template-columns:minmax(0,1fr)}
.cvl-desk .bpane .fills li{padding:3px 0;font-size:13.5px;color:var(--leak);overflow-wrap:anywhere}
@media (max-width:899px){
  .cvl-desk .with-brief{display:contents}
  .cvl-desk .bpane{position:fixed;inset:0;z-index:1300;margin:0;border:0;border-radius:0}
}
@media (prefers-reduced-motion:reduce){.cvl-desk .bpane{animation:none}}
/* its card in What they did: the step while it is made */
.cvl-desk .it.brief .fc p.bstep{font-size:12.5px;font-weight:500;color:var(--mute);margin-top:4px}
.cvl-desk .it.brief .bbar{display:block;height:4px;background:var(--line-soft);border-radius:4px;margin-top:8px;overflow:hidden}
.cvl-desk .it.brief .bbar i{display:block;height:100%;background:var(--brand-400);transition:width .4s var(--ease)}
.cvl-desk .it.brief .ff .add{margin-left:auto}
`;
