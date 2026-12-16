// CVL-994 B6: the Edits pane. A preview made here, by the terminal or by Ask waits 15 minutes to be applied; the owner,
// signed in with the data_edit right, applies it after saying yes to its numbers, and can undo it later. Applied edits
// are listed with who approved them, when, and what was put back on undo. Nothing here works on sample data.
import { h } from './dom.js';
import { toHash } from './state.js';
import * as F from './format.js';

let box = null, get = null, data = null, problem = null, busy = false;

export function initEdits(el, getCtx) { box = el; get = getCtx; }

export async function refreshEdits() {
  try {
    const r = await fetch(`/api/edits?question=${encodeURIComponent(toHash(get().state))}`);
    data = await r.json();
    problem = r.ok ? null : data.error || 'The edits did not load.';
  } catch { problem = 'The edits did not load.'; }
  draw();
}

const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(async (r) => { const b = await r.json(); if (!r.ok) throw new Error(b.error || 'Nothing was changed.'); return b; });
const when = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

async function act(path, body, ask) {
  if (busy || !confirm(ask)) return;
  busy = true;
  try { await post(path, { ...body, yes: true }); problem = null; } catch (e) { problem = e.message; }
  busy = false;
  await refreshEdits();
}

function draw() {
  if (!box) return;
  const live = get().state?.src === 'live';
  const kids = [h('h2', { class: 'side-title' }, 'Edits')];
  if (problem) kids.push(h('p', { class: 'side-problem', role: 'alert' }, problem));
  if (!live) kids.push(h('p', {}, 'Edits change past visits of a live site. Switch to live data and pick a site, then preview a change (wb preview, or ask).'));
  else if (data) {
    if (!data.ready) kids.push(h('p', {}, 'Applying edits needs the editor login on this machine, which is not there yet. Previews still work.'));
    else if (!data.can) kids.push(h('p', {}, 'Applying or undoing an edit needs the data_edit right: open the workbench on its public address, signed in with an allowed address.'));
    kids.push(h('h3', {}, 'Waiting to be applied'));
    if (!data.pending.length) kids.push(h('p', { class: 'muted' }, 'No preview in the last 15 minutes for this site.'));
    for (const p of data.pending) {
      kids.push(h('div', { class: 'edit-card' },
        h('p', {}, p.sentence),
        h('p', { class: 'muted' }, `${F.int(p.n)} visits · previewed ${when(p.at)} UTC`),
        h('button', { class: 'btn', type: 'button', disabled: !data.ready || !data.can || busy,
          onclick: () => act('/api/edit/apply', { id: p.id },
            `Apply this edit to ${F.int(p.n)} past visits of ${p.site}?\n\n${p.sentence}\n\nIt changes stored visits now. You can undo it from this pane.`) }, `Apply to ${F.int(p.n)} visits`)));
    }
    kids.push(h('h3', {}, 'Applied'));
    if (!data.done.length) kids.push(h('p', { class: 'muted' }, 'No edit on this site yet.'));
    for (const d of data.done) {
      const undone = d.undone_at
        ? `Undone ${when(d.undone_at)} UTC by ${d.undone_by}: ${F.int(d.restored)} visits put back${d.skipped ? `, ${F.int(d.skipped)} changed since and left as they were` : ''}.`
        : null;
      kids.push(h('div', { class: 'edit-card' },
        h('p', {}, d.sentence),
        h('p', { class: 'muted' }, `${F.int(d.visits)} visits, ${F.int(d.events)} events · applied ${when(d.applied_at)} UTC by ${d.approved_by}`),
        undone ? h('p', { class: 'muted' }, undone)
          : h('button', { class: 'btn btn-quiet', type: 'button', disabled: !data.ready || !data.can || busy,
            onclick: () => act('/api/edit/undo', { edit_id: d.id }, `Undo this edit?\n\n${d.sentence}\n\nVisits changed since keep their new values.`) }, 'Undo')));
    }
  }
  box.replaceChildren(...kids);
}
