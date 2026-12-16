// Funnel: each move between steps shows the live site's sentence for that move.
const gaps = document.querySelectorAll('.gap');
const readout = document.getElementById('readout');
gaps.forEach((g) => g.setAttribute('aria-label', g.dataset.t));
gaps.forEach((gap) => gap.addEventListener('click', () => {
  gaps.forEach((g) => g.setAttribute('aria-pressed', String(g === gap)));
  readout.textContent = gap.dataset.t;
  if (gap.hasAttribute('data-leak')) {
    const tag = document.createElement('span');
    tag.className = 'leak-tag';
    tag.textContent = 'Most lost';
    readout.prepend(tag, ' ');
  }
}));

// Demo to-do: same wording as the app. It stays on "checking": the demo never fakes a next check.
document.querySelectorAll('.fixit').forEach((b) => b.addEventListener('click', () => {
  const on = b.getAttribute('aria-pressed') !== 'true';
  b.setAttribute('aria-pressed', String(on));
  b.textContent = on ? 'Fixed — checking' : 'I fixed it';
}));

// Copy buttons
document.querySelectorAll('.copy').forEach((b) => b.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
    b.textContent = 'Copied';
  } catch {
    b.textContent = 'Select it';
  }
  setTimeout(() => { b.textContent = 'Copy'; }, 1600);
}));

// CVL-820 (owner, 6 Nov): the stats card is a live ticker. The build wrote real figures into the page; while the tab is
// visible this reads them again once a minute (GET /api/public/platform-stats, events, websites and audits read every
// 5 minutes, visits every hour). A figure that went up counts up from the old to the new (about 1.5 s, in its own unit:
// events and visits by the thousand) and the card flashes green once (colour and glow only: global.css .stats.flash);
// the first read flashes once too. Between reads every figure shown is the last real one; a lower read (an older cached
// copy) is never shown. Reduced motion: the number just swaps, no flash. Tabular figures keep the width while it counts,
// and the build gave each figure room for one more digit. The note: "Updated 14:40 UTC" on the same UTC day as now, with
// the day when it differs ("Updated 6 Nov, 23:55 UTC", as the build writes it); it never gets narrower, so nothing moves.
{
  const card = document.querySelector('section[data-platform-stats]:not([hidden])');
  const tiles = card ? [...card.querySelectorAll('b[data-stat]')] : [];
  if (tiles.length) {
    const SHOWN = /^[1-9]\d{0,2}(,\d{3})*\+$/;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const note = card.querySelector('[data-stats-asof]');
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const line = (at) => {
      const m = /^(\d{4}-(\d{2})-(\d{2}))T(\d{2}:\d{2})Z$/.exec(String(at ?? ''));
      if (!m || !MONTHS[m[2] - 1]) return '';
      return m[1] === new Date().toISOString().slice(0, 10) ? `Updated ${m[4]} UTC` : `Updated ${Number(m[3])} ${MONTHS[m[2] - 1]}, ${m[4]} UTC`;
    };
    const value = (text) => Number(String(text).replace(/\D/g, ''));
    const show = (n) => `${n.toLocaleString('en-US')}+`;
    const count = (b, from, to) => {
      if (still) { b.textContent = show(to); return; }
      const unit = from % 1000 || to % 1000 ? 1 : 1000;
      const start = performance.now();
      const frame = (t) => {
        const k = Math.min(1, (t - start) / 1500);
        b.textContent = show(k < 1 ? from + Math.floor(((to - from) * (1 - (1 - k) ** 3)) / unit) * unit : to);
        if (k < 1) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    };
    let first = true;
    const read = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/public/platform-stats');
        const stats = res.ok ? await res.json() : null;
        if (!tiles.every((b) => SHOWN.test(String(stats?.[b.dataset.stat]?.display ?? '')))) return;
        // A lower figure means an older cached copy: its figures and its time are both behind, so none of it is shown.
        if (tiles.some((b) => value(stats[b.dataset.stat].display) < value(b.textContent))) return;
        let rose = false;
        for (const b of tiles) {
          const from = value(b.textContent);
          const to = value(stats[b.dataset.stat].display);
          if (to > from) { rose = true; count(b, from, to); }
        }
        const said = line(stats.updated_at);
        if (note && said) {
          // On a computer the note ends a flex row: held at its width, a shorter note (the day dropped) moves no tile.
          // ponytail: a longer one (the day back, a stale endpoint into another day) still moves the row once.
          if (matchMedia('(min-width: 861px)').matches) note.parentElement.style.minWidth = `${note.parentElement.getBoundingClientRect().width}px`;
          note.textContent = said;
        }
        if ((rose || first) && !still) { card.classList.remove('flash'); void card.offsetWidth; card.classList.add('flash'); }
        first = false;
      } catch { /* the figures already shown stay */ }
    };
    read();
    setInterval(read, 60_000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) read(); });
  }
}
