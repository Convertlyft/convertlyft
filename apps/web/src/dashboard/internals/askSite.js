// Owner decision 1 (2026-11-01): THE PER-SITE ASK SWITCH, as the dashboard reads it. A build with VITE_ASK=1 shows Ask on
// every site (askSwitch.js); otherwise GET /connect/ask/on answers for each site, from the same function the start
// route refuses by (packages/db/src/ask-switch.ts askOnFor), so the pane shows exactly where a turn may start.
// Asked once per site per page load; anything but a clean { on: true } is off.
import * as React from 'react';
import { askEnabled } from './askSwitch';
import { loadAsk } from './askLoader';
import { connectCall } from './connect-call';

const asked = new Map();

/** Whether Ask is on for this site: a promise, the same one for every caller of one site in one page load. */
export function askOnHere(ws, call = connectCall) {
  if (askEnabled()) return Promise.resolve(true);
  if (!ws) return Promise.resolve(false);
  if (!asked.has(ws)) {
    asked.set(ws, call(`/connect/ask/on?ws=${encodeURIComponent(ws)}`).then((r) => r?.status === 200 && r.body?.on === true, () => false));
  }
  return asked.get(ws);
}

let anySite = null;
/**
 * Whether Ask is on for ANY of this person's sites (GET /connect/ask/on with no ws): asked once per page load. Nothing
 * waits for it before the first paint (review by Orch: one site has Ask; no customer waits a round trip for it).
 */
export function askOnAnySite(call = connectCall) {
  if (askEnabled()) return Promise.resolve(true);
  anySite ??= call('/connect/ask/on').then((r) => r?.status === 200 && r.body?.on === true, () => false);
  return anySite;
}

let ready = false;
/**
 * Whether the Ask runtime may mount on this render without waiting for the network: a VITE_ASK build (the runtime then
 * waits for its chunk, as C5 always has), or "on for one of my sites" already answered yes with the Ask chunk here.
 */
export function askReadyNow() {
  return askEnabled() || ready;
}

/** True once Ask is on for one of this person's sites AND the Ask chunk is here (it is fetched only then); else false. */
export function askReady(call = connectCall) {
  return askOnAnySite(call).then((on) => on && loadAsk().then((bundle) => (ready = Boolean(bundle))));
}

/**
 * The site's answer, false until it arrives (true at once on a VITE_ASK build). `ask` false asks nothing: a seat that
 * may not start a turn (CVL-388 S7) fires no read it cannot use, and stays off.
 */
export function useAskOn(ws, ask = true) {
  const [on, setOn] = React.useState(() => askEnabled());
  React.useEffect(() => {
    let live = true;
    setOn(askEnabled());
    if (ask) askOnHere(ws).then((v) => { if (live) setOn(v); });
    return () => { live = false; };
  }, [ws, ask]);
  return on;
}

/** Forget every answer: start-early calls it when nobody is signed in, so none outlives the sign-in screen. */
export function forgetAskOn() {
  asked.clear();
  anySite = null;
  ready = false;
}
