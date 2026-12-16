// CVL-482 1.11 (owner Q8): ONE EVENT counts phone against computer use of the SEO room, so the phone work (the "⋯"
// menus, 44 px taps, Slice 3's tables) is sized by real use. Sent through the app's own Convertlyft tag, the same path
// the upgrade prompts use (internals/upgrade-prompt-track.js: window.convertlyft.track; prod only, nothing on staging
// or local). Once per device kind per browser session. It carries the device kind and nothing else: no person, no
// workspace, no address.
import * as React from 'react';
import { sendUpgradeEvent } from '../../internals/upgrade-prompt-track';

export const SEO_USE_EVENT = 'seo_room_use';
const KEY = 'cvl_seo_use:';
const sentThisPage = new Set();

/** Sends { device } once per device kind per session. Never throws. */
export function noteSeoRoomUse(device, { win = /** @type {any} */ (globalThis.window), send = sendUpgradeEvent } = {}) {
  if (sentThisPage.has(device)) return false;
  sentThisPage.add(device);
  try {
    if (win?.sessionStorage?.getItem(KEY + device) === '1') return false;
    win?.sessionStorage?.setItem(KEY + device, '1');
  } catch { /* storage refused: once per page view */ }
  void send(SEO_USE_EVENT, { device }, { win });
  return true;
}

/** The room calls this with whether it is drawn for a phone (the room's own breakpoint, under 600 px). */
export function useSeoRoomUse(phone) {
  React.useEffect(() => { noteSeoRoomUse(phone ? 'phone' : 'computer'); }, [phone]);
}

/** Tests only. */
export function resetSeoRoomUse() { sentThisPage.clear(); }
