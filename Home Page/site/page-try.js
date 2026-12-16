
// /try (CVL-388 S34): the frame is the real dashboard built at /demo/ on sample data. Reset reloads it
// at Home; "Show me how" walks five places, one sentence each; nothing here is needed to explore.
(function () {
  const WS = '00000000-0000-4000-8000-00000000de00';
  const frame = document.getElementById('demoFrame');
  const shell = document.getElementById('demoShell');
  const go = (hash) => { shell.classList.add('open'); frame.src = '/demo#' + hash; };
  document.getElementById('demoOpen').addEventListener('click', function () { go('/?ws=' + WS); });
  const STOPS = [
    ['Home', 'What needs you first, then visits and sales for the week.', '/?ws=' + WS],
    ['What to do', 'One list, broken things first, each with the numbers behind it.', '/insights?ws=' + WS],
    ['Show me', 'Open a to-do and press Show me: it goes straight to the evidence.', '/insights?ws=' + WS + '&focus=td-rec'],
    ['Recordings', 'Watch the visits behind it, the ones worth watching first.', '/replays?ws=' + WS],
    ['Connect your AI', 'Ask Claude, ChatGPT or Cursor about your own site, with its own address.', '/connected-apps?ws=' + WS],
  ];
  const card = document.getElementById('demoGuideCard');
  const toggle = document.getElementById('demoGuide');
  let at = 0;
  const show = (i) => {
    at = Math.max(0, Math.min(STOPS.length - 1, i));
    const s = STOPS[at];
    document.getElementById('demoStepTitle').textContent = (at + 1) + ' · ' + s[0] + ':';
    document.getElementById('demoStepText').textContent = s[1];
    document.getElementById('demoStepCount').textContent = (at + 1) + ' of ' + STOPS.length;
    document.getElementById('demoBack').disabled = at === 0;
    document.getElementById('demoNext').textContent = at === STOPS.length - 1 ? 'Done' : 'Next';
    go(s[2]);
  };
  toggle.addEventListener('click', function () {
    const on = !card.classList.contains('on');
    card.classList.toggle('on', on);
    toggle.setAttribute('aria-expanded', String(on));
    if (on) show(0);
  });
  document.getElementById('demoBack').addEventListener('click', function () { show(at - 1); });
  document.getElementById('demoNext').addEventListener('click', function () {
    if (at === STOPS.length - 1) { card.classList.remove('on'); toggle.setAttribute('aria-expanded', 'false'); return; }
    show(at + 1);
  });
  document.getElementById('demoReset').addEventListener('click', function () {
    // A new document: the sample site starts again from its own data (its storage lives in memory).
    frame.src = 'about:blank';
    setTimeout(function () { go('/?ws=' + WS); }, 0);
  });
  // The address goes to the sign-up gate, the only thing on this origin that can do anything with it
  // (same carry as start.html).
  document.getElementById('demoEmail')?.addEventListener('submit', function (e) {
    e.preventDefault();
    const email = this.elements.email.value.trim();
    if (!email) return;
    location.href = '/app/?email=' + encodeURIComponent(email) + '#/signup';
  });
})();
