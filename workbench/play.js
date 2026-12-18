// The replay page: one visit's recording (/play.html?ws=<site>&session=<visit>), played by the product's own player
// (player.js). The workbench reads the recording on its server (rec.mjs); this page only shows it.
import { fetchRecording, mountPlayer } from './player.js';

const $ = (id) => document.getElementById(id);
const args = new URLSearchParams(location.search);
const ws = args.get('ws') || '', session = args.get('session') || '';
const SPEEDS = [1, 2, 4, 8];
const MARK_WORDS = { click: 'Click', rage: 'Rage click', dead: 'Dead click', error: 'Error', page: 'New page', input: 'Typing', skipped: 'Skipped' };
const MARKED = new Set(['rage', 'dead', 'error', 'page']); // clicks and typing are too many to tick: the player shows them as they happen

/** m:ss, or h:mm:ss past an hour. */
export const clock = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
};

let timeline = null, playing = false, speed = 1, skip = true, dragging = false;

const fail = (text) => {
  $('stage').setAttribute('aria-busy', 'false');
  $('problem').textContent = text;
  $('problem').hidden = false;
};

function showPlaying(on) {
  playing = on;
  $('play').setAttribute('aria-label', on ? 'Pause' : 'Play');
  $('play').querySelector('use').setAttribute('href', on ? '#i-pause' : '#i-play');
}

function pageAt(t) {
  const pages = timeline?.pages ?? [];
  let at = 0;
  for (let i = 0; i < pages.length; i++) if (pages[i].start <= t) at = i;
  return { n: at + 1, of: pages.length, url: pages[at]?.url ?? '' };
}

function where(t) {
  const p = pageAt(t);
  let path = p.url;
  try { path = new URL(p.url).pathname; } catch { /* the address as recorded */ }
  $('where').textContent = `Visit ${session.slice(0, 8)}… · page ${p.n} of ${p.of}${path ? ` · ${path}` : ''}`;
}

function drawMarks() {
  const d = timeline.duration || 1;
  $('marks').replaceChildren(...timeline.markers.filter((m) => MARKED.has(m.kind)).map((m) => {
    const tick = document.createElement('span');
    tick.className = `pl-mark pl-mark-${m.kind}`;
    tick.style.left = `${(100 * m.t) / d}%`;
    tick.title = `${MARK_WORDS[m.kind]} at ${clock(m.t)}${m.label ? `: ${m.label}` : ''}`;
    return tick;
  }));
}

function controls(player) {
  $('controls').hidden = false;
  $('play').onclick = () => player.send({ type: playing ? 'pause' : 'play' });
  $('seek').max = String(timeline.duration);
  $('seek').oninput = () => { dragging = true; $('time').textContent = `${clock(Number($('seek').value))} / ${clock(timeline.duration)}`; };
  $('seek').onchange = () => { dragging = false; player.send({ type: 'seek', t: Number($('seek').value) }); };
  $('speed').replaceChildren(...SPEEDS.map((n) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = `${n}×`;
    b.setAttribute('aria-pressed', String(n === speed));
    b.onclick = () => {
      speed = n;
      player.send({ type: 'speed', speed: n });
      for (const x of $('speed').children) x.setAttribute('aria-pressed', String(x === b));
    };
    return b;
  }));
  $('skip').onclick = () => {
    skip = !skip;
    $('skip').setAttribute('aria-pressed', String(skip));
    player.send({ type: 'skip', on: skip });
  };
  // Space plays and pauses, as in a video player; not while a control has the keyboard (it has its own Space).
  addEventListener('keydown', (e) => {
    if (e.key !== ' ' || e.target.closest?.('button, input, select')) return;
    e.preventDefault();
    $('play').click();
  });
  drawMarks();
  where(0);
}

async function start() {
  if (!ws || !session) return fail('This address names no recording. Open one from a person or a funnel step in the workbench.');
  let rec;
  try {
    rec = await fetchRecording(ws, session);
  } catch (e) {
    return fail(e.message);
  }
  if (!rec.uploads?.length) return fail('This recording holds no pages to play.');
  const player = mountPlayer($('stage'), (msg) => {
    if (msg.type === 'ready') {
      timeline = msg.timeline;
      $('stage').setAttribute('aria-busy', 'false');
      if (!timeline?.pages?.length) return fail('The visit left before its page was recorded, so there is nothing to show.');
      controls(player);
      player.send({ type: 'skip', on: skip });
      if (rec.meta?.missing_stylesheets) $('where').after(Object.assign(document.createElement('p'), { className: 'faint pl-note', textContent: 'Some of the page\'s stylesheets are no longer stored, so it may look unstyled.' }));
    } else if (msg.type === 'time') {
      showPlaying(Boolean(msg.playing));
      if (!dragging && timeline) {
        $('seek').value = String(msg.t);
        $('time').textContent = `${clock(msg.t)} / ${clock(timeline.duration)}`;
        where(msg.t);
      }
    } else if (msg.type === 'failed') {
      fail(`The player stopped: ${msg.error}`);
    }
  });
  player.send({ type: 'load', uploads: rec.uploads, at: 0, ws, assetToken: rec.assetToken ?? null, assetOrigin: location.origin });
}

start();
