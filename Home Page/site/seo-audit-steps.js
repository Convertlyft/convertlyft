/**
 * [removed when published: a note that named a real site or a private business detail]
 * question Q45). Five steps at the top of the run card on /seo-audit, /agent-readiness and /webmcp, from the stream's
 * frames only: Started (the open frame) → Reading pages (fetching) → Checking (site, checks, saving, scoring) → AI agents
 * (agents) → Done, or Stopped / Time limit / Could not finish in the last slot.
 *
 * The five <li> are in the page from the start (#stepper), and this only ever rewrites their text and state, so the
 * steps hold their height from the first frame and nothing under them moves. Each step: a mark (the eye's ✓ ● ○ –)
 * and its word for a screen reader, its name, and a caption: "N pages read" (never "N of M"), "n of m" for the AI
 * agents, and the time from the stages' own start and end (never an estimate). The step running now carries
 * aria-current="step".
 *
 * WORDS is owner-words.ts SCAN_STEPS (a static page cannot import it); apps/web/tests/seo-audit-steps.test.ts pins it.
 */
window.CvlScanSteps = (function () {
  var WORDS = {
    started: 'Started',
    reading: 'Reading pages',
    checking: 'Checking',
    agents: 'AI agents',
    done: 'Done',
    stopped: 'Stopped',
    timeLimit: 'Time limit',
    failed: 'Could not finish',
    markDone: 'Done',
    markNow: 'Now',
    markWaiting: 'Waiting',
    markNotReached: 'Not reached',
    pagesRead: '{n} pages read',
    pageRead: '1 page read',
    agentsOf: '{done} of {total}',
    stepOf: 'Step {n} of {total}: {step}',
    stepperLabel: 'The scan, step by step',
    details: 'Details',
    keepLink: 'You can close this tab: your result stays at this link.',
    youStopped: 'You stopped this scan.',
    stop: 'Stop',
    stopping: 'Stopping…',
    starting: 'Starting…'
  };
  /** Each step and the crawler stages it stands for (spider FREE_SCAN_STAGES). */
  var STEPS = [
    { key: 'started', stages: [] },
    { key: 'reading', stages: ['fetching'] },
    { key: 'checking', stages: ['site', 'checks', 'saving', 'scoring'] },
    { key: 'agents', stages: ['agents'] },
    { key: 'done', stages: [] }
  ];
  var GLYPH = { done: '✓', now: '●', waiting: '○', skipped: '–', ended: '■' };
  var MARK = { done: 'markDone', now: 'markNow', waiting: 'markWaiting', skipped: 'markNotReached' };
  var fill = function (s, v) { return s.replace(/\{(\w+)\}/g, function (m, k) { return v[k] !== undefined ? String(v[k]) : m; }); };
  var $ = function (id) { return document.getElementById(id); };

  /** The word of the last slot for a run that ended this way. */
  function endWord(s) {
    if (s.finalStatus === 'done') return s.timeLimited ? WORDS.timeLimit : WORDS.done;
    return s.finalStatus === 'cancelled' ? WORDS.stopped : WORDS.failed;
  }
  /** The step a stage belongs to (its index), or -1. */
  function stepOf(stage) {
    for (var i = 0; i < STEPS.length; i++) if (STEPS[i].stages.indexOf(stage) >= 0) return i;
    return -1;
  }
  /** A step's stages as the frames have them: when the first started, when the last ended, and whether one is open. */
  function spanOf(step, s) {
    var start = null, end = null, open = false;
    for (var i = 0; i < step.stages.length; i++) {
      var e = s.entry(step.stages[i]);
      if (!e || e.startedAt == null) continue;
      if (start === null || e.startedAt < start) start = e.startedAt;
      if (e.endedAt == null) open = true; else if (end === null || e.endedAt > end) end = e.endedAt;
    }
    return { start: start, end: end, open: open };
  }
  /** The step a run that did not finish ended in: a stage still open, or the furthest step a crawler without stage
   *  frames reached. */
  function endedIn(step, n, reached, s) {
    var sp = spanOf(step, s);
    return sp.open || (n === reached && sp.start === null);
  }
  /** The time a step took (or has taken so far). None for a step the run ended in the middle of (its end is unknown). */
  function timeOf(step, s, now) {
    var sp = spanOf(step, s);
    if (sp.start === null) return '';
    if (now) return s.dur(Math.max(0, (sp.open ? s.now() : sp.end) - sp.start));
    return sp.open || sp.end === null ? '' : s.dur(Math.max(0, sp.end - sp.start));
  }

  /**
   * Draws the steps from the run's state: { opened, finished, finalStatus, timeLimited, pending (a result link before its
   * first frame: nothing is known yet), current (the crawler's stage now, or null), entry(stage) → { startedAt, endedAt,
   * done, total } | null, crawled, tookMs, now(), dur(ms) }.
   * Answers { busy: the word for the busy button (the step running now, or the last one that ran), or null; say: the
   * line a screen reader is told when the step changes, or null }.
   */
  function render(s) {
    var list = $('stepper');
    if (!list) return { busy: null, say: null };
    var cur = s.current ? stepOf(s.current) : -1;
    // The step running now: none once the run has ended, nor for a link not yet answered (CVL-446: claim nothing);
    // Started until the open frame; then the current stage's step.
    var nowAt = s.finished || s.pending ? -1 : !s.opened ? 0 : cur;
    // How far the run got: every step up to the last that started (an ended run marks the rest as not reached).
    var reached = 0;
    for (var i = 1; i < STEPS.length - 1; i++) {
      for (var k = 0; k < STEPS[i].stages.length; k++) if (s.entry(STEPS[i].stages[k])) reached = i;
    }
    if (cur > reached) reached = cur;
    if (s.crawled > 0 && reached < 1) reached = 1;
    if (s.pending) reached = 0;
    var cutShort = s.finished && s.finalStatus !== 'done';
    var items = list.children;
    var running = null, say = null;
    for (var n = 0; n < STEPS.length && n < items.length; n++) {
      var step = STEPS[n], li = items[n];
      var last = n === STEPS.length - 1;
      var state;
      // The last slot of a run that did not end done (stopped, failed) says so in its own word, not with a tick; so does
      // the step it was in when it ended (a stage still open), never a tick for work that did not finish.
      if (s.pending) state = 'waiting';
      else if (s.finished) state = last ? (s.finalStatus === 'done' ? 'done' : 'ended')
        : n > reached ? 'skipped' : cutShort && n > 0 && endedIn(step, n, reached, s) ? 'ended' : 'done';
      else if (n === nowAt) state = 'now';
      else if (n === 0 ? s.opened : n < nowAt || (nowAt < 0 && n <= reached && s.opened)) state = 'done';
      else state = 'waiting';
      var name = last && s.finished ? endWord(s) : WORDS[step.key];
      var cap = [];
      if (step.key === 'reading' && s.crawled > 0) cap.push(s.crawled === 1 ? WORDS.pageRead : fill(WORDS.pagesRead, { n: s.crawled }));
      if (step.key === 'agents') {
        var a = s.entry('agents');
        if (a && a.total !== undefined) cap.push(fill(WORDS.agentsOf, { done: a.done || 0, total: a.total }));
      }
      if (step.stages.length && (state === 'now' || state === 'done')) {
        var t = timeOf(step, s, state === 'now');
        if (t) cap.push(t);
      }
      if (last && s.finished && s.tookMs != null) cap.push(s.dur(s.tookMs));
      li.className = 'step ' + state;
      var heading = fill(WORDS.stepOf, { n: n + 1, total: STEPS.length, step: name });
      // Started is the open frame (an event, not work): the busy button says Starting… until a real step runs.
      if (state === 'now') { li.setAttribute('aria-current', 'step'); if (n > 0) running = name; say = heading; } else li.removeAttribute('aria-current');
      if (last && s.finished) say = heading;
      li.querySelector('.sg').textContent = GLYPH[state];
      // A step cut short is said with the run's own end word ("Reading pages, Stopped"); the last slot is that word.
      var mark = MARK[state] ? WORDS[MARK[state]] : state === 'ended' && !last ? endWord(s) : '';
      li.querySelector('.sr').textContent = heading + (mark ? ', ' + mark : '');
      li.querySelector('.sn').textContent = name;
      li.querySelector('.sc').textContent = cap.join(' · ');
    }
    // Between steps (the crawler's closing snapshot, before the done frame) the button keeps the last step's word.
    if (!running && !s.finished && !s.pending && s.opened && reached > 0) running = WORDS[STEPS[reached].key];
    return { busy: running, say: say };
  }

  return { WORDS: WORDS, render: render };
})();
