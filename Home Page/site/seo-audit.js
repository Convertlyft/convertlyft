/**
 * THE FREE SCAN, ON THE WIRE.
 *
 * Every number this page shows arrives from the crawler over SSE. Nothing is
 * generated here, nothing is animated to look like progress, and if the stream
 * cannot be opened the page says so rather than spinning — the whole reason the
 * scan is real is so that a failure is visible BEFORE anyone is asked to sign up.
 *
 * S33 — WHERE THE SCAN IS, AND WHETHER IT IS STILL ALIVE. A scan is a fetch of
 * sixteen pages and then minutes of work on them (the site as a whole, the AI
 * agents, saving, scoring). This page used to say "crawling" for all of it, and
 * the owner, watching a six-minute scan, could not tell working from dead or
 * whether leaving would lose the result. So:
 *   - the stages come from the crawler's own `stage` frames, each finished one
 *     with its duration and the running one live; without them (a crawler
 *     older than the frames) the fetch is all the page claims to know;
 *   - the elapsed time is counted from the run's own start, and "last activity"
 *     from the last frame of any kind (the crawler's heartbeat included), and a
 *     minute with no frame is said out loud, with what was last seen;
 *   - a typical duration is shown only when the crawler sends one, computed
 *     from real finished scans; never a figure made up here;
 *   - the result has a link from the moment the scan starts, and that link
 *     reopens the live scan or its finished result.
 */
(function () {
  var SPIDER = 'https://crawler.convertlyft.example';
  /** A scan id the claim doors take (oauth.mjs isScanId, pending-scan.js RUN_RE, start.html): the crawler's uuid. */
  var CLAIMABLE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var BASE_TITLE = document.title;
  /** S39: /agent-readiness runs this same wire, named on <body data-scan-page>. */
  var PAGE = document.body.getAttribute('data-scan-page') || '/seo-audit';
  var IDLE_LABEL = document.getElementById('scanBtn').textContent;
  var AGAIN_LABEL = document.getElementById('scanBtn').getAttribute('data-again') || 'Audit another site';
  /** No frame for this long and the page says so. The crawler's heartbeat
   *  arrives every 30 s while it works, so a minute of silence means something. */
  var STALL_MS = 60000;
  // CVL-604 (owner 2026-10-30, a 17-minute scan that looked stuck): past 45 s a running scan says it is taking a while
  // and that the link keeps the result. "Large" only when the crawl found far more pages than it reads (the queue past
  // LARGE_SITE_FACTOR times the cap), never as a guess.
  var LONG_MS = 45000;
  var LARGE_SITE_FACTOR = 5;
  var LONG_NOTE = 'This scan is taking a while. You can leave this page open, or come back with the link above: it keeps your result.';
  var LONG_NOTE_LARGE = 'This site is large, so the scan is taking a while. You can leave this page open, or come back with the link above: it keeps your result.';
  var RESTART_NOTE = 'We restarted the scan: it was interrupted on our side, so it is reading your pages again from the start. Your link still works.';
  // CVL-604 PR 3: Stop, for the tab that started the scan only. The crawler gave that tab a token (POST /api/scan
  // cancelToken), kept per scan in sessionStorage; a link opened anywhere else has none and offers Start over only.
  var STOP_TOKEN_KEY = 'cvl_scan_cancel:';
  // CVL-604 PR 5: the run at a glance (seo-audit-steps.js, owner-words SCAN_STEPS), loaded before this wire on every scan page.
  var STEPS = window.CvlScanSteps;
  var STEP_WORDS = STEPS.WORDS;
  var STOP_NOTE = STEP_WORDS.youStopped;
  var STOP_FAILED_NOTE = 'We could not stop this scan. It carries on, and its link still works.';
  var STOP_WAIT_MS = 10000; // how long a Stop waits for the crawler's answer before saying it could not stop
  /** CVL-604 PR 3 (owner: "never an endless wait"): a scan the crawler ended at its time budget (CVL-625: the summary's
   *  timeLimited, still a 'done' run) says how far it got, in the owner's words, above what those pages show. */
  // CVL-765: `read` null (pages walled, and no count of them): the same note without a number.
  function timeLimitNote(read, cap) {
    return (read != null ? 'We read ' + read + ' of ' + cap + ' pages' : 'We read what we could') + ' before the time limit. What those pages show is below.';
  }
  var NO_SUMMARY_NOTE = 'The pages were checked, but the result summary could not be put together. Open the link above again in a minute to see it.';
  /** The crawler's stages, in the order a free scan runs them (spider src/data/run-stages.ts FREE_SCAN_STAGES: its
   *  SEO result is saved and scored before the AI-agent probes, CVL-388). A run that reported a timeline is drawn in
   *  the timeline's own order (ordered()), so a scan stored before then reads as it ran.
   *  `name` is what the machine calls it; `what` is what it means; `state` is
   *  the short word for the run bar and the tab. */
  var STAGES = [
    { id: 'fetching', name: 'fetch',  what: 'Opening your pages',                                state: 'opening pages',     step: 'Reading pages' },
    { id: 'site',     name: 'site',   what: 'Comparing your pages with each other',              state: 'checking the site', step: 'Checking the site' },
    { id: 'checks',   name: 'checks', what: 'Checking other spellings of your address and the links you point to', state: 'final checks', step: 'Final checks' },
    { id: 'saving',   name: 'save',   what: 'Saving what the scan found',                        state: 'saving',            step: 'Saving' },
    { id: 'scoring',  name: 'score',  what: 'Scoring the pages it reached',                      state: 'scoring',           step: 'Scoring' },
    { id: 'agents',   name: 'agents', what: 'Checking what AI assistants can read on your site', state: 'AI assistants',     step: 'Checking AI agents' }
  ];
  // `step`: the progress line's words (CVL-604), the owner's own ("Reading pages", "Checking the site", "Checking AI
  // agents", "Scoring"); short, so the line holds two lines on a phone and never grows past them.

  var $ = function (id) { return document.getElementById(id); };
  var rowsEl = $('rows'), runEl = $('run'), resultEl = $('result'), problemEl = $('problem');
  var seen = 0, findings = 0, es = null, target = '';
  // The live state, all of it from frames.
  var scanId = null, opened = false, replayed = false, finished = false, finalStatus = null;
  // CVL-604 review: which run this tab is on. A start whose answer comes back after the visitor started over (or
  // started again, or opened a link) belongs to a run the page has left: it opens no stream and touches nothing.
  var runSeq = 0;
  // CVL-388 free tools: the summary frame seen on this scan, and the times the stream was reopened to fetch a missing one.
  var gotSummary = false, summaryTries = 0;
  // CVL-512: the pages the summary frame says the scan opened (`pagesOpened`), for the finished line.
  var summaryPages = null;
  var timeLimited = false; // CVL-604 PR 5: the summary said the crawler stopped at its time budget (the last step's word)
  // CVL-765: the summary's walls: a page a bot check or a rate limit answered was opened, not read for the site.
  var summaryWalls = null;
  // CVL-602 (card; the SEO v2 Lead's ruling, 7 Nov): the tab names the site first, on /seo-audit (owner-words SCAN_SHARE's
  // tab words, word for word; the other pages that run this file keep "<stage> · <title>"). The score is the head of the
  // crawler's own overall, the share card's rule (staging/api/_lib/scan-share.mjs shareOf); a stopped run shows none.
  var TAB_TITLE = '{host} — {score}/100 · Free SEO audit';
  var TAB_SO_FAR = '{host} — {stage}, so far · Free SEO audit';
  var TAB_ENDED = '{host} — {state} · Free SEO audit';
  var summaryScore = null;
  function scoreHead(score) {
    var o = score && score.overall;
    var m = /^(\d{1,3})(?: — |$)/.exec(String((o && o.display) || ''));
    var n = m ? Number(m[1]) : NaN;
    return o && o.state === 'scored' && n >= 0 && n <= 100 ? n : null;
  }
  function tabHost() {
    try { return new URL(String(target)).host.replace(/^www\./, ''); } catch (e) { return ''; }
  }
  function tabTitle() {
    var word = finished ? (finalStatus === 'done' ? 'Done' : 'Stopped') : stageLabel();
    var host = PAGE === '/seo-audit' ? tabHost() : '';
    if (!host) return word + ' · ' + BASE_TITLE;
    if (!finished) return TAB_SO_FAR.replace('{host}', host).replace('{stage}', word);
    if (finalStatus === 'done' && summaryScore != null) return TAB_TITLE.replace('{host}', host).replace('{score}', String(summaryScore));
    return TAB_ENDED.replace('{host}', host).replace('{state}', word);
  }
  /** seo-audit-score.js walls(), the same rule, here because /agent-readiness and /webmcp run this file without that
   *  one (seo-audit-walled-counts-cvl765.test.ts pins the two equal): the audited pages, and whether the crawler said
   *  how many of the opened a wall answered (notAssessedOpened). Without it, walled pages leave no count. */
  function wallsOf(d) {
    var na = d.notAssessed || {}, opened = Number(d.pagesOpened) || 0;
    var known = Number.isInteger(d.notAssessedOpened) && d.notAssessedOpened >= 0;
    var walled = known ? Math.min(opened, d.notAssessedOpened) : 0;
    var any = (Number(na.botProtection) || 0) + (Number(na.rateLimit) || 0);
    var nonOk = (known || !any) && Number.isInteger(d.nonOkOpened) && d.nonOkOpened > 0 ? Math.min(opened - walled, d.nonOkOpened) : 0;
    return { opened: opened, walled: walled, audited: opened - walled - nonOk, known: known, any: any };
  }
  /** The pages the finished lines say were read: the audited ones; null when the scan walled pages and the crawler did
   *  not say how many of the opened (no count then, fail closed); `fallback` before a summary. */
  function pagesRead(fallback) {
    if (summaryPages == null) return fallback;
    if (!summaryWalls) return summaryPages;
    return summaryWalls.known || !summaryWalls.any ? summaryWalls.audited : null;
  }
  var startedAtMs = null, clockOffset = 0, lastFrameAt = 0, tookMs = null;
  var crawled = 0, queued = 0, maxPages = 0, stages = null, lastAnnounced = '', beats = false;
  var clock = null, retryTimer = null, retryMs = 3000, fromLink = false;
  var TERMINAL = ['done', 'failed', 'cancelled', 'interrupted'];
  var wall = window.CvlScanWall || { requested: function () {}, reopened: function () {}, firstPage: function () {}, problem: function () {} }; // the scan record (seo-audit-wall.js); absent on /agent-readiness

  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }
  /** CVL-614: a result link's run area is held (seo-audit.html's head marks it) until its state is on screen: a scan
   *  still running, the finished result, or a problem; never longer than PENDING_MS (its CSS shows it then too). */
  var PENDING_MS = 10000;
  /** Shown by the fallback before the scan's state came: the run card then stays as it is (runStays), so a late
   *  finish does not fold it under the reader. */
  var shownEarly = false;
  function settle() { document.documentElement.classList.remove('scan-pending'); }
  /** CVL-602 R2: off the server's report (seo-audit.html says what it holds back): a new scan or Start over is the page
   *  as it was, and the old site's report is hidden, never emptied (its hydrated React root lives on it). */
  function leaveReport() {
    document.documentElement.removeAttribute('data-scan-report');
    // Only seo-audit.html has the slot (agent-readiness.html shares this script): looked up, never required.
    var slot = $('scanReport'); if (slot) slot.hidden = true;
  }

  /* CVL-604 S4 core (owner Q12=A, 29 Oct; owner 30 Oct; Orch rulings 8 Nov): A PRESSED SCAN'S REPORT FILLS IN WHILE IT
   * RUNS, in the same report a reopened link shows (/seo-audit-report.js, free-scan-report-live.jsx), under the run card,
   * which keeps its steps and Stop. Only on /seo-audit (it has the slot), and not on a page that came with the server's
   * report: that slot holds a hydrated root, so a new scan there keeps today's path. The bundle loads on the press,
   * never on the first load (the page's LCP), and calls made before it is there wait in its queue. */
  var liveOk = !!$('scanReport') && document.documentElement.getAttribute('data-scan-report') !== 'ssr';
  var liveOn = false, firstFinding = false, pressedAt = null, cachedRun = false;
  var liveQueue = window.CvlScanReportQueue = window.CvlScanReportQueue || [];
  function liveCall(method, arg) {
    var r = window.CvlScanReport;
    if (r) return r[method](arg);
    if (method !== 'finish') liveQueue.push([method, arg]);
    return null;
  }
  function loadReport() {
    if (!liveOk || window.CvlScanReport || document.querySelector('script[src="/seo-audit-report.js"]')) return;
    var s = document.createElement('script'); s.src = '/seo-audit-report.js'; s.defer = true; document.head.appendChild(s);
  }
  /** Out of the live state: the page's own result pieces show again (CSS html.scan-live). */
  function liveOff() { liveOn = false; liveQueue.length = 0; document.documentElement.classList.remove('scan-live', 'scan-live-done'); }
  function livePage(d) {
    if (!liveOk || fromLink) return;
    liveOn = true;
    liveCall('page', d);
    // The live state only with a report on screen: a bundle still loading sets it when it mounts (its queue's pages).
    if (window.CvlScanReport) document.documentElement.classList.add('scan-live');
    // scan_first_finding: from the press to the first audited page with a to-do, once, for a fresh run only. The run id
    // and the time ride on it, never an address (seo-audit-events.js).
    if (!firstFinding && !cachedRun && !replayed && pressedAt != null && d.bodyAudited === true && d.statusCode >= 200
      && d.statusCode < 300 && d.issues && d.issues.length) {
      firstFinding = true;
      if (window.CvlScanEvents) window.CvlScanEvents.trackOnce('scan_first_finding', scanId, { crawl_run_id: scanId, ms: Date.now() - pressedAt });
    }
  }

  /** 4 s · 52 s · 3 min 05 s · 1 h 02 min. Durations are data: tabular, mono. */
  function dur(ms) {
    if (ms == null || !isFinite(ms) || ms < 0) return '–';
    var s = Math.round(ms / 1000);
    if (s < 60) return s + ' s';
    var m = Math.floor(s / 60);
    if (m < 60) return m + ' min ' + (s % 60 < 10 ? '0' : '') + (s % 60) + ' s';
    return Math.floor(m / 60) + ' h ' + (m % 60 < 10 ? '0' : '') + (m % 60) + ' min';
  }
  /** How long ago, for a finished scan: whole minutes, hours or days. No ticking seconds, which read as still running. */
  function ago(ms) {
    var m = Math.floor(ms / 60000);
    if (m < 1) return 'under a minute ago';
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60);
    if (h < 24) return h + ' h ago';
    var d = Math.floor(h / 24);
    return d === 1 ? '1 day ago' : d + ' days ago';
  }
  /** The crawler's clock, from ours: the open frame carries its `serverNow`. */
  function serverNow() { return Date.now() - clockOffset; }

  function problem(head, body) {
    settle();
    // CVL-558: every way a scan ends without a result (no pages, a lost connection, a link that cannot load) tells the
    // result page, so a first answer still pending there gives way and the sign-up wall comes back.
    if (window.CvlScanResult && window.CvlScanResult.stopped) window.CvlScanResult.stopped();
    stopListening();
    hide(runEl); hide(resultEl); hide($('log'));
    $('problemHead').textContent = head;
    $('problemBody').textContent = body;
    show(problemEl); wall.problem(head);
    $('scanBtn').disabled = false;
    $('scanBtn').textContent = IDLE_LABEL; $('scanBtn').removeAttribute('aria-busy');
    document.title = BASE_TITLE;
  }

  function stopListening() {
    if (es) { es.close(); es = null; }
    if (clock) { clearInterval(clock); clock = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
  }

  function addRow(p) {
    if (++seen === 1) wall.firstPage();
    findings += window.CvlScanResult.row(p, rowsEl);
    $('mFindings').textContent = String(findings);
  }

  // ── THE STAGES ───────────────────────────────────────────────────────────

  function entryFor(id) {
    if (!stages || !stages.stages) return null;
    for (var i = 0; i < stages.stages.length; i++) if (stages.stages[i].stage === id) return stages.stages[i];
    return null;
  }
  /** The stage the crawler is in now: from its frames, or, before any frame, the
   *  fetch once a page has landed, or nothing yet (waiting for a crawler). */
  function currentStage() {
    if (finished) return null;
    if (stages && stages.stage !== 'queued') {
      if (stages.complete) return null;
      return stages.stage || null;
    }
    // Queued, or a crawler that sends no stages: the fetch once a page lands.
    return seen > 0 || crawled > 0 ? 'fetching' : null;
  }
  /** A timeline the crawler reported (a queued frame carries none). */
  function hasTimeline() { return !!(stages && stages.stages && stages.stages.length); }
  function stageMeta(id) {
    for (var i = 0; i < STAGES.length; i++) if (STAGES[i].id === id) return STAGES[i];
    return null;
  }
  /** "AI agents, 23 of 88" — the words the run bar, the tab and the stall line use. */
  function stageLabel() {
    if (finished) return finalStatus === 'done' ? 'finished' : (finalStatus || 'stopped');
    var cur = currentStage();
    // A result reopened after it finished is not waiting for anything.
    // A result link before its first frame: nothing is known about the scan yet, so nothing is claimed (CVL-446).
    if (!cur) return replayed ? 'finished' : opened ? 'waiting for a crawler' : fromLink ? 'loading' : 'starting';
    var label = stageMeta(cur) ? stageMeta(cur).state : cur;
    if (cur === 'fetching' && maxPages) return label + ', ' + crawled + ' of ' + maxPages;
    // The count from the timeline's own entry, the one the step row prints.
    var agents = cur === 'agents' ? entryFor('agents') : null;
    if (agents && agents.total !== undefined) return label + ', ' + (agents.done || 0) + ' of ' + agents.total;
    return label;
  }

  /** The stages to draw: the timeline's, in the order they ran, then the rest in a free scan's order. */
  function ordered() {
    var out = [], seen = {};
    var tl = stages && stages.stages ? stages.stages : [];
    for (var t = 0; t < tl.length; t++) { var m = stageMeta(tl[t].stage); if (m && !seen[m.id]) { seen[m.id] = true; out.push(m); } }
    for (var k = 0; k < STAGES.length; k++) if (!seen[STAGES[k].id]) out.push(STAGES[k]);
    return out;
  }

  function renderSteps() {
    var list = $('steps');
    list.innerHTML = '';
    var cur = currentStage();
    var nextSaid = false;
    var order = fromLink && !opened ? [] : ordered();
    for (var i = 0; i < order.length; i++) {
      var meta = order[i];
      var entry = entryFor(meta.id);
      var state, time = '';
      if (entry && entry.endedAt != null) {
        state = 'pass'; time = dur(entry.endedAt - entry.startedAt);
      } else if (meta.id === cur) {
        state = 'live';
        if (entry) time = dur(Math.max(0, serverNow() - entry.startedAt));
      } else if (!hasTimeline() && finished && finalStatus === 'done' && meta.id === 'fetching') {
        // A crawler that sends no stages: the fetch is the one thing we saw end.
        state = 'pass';
      } else if (finished || (stages && stages.complete)) {
        continue; // a finished run lists the stages it reported, and claims no other
      } else {
        state = 'queued';
      }
      var li = document.createElement('li');
      li.className = state;
      var g = document.createElement('span'); g.className = 'glyph'; g.setAttribute('aria-hidden', 'true');
      g.textContent = state === 'pass' ? '✓' : state === 'live' ? '●' : '○';
      var nm = document.createElement('span'); nm.className = 'name'; nm.textContent = meta.name;
      var wt = document.createElement('span'); wt.className = 'what';
      var words = meta.what;
      if (meta.id === 'fetching' && maxPages) words += ' · ' + crawled + ' of ' + maxPages;
      if (meta.id === 'agents' && entry && entry.total !== undefined) words += ' · ' + (entry.done || 0) + ' of ' + entry.total + ' checks';
      // Said for a screen reader, which hears no glyph: only one row is next.
      var tail = state === 'live' ? ' (running)' : state === 'pass' ? ' (done)' : !nextSaid ? ' (next)' : '';
      if (state === 'queued') nextSaid = true;
      wt.textContent = words + tail;
      // CVL-512: a finished scan never shows a part-full bar ("4 of 16" on a site of four pages read as stuck).
      if (meta.id === 'fetching' && maxPages && state !== 'queued' && !(finished && finalStatus === 'done')) {
        var bar = document.createElement('progress');
        bar.max = maxPages; bar.value = Math.min(crawled, maxPages);
        bar.setAttribute('aria-label', 'Pages opened: ' + crawled + ' of ' + maxPages);
        wt.appendChild(bar);
      }
      var tm = document.createElement('span'); tm.className = 'time'; tm.textContent = time;
      li.appendChild(g); li.appendChild(nm); li.appendChild(wt); li.appendChild(tm);
      list.appendChild(li);
    }
    // CVL-604 PR 5: the five steps at the top of the card, from the same frames; the busy button is named for the step now.
    var glance = STEPS.render({ opened: opened, finished: finished, finalStatus: finalStatus, timeLimited: timeLimited,
      pending: fromLink && !opened, current: currentStage(), entry: entryFor, crawled: crawled, tookMs: tookMs, now: serverNow, dur: dur });
    // A finished result reopened from its link keeps "Loading this scan…": it is read, not run.
    if (!finished && !replayed && $('scanBtn').getAttribute('aria-busy') === 'true' && !(fromLink && !opened)) {
      var busy = glance.busy ? glance.busy + '…' : STEP_WORDS.starting;
      if ($('scanBtn').textContent !== busy) $('scanBtn').textContent = busy;
    }
    var label = stageLabel();
    $('mState').textContent = label;
    // "queued" is the fetch's own number: past the fetch it is noise.
    if (cur && cur !== 'fetching' || finished) hide($('mQueuedWrap')); else show($('mQueuedWrap'));
    // "last activity" times a scan running now: not a finished one, nor a link not yet answered (CVL-446).
    if (finished || replayed || (fromLink && !opened)) hide($('mLastWrap')); else show($('mLastWrap'));
    // Announced on a change of STEP, never of a count, in the steps' own words ("Step 2 of 5: Reading pages").
    if (glance.say && glance.say !== lastAnnounced) { lastAnnounced = glance.say; $('announce').textContent = glance.say; }
    // CVL-604 follow-up: the line under the steps follows the same frames (it read "Read 23 pages · Reading pages" for a
    // second while the steps said 25 and Checking); the 1 s tick still moves its clock.
    if (opened && !finished && !replayed) progressLine(startedAtMs != null ? Math.max(0, serverNow() - startedAtMs) : null);
  }

  /** Once a second: the clocks, the tab title and, after a silent minute, the
   *  stall line. */
  function tickClock() {
    // A finished result opened again (a shared link, or a cached scan of the same site) is not a run being timed:
    // counting from its start read "1 h 00 min" while the visitor waited seconds (CVL-388 free tools). It says when
    // it was scanned instead, from the end of its last stage when known, else from its start.
    if (replayed) {
      $('mElapsedKey').textContent = 'scanned';
      $('mElapsed').textContent = scannedAgo() || '–';
      progressLine(null);
    } else {
      $('mElapsedKey').textContent = 'elapsed';
      // Clamped at zero: the store's clock and this server's are synced, not one.
      var elapsed = finished ? tookMs : (startedAtMs != null ? Math.max(0, serverNow() - startedAtMs) : null);
      $('mElapsed').textContent = elapsed == null ? '–' : dur(elapsed);
      // Past 45 s, said once and plainly: it carries on, the link above holds it (CVL-604).
      var long = !finished && elapsed != null && elapsed >= LONG_MS ? (maxPages && queued >= LARGE_SITE_FACTOR * maxPages ? LONG_NOTE_LARGE : LONG_NOTE) : '';
      // Written only into an empty note (or over its own other wording) and cleared only if it is its own: never over
      // another note (the cached-result one).
      // Written when it changes, never each second: the note is a status (a rewritten one is read aloud again).
      if (!finished && $('runNote').textContent !== long && (long ? $('runNote').textContent === '' || isLongNote() : isLongNote())) $('runNote').textContent = long;
      progressLine(elapsed);
    }
    $('mLast').textContent = lastFrameAt && !finished ? dur(Date.now() - lastFrameAt) + ' ago' : '–';
    var live = currentStage();
    if (live && entryFor(live)) renderSteps();
    document.title = tabTitle();
    var stall = $('stall');
    var quiet = Date.now() - lastFrameAt;
    // Armed only for a crawler that beats (its open frame carries serverNow):
    // an older one sends nothing for minutes after its fetch while it works,
    // and a silence it always has is not news.
    //
    // WRITTEN WHEN IT CHANGES, NOT EVERY SECOND: the line is a live region, and
    // a screen reader reads a rewritten one aloud again. The ticking count lives in
    // "last activity", which announces nothing.
    var words = '';
    if (!finished && beats && lastFrameAt && quiet >= STALL_MS) {
      words = 'Nothing new from the scan for over a minute. Last seen: ' + stageLabel() + '. '
        + (!es || es.readyState !== 1
          ? 'The connection dropped and this page is reconnecting; the scan itself carries on.'
          : 'This page is still connected and waiting for the next word from the scan.');
    }
    if (words !== stall.textContent) stall.textContent = words;
  }

  function frame() { lastFrameAt = Date.now(); }
  function isLongNote() { var n = $('runNote').textContent; return n === LONG_NOTE || n === LONG_NOTE_LARGE; }

  function stopToken(id) { try { return id ? sessionStorage.getItem(STOP_TOKEN_KEY + id) : null; } catch (e) { return null; } }
  /** Stop shows while a scan this tab started runs, and nowhere else. Its place is held (invisible, out of the tab
   *  order) from the moment the run card shows, so a token that arrives later moves nothing (0.21 measured at 320). */
  function offerStop() {
    var el = $('stopScan');
    if (replayed && fromLink) { hide(el); return; }
    if (finished || replayed) { el.classList.add('vhidden'); return; }
    show(el);
    el.classList.toggle('vhidden', !stopToken(scanId));
  }

  /** CVL-604: "Read 7 pages · Reading pages · 6 s so far", from the moment the run card shows until the scan
   *  ends, then what it came to, in the same place (the card stays open on /agent-readiness: a line that went would
   *  move it). Not a live region (the run bar announces each stage once). A reopened link shows it only once the stream
   *  says the scan is running: a finished one never has it, so its late answer cannot move the page. */
  function progressLine(elapsed) {
    var el = $('progressLine');
    // CVL-702: a press answered from the cache opens on a finished stream (replayed), but its card already showed
    // "Starting the scan…" and stays open: it says what the scan came to, as a live finish does. Hiding it moved the
    // card's head and steps up by its height (0.32 at 390, 0.10 at 1280). A link's finished scan never has it.
    // CVL-742: a pressed cached scan on /seo-audit and /webmcp now ends like a live one too (collapseRun), so it keeps it.
    if ((replayed && fromLink) || (fromLink && !opened)) { hide(el); return; }
    // Pages READ, never "of 16": the cap is not the site's size (a five-page site is not 11 short, and a huge one is not
    // "16 of 16" done). The cap is the frame's own, said once at the end.
    var pagesWord = function (n) { return n + (n === 1 ? ' page' : ' pages'); };
    var text;
    if (finished) {
      var read = pagesRead(crawled), word = finalStatus === 'done' ? 'Finished' : 'Stopped';
      text = (read != null ? word + ': read ' + pagesWord(read) : word) + (tookMs != null ? ' in ' + dur(tookMs) : '')
        + (maxPages ? ' (a free scan reads up to ' + maxPages + ' pages)' : '');
    } else if (!opened) {
      text = 'Starting the scan…';
    } else {
      var parts = crawled > 0 ? ['Read ' + pagesWord(crawled)] : [];
      var cur = currentStage();
      var meta = cur ? stageMeta(cur) : null;
      var agents = cur === 'agents' ? entryFor('agents') : null;
      if (meta) parts.push(meta.step + (agents && agents.total !== undefined ? ', ' + (agents.done || 0) + ' of ' + agents.total : ''));
      if (elapsed != null) parts.push(dur(elapsed) + ' so far');
      text = parts.join(' · ');
    }
    el.textContent = text;
    show(el);
  }

  /** CVL-604: a run the crawler restarted (a deploy, a worker that stopped) says so rather than counting from zero again. */
  function restarted(count) {
    if (count > 0) $('restartNote').textContent = RESTART_NOTE;
  }

  /** When the scan finished, as "3 h ago": from the end of its last stage when known, else from its start. */
  function scannedAgo() {
    var last = stages && stages.stages && stages.stages.length ? stages.stages[stages.stages.length - 1] : null;
    var at = last && last.endedAt != null ? last.endedAt : startedAtMs;
    return at == null ? '' : ago(Math.max(0, serverNow() - at));
  }

  // ── A FINISHED SCAN OPENS ON ITS RESULT (CVL-512) ────────────────────────
  // Once the scan has finished, the run card folds into one line ("Scanned example.com 3 h ago · 4 pages · finished")
  // that opens on a click, so the result is what the visitor meets; "While it runs" goes. Nothing scrolls. A new scan
  // opens the card again (resetRun). A scan still running is never folded.

  // CVL-702 (owner 31 Oct: /agent-readiness behaves like /seo-audit under CVL-512's rule, the result folds to one line
  // and the visitor scrolls). A finished scan opened from its link (fromLink && replayed) folds its run there too. The
  // page holds everything under its hero until then (CVL-614's hold, in agent-readiness.html too), so the run area is
  // first drawn folded. Every pressed scan keeps the card open (data-run-stays), a cached one too, whose stream opens
  // already done: the press has scrolled to the card and painted the first answer, and folding them moved the page by
  // 0.383 at 1280 on a live finish and 0.926 at 390 on a cached one (1 Nov), as CVL-558 found.
  // CVL-512 (owner pitch, 3 Nov): a LIVE run on /agent-readiness folds off screen like /seo-audit's (CVL-742: it scrolls
  // to the result, then folds the card above the view), so at 390 its head, answer and tally are on screen. Only a
  // cached press (its stream opens already done, not from a link) keeps the card: that fold is CVL-558's 0.926.
  function runStays() { return shownEarly || (document.body.getAttribute('data-run-stays') === 'open' && replayed && !fromLink); }

  function collapseRun() {
    // CVL-558: /agent-readiness keeps the run card open through a live finish (runStays): folding it under a result
    // still arriving moved the whole page (layout shift 0.9 measured).
    if (runStays()) return;
    // CVL-742: folded on screen it moved what the visitor read (CLS up to 0.99), so a live run scrolls to its result and
    // folds off screen. A reopened link folds at once (the page is not shown yet).
    var d = $('runDone');
    // CVL-742 live check (3 Nov): a PRESSED scan the cache answers (replayed, not from a link) ends on screen like a live
    // one, so it takes the same path; folded at once it moved the page 0.37-1.33 (convertlyft.example, the pitch demo).
    if ((replayed && fromLink) || typeof IntersectionObserver !== 'function' || !onScreen(d)) { fold(); return; }
    // After the end is painted: an instant (reduced-motion) scroll in its frame counted the end's changes (CLS 1.6).
    // And once the result has stopped growing (one read on done, the fixes file): drawn in view, it moved there.
    var seq = runSeq, lastH = -1, steady = 0, frames = 0;
    var ready = function () {
      if (seq !== runSeq) return;
      var h = resultEl.offsetHeight;
      steady = h === lastH ? steady + 1 : 0;
      lastH = h;
      if ((steady < 8 || agentReading()) && ++frames < 180) { requestAnimationFrame(ready); return; }
      resultEl.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      foldAfterScroll(seq, d);
    };
    nextFrame(ready);
  }
  /** CVL-742 live check (4 Nov): /webmcp's full read answers after done (0.8 s live), its "Reading…" line a tenth of the
   *  result. Scrolled to before it, the result grew in view and pushed the wall and the other view out (0.37-0.52). */
  function agentReading() {
    var r = $('agentResult');
    return !!r && !r.hasAttribute('data-scan-id') && !r.querySelector('[data-empty-reason]');
  }
  /** Folds once scrolling has stopped (mid-scroll the anchor is lost) and the card is off screen, else when it leaves. */
  function foldAfterScroll(seq, d) {
    var lastY = window.scrollY, still = 0, frames = 0;
    var tick = function () {
      if (seq !== runSeq) return;
      frames += 1;
      still = window.scrollY === lastY ? still + 1 : 0;
      lastY = window.scrollY;
      // A smooth scroll starts a frame late: settled = past 15 frames and 4 without a move.
      if ((frames < 15 || still < 4) && frames < 240) { requestAnimationFrame(tick); return; }
      if (!onScreen(d)) { fold(true); return; }
      stopFoldWatch();
      foldWatch = new IntersectionObserver(function (entries) {
        if (entries[entries.length - 1].isIntersecting) return;
        stopFoldWatch();
        foldAfterScroll(seq, d);
      });
      foldWatch.observe(d);
    };
    requestAnimationFrame(tick);
  }
  /** CVL-742: ending on screen, the card and its section keep their height until the fold, so what the end takes away
   *  moves nothing in view; the sections under it in view (the page log; /webmcp's guide), pushed down by the result, go
   *  unseen until then. A pressed scan the cache answers holds from its open frame: its pages, summary and done all land
   *  in the frames after it (/webmcp's guide moved 0.28 at 390). */
  function holdEnd() {
    if ((replayed && fromLink) || runStays() || !onScreen($('runDone'))) return;
    runEl.style.minHeight = runEl.offsetHeight + 'px';
    $('runDone').style.minHeight = $('runDone').offsetHeight + 'px';
    for (var el = runEl.nextElementSibling; el; el = el.nextElementSibling) {
      if (el !== resultEl && el.tagName === 'SECTION' && onScreen(el)) { el.classList.add('vhidden'); el.setAttribute('data-fold-show', ''); }
    }
  }
  /** Gives back what holdEnd held, for an end that never folds (stopped, nothing read) and for Start over. */
  function release() { runEl.style.minHeight = ''; $('runDone').style.minHeight = ''; unhold(); }
  /** Runs `change`, then scrolls back at once by what it moved the result. */
  function holdResult(change) {
    var was = resultEl.getBoundingClientRect().top;
    change();
    var moved = resultEl.getBoundingClientRect().top - was;
    if (moved) window.scrollBy({ top: moved, behavior: 'instant' });
  }
  var foldWatch = null;
  function stopFoldWatch() { if (foldWatch) { foldWatch.disconnect(); foldWatch = null; } }
  function onScreen(el) { var r = el.getBoundingClientRect(); return r.bottom > 0 && r.top < window.innerHeight; }

  /** The finished run's card, folded into its one line (CVL-512), and the page made a finished result's. */
  function fold(staged) {
    var d = $('runDone');
    var seq = runSeq;
    if (!staged) runEl.style.minHeight = '';
    d.style.minHeight = '';
    // What the end only made invisible (its place kept) goes now; what it hid for the fold comes back.
    unhold();
    var n = pagesRead(crawled || seen);
    var when = scannedAgo();
    $('runDoneLine').textContent = 'Scanned ' + $('mTarget').textContent + (when ? ' ' + when : '')
      + (n != null ? ' · ' + n + (n === 1 ? ' page' : ' pages') : '') + ' · finished';
    d.classList.add('done');
    d.open = false;
    hide($('tryWhile'));
    // With the link above the fold (#glance), a finished result's #leave can hold nothing that shows: an empty box
    // would push the result down, so it goes in the same frame as the fold.
    var leave = $('leave');
    var shows = false;
    for (var i = 0; i < leave.children.length; i++) {
      var c = leave.children[i];
      if (!c.classList.contains('hidden') && c.textContent.trim()) shows = true;
    }
    if (!shows) hide(leave);
    // A finished scan reopened from its link: the five steps are history the fold line already says ("· finished"), and
    // above the result they pushed its head and score out of the first screen (free-scan-fold.spec, 1366 and 390). The
    // link box under them stays (review B1); a scan run on this page keeps its steps.
    if (fromLink && replayed) hide($('stepper'));
    // The hero's explainer is for someone about to scan; above a finished result it pushes the result off a phone's
    // first screen (scan-run.css hides it under this class; the heading and the address box stay).
    if (!staged) { document.body.classList.add('scan-finished'); return; }
    // CVL-742: one height change a frame, each held at the result (one scroll for two moved what lay between them):
    // the card folded inside its locked section; then the section's height; then the explainer.
    nextFrame(function () {
      if (seq !== runSeq) return;
      holdResult(function () { runEl.style.minHeight = ''; });
      nextFrame(function () {
        if (seq !== runSeq) return;
        holdResult(function () { document.body.classList.add('scan-finished'); });
      });
    });
  }
  /** After the next frame is painted (a single requestAnimationFrame runs before its frame's paint). */
  function nextFrame(fn) { requestAnimationFrame(function () { requestAnimationFrame(fn); }); }
  /** Releases what the end held for the fold: invisible rows go (hidden), the page log comes back. Also on a new run
   *  before the fold (#2059 review: the email row stayed invisible for the whole next scan). */
  function unhold() {
    var held = document.querySelectorAll('[data-fold-hide]');
    for (var h = 0; h < held.length; h++) { held[h].removeAttribute('data-fold-hide'); held[h].classList.remove('vhidden'); hide(held[h]); }
    var back = document.querySelectorAll('[data-fold-show]');
    for (var b = 0; b < back.length; b++) { back[b].removeAttribute('data-fold-show'); back[b].classList.remove('vhidden'); }
  }

  function expandRun() {
    stopFoldWatch();
    runEl.style.minHeight = ''; $('runDone').style.minHeight = '';
    unhold();
    $('stageCard').style.minHeight = '';
    var head = $('stageCard').querySelector('.run-head');
    if (head) head.style.minHeight = '';
    var d = $('runDone');
    d.classList.remove('done');
    d.open = true;
    $('runDoneLine').textContent = '';
    show($('tryWhile')); $('tryWhile').classList.remove('vhidden');
    document.body.classList.remove('scan-finished');
  }

  function renderTypical(t) {
    var el = $('typical');
    // Only what the crawler computed from real finished scans; nothing here
    // invents a duration, and no figure is shown until there is one.
    if (!t || !t.runs || t.p50Seconds == null || t.p90Seconds == null) { hide(el); return; }
    el.innerHTML = '';
    el.appendChild(document.createTextNode('Of the last ' + t.runs + ' scans, half finished within '));
    var a = document.createElement('span'); a.className = 'num'; a.textContent = dur(t.p50Seconds * 1000); el.appendChild(a);
    el.appendChild(document.createTextNode(' and nine in ten within '));
    var b = document.createElement('span'); b.className = 'num'; b.textContent = dur(t.p90Seconds * 1000); el.appendChild(b);
    el.appendChild(document.createTextNode('.'));
    show(el);
  }

  // ── SAFE TO LEAVE ────────────────────────────────────────────────────────

  function resultUrl(id) { return location.origin + PAGE + '?scan=' + encodeURIComponent(id); }

  /* [removed when published: a note that named a real site or a private business detail] */
  function utmTail() {
    var keep = new URLSearchParams();
    new URLSearchParams(location.search).forEach(function (v, k) { if (/^utm_/.test(k)) keep.append(k, v); });
    var s = keep.toString();
    return s ? '&' + s : '';
  }

  function showLeave(id) {
    $('leaveHead').textContent = STEP_WORDS.keepLink;
    $('resultLink').value = resultUrl(id);
    $('resultLink').removeAttribute('placeholder'); // CVL-1060: the held place's stand-in goes with the real link
    $('keepLink').classList.remove('vhidden');
    // Every scan page loads seo-audit-email.js; /agent-readiness and /webmcp show the field only while the door takes them.
    if (window.CvlScanEmail) window.CvlScanEmail.reset(id);
    // The address bar holds the link too, so a reload reopens this scan; the visit's utm tags stay on it.
    // The link to share (resultUrl) carries none: it is not this visit's referral.
    try { history.replaceState(null, '', PAGE + '?scan=' + encodeURIComponent(id) + utmTail()); } catch (e) { /* file:// or sandboxed */ }
    show($('leave')); $('leave').classList.remove('vhidden');
    if (canNotify() && Notification.permission !== 'denied') {
      show($('notifyRow'));
      if (Notification.permission === 'granted') {
        hide($('notifyBtn'));
        $('notifyNote').textContent = 'This browser will tell you when it is done.';
      }
    }
  }

  $('copyLink').addEventListener('click', function () {
    var link = $('resultLink').value;
    var done = function () { $('copyLink').textContent = 'Copied'; };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(done, function () { $('resultLink').select(); });
    } else {
      $('resultLink').select();
    }
  });

  var canNotify = window.CvlScanResult.canNotify;

  // Asked only when the person clicks: a permission prompt nobody asked for is
  // one most people refuse, and then this button can never work for them.
  $('notifyBtn').addEventListener('click', function () {
    if (!canNotify()) return;
    var settle = function (p) {
      if (p === 'granted') {
        hide($('notifyBtn'));
        $('notifyNote').textContent = 'This browser will tell you when it is done.';
      } else {
        $('notifyNote').textContent = 'Notifications are blocked for this site in this browser.';
      }
    };
    try {
      var r = Notification.requestPermission(settle);
      if (r && r.then) r.then(settle);
    } catch (e) { settle('denied'); }
  });

  /** Told however the scan ended (the notification itself: seo-audit-result.js). */
  function notifyDone(ok) {
    if (!replayed && canNotify() && Notification.permission === 'granted') window.CvlScanResult.notify(ok, target);
  }


  // ── STARTING, REOPENING, LISTENING ───────────────────────────────────────

  /** `quiet`: a result link, which scrolls to the run only once the stream says the scan is running (CVL-512). */
  function resetRun(quiet) {
    runSeq += 1;
    stopListening();
    expandRun();
    if (liveOn || window.CvlScanReport) liveCall('reset');
    liveOff(); firstFinding = false; cachedRun = false;
    seen = 0; findings = 0; crawled = 0; queued = 0; maxPages = 0; stages = null; summaryPages = null; timeLimited = false; summaryWalls = null; summaryScore = null;
    // A quiet reset is a result link's: it is pending from the first render (nothing claimed or announced, CVL-446).
    opened = false; replayed = false; finished = false; finalStatus = null; beats = false; retryMs = 3000; fromLink = !!quiet;
    gotSummary = false; summaryTries = 0; shownEarly = false;
    startedAtMs = null; clockOffset = 0; lastFrameAt = 0; tookMs = null; lastAnnounced = '';
    rowsEl.innerHTML = '';
    $('copyLink').textContent = 'Copy link';
    hide(problemEl); hide(resultEl); $('stall').textContent = '';
    // CVL-742 live check (4 Nov): a pressed scan holds the leave box's place from the press, unseen until the link is
    // known (showLeave). Shown when the crawler answered (1 s live), it pushed the page log down (0.17 at 390).
    if (quiet) hide($('leave')); else { show($('leave')); $('leave').classList.add('vhidden'); } hide($('typical')); window.CvlScanResult.reset();
    // Its place under the steps is held from the first frame, unseen until the link is known (nothing below moves).
    $('keepLink').classList.add('vhidden');
    show($('stepper')); // a reopened finished link hid them (collapseRun); the next run draws them again
    if (window.CvlScanOffers) window.CvlScanOffers.reset();
    $('mCrawled').textContent = '0'; $('mQueued').textContent = '0'; $('mFindings').textContent = '0';
    $('mState').textContent = 'starting'; $('mDot').className = 'dot live';
    $('mElapsed').textContent = '–'; $('mLast').textContent = '–';
    $('runNote').textContent = '';
    $('restartNote').textContent = '';
    // Stop starts every run idle: a cancel still answering for the last scan never reaches this one (its own guard).
    var stopBtn = $('stopScan'); stopBtn.textContent = STEP_WORDS.stop; stopBtn.removeAttribute('aria-disabled'); stopBtn.removeAttribute('aria-busy');
    show($('startOver')); $('startOver').classList.remove('vhidden'); offerStop();
    $('mTarget').textContent = '–';
    renderSteps();
    show(runEl); show($('log'));
    if (!quiet) progressLine(null);
    // Not "Crawling…": the fetch is one stage of several, and the stage list
    // says which one is running (S33).
    // CVL-604 PR 5: named for the step running now (renderSteps), "Starting…" until the first one.
    $('scanBtn').disabled = true; $('scanBtn').textContent = STEP_WORDS.starting; $('scanBtn').setAttribute('aria-busy', 'true');
    renderSteps();
    if (!quiet) scrollToRun();
  }

  function scrollToRun() {
    runEl.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }

  /** CVL-541: when to come back, from the crawler's own retryAfterSeconds rounded up to whole minutes (never sooner
   *  than it said); without a time from it, `otherwise`. No full stop: the line goes on after it. */
  function tryAgainIn(seconds, otherwise) {
    if (typeof seconds !== 'number' || !isFinite(seconds) || seconds <= 0) return otherwise;
    var m = Math.ceil(seconds / 60);
    return 'Try again in ' + (m === 1 ? 'a minute' : m + ' minutes');
  }

  /** A scan that could not start: said on the page, and handed back in the same words (S39). */
  function refuse(head, body) { problem(head, body); return { status: 'refused', reason: head, detail: body }; }

  /** Starts a scan. Resolves to what happened (started, or refused and why); never rejects. */
  function start(url) {
    settle();
    leaveReport();
    resetRun();
    // CVL-1060: what the crawler's answer shows takes its place now, in the press's own frame, so the answer moves
    // nothing: it comes 0.8 s or more later on a real network, past the 500 ms a layout shift is forgiven after a press
    // (0.63 at 390 on /agent-readiness). Its link box sizes to its content there (.ar-link): a placeholder as long as the
    // link holds the filled height. Never the value, so there is nothing to copy; unseen while the box is vhidden, and
    // showLeave takes it away with the real link.
    $('resultLink').placeholder = resultUrl('00000000-0000-0000-0000-000000000000');
    if (window.CvlScanResult.pressed) window.CvlScanResult.pressed();
    fromLink = false;
    var mine = runSeq;
    // CVL-742: the address as typed holds the head's place until the crawler names it; "–" there let the head wrap
    // only when the name came (29 px down at 390).
    $('mTarget').textContent = String(url).replace(/^https?:\/\//, '').replace(/\/$/, '');
    pressedAt = Date.now(); loadReport();

    return fetch(SPIDER + '/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: url })
    }).then(function (r) {
      return r.json().then(function (b) { return { status: r.status, body: b }; });
    }).then(function (res) {
      if (mine !== runSeq) return { status: 'abandoned', reason: 'Started over' };
      wall.requested(res.status, res.body);
      // Crawler A4: each refusal names its limit. 'host' is about the site,
      // not the visitor; anything else at 429 is the per-visitor limit. The
      // global cap answers 503 (capacity, with the free-account offer below).
      var why = res.body && res.body.reason;
      var wait = res.body && res.body.retryAfterSeconds;
      if (res.status === 429 && why === 'host') return refuse('This site was just scanned', 'This site was scanned several times in the last few minutes. ' + tryAgainIn(wait, 'Try again shortly') + ' — or create a free account and crawl it without the free scan’s limits.');
      if (res.status === 429) return refuse('That is a lot of scans', 'We have had several scans from your connection recently. ' + tryAgainIn(wait, 'Try again in a few minutes') + '.');
      if (res.status === 503) return refuse('We are at capacity', 'A lot of people are scanning right now. ' + tryAgainIn(wait, 'Try again shortly') + ' — or create a free account and your crawl runs without queueing.');
      if (res.status !== 200 || !res.body || !res.body.scanId) return refuse('We could not crawl that', (res.body && res.body.error) || 'That address did not answer in a way we could read.');
      target = res.body.target || url;
      $('mTarget').textContent = target.replace(/^https?:\/\//, '').replace(/\/$/, '');
      if (res.body.cached) {
        cachedRun = true;
        $('runNote').textContent = 'We scanned this site recently, so this is that result rather than a fresh crawl of your server.';
      }
      // Carry the scan id to signup, so the account that lands opens on the
      // crawl this visitor just watched instead of on an empty state. Both
      // routes, because either can be lost: the query string survives a link
      // opened in a new tab, the stored copy survives a visitor who wanders off
      // and comes back through the home page.
      try { localStorage.setItem('cvl_scan_id', res.body.scanId); } catch (e) { /* private mode */ }
      if (res.body.cancelToken) try { sessionStorage.setItem(STOP_TOKEN_KEY + res.body.scanId, res.body.cancelToken); } catch (e) { /* no Stop, then */ }
      doors(res.body.scanId);
      // Only /seo-audit's scans are its funnel's requests: a page that reads its own result (/agent-readiness) sends none.
      if (window.CvlScanEvents && !window.CvlScanResult.done) window.CvlScanEvents.trackOnce('scan_requested', res.body.scanId, { crawl_run_id: res.body.scanId, cached: !!res.body.cached });
      showLeave(res.body.scanId);
      listen(res.body.scanId);
      offerStop();
      return { status: 'started', scanId: res.body.scanId, resultUrl: resultUrl(res.body.scanId), cached: !!res.body.cached };
    }).catch(function () {
      if (mine !== runSeq) return { status: 'abandoned', reason: 'Started over' };
      return refuse('We could not reach the crawler', 'The scanner did not answer. This is on our side, not yours — try again in a moment.');
    });
  }

  /** The result link, opened again: the live scan if it is still running, its
   *  finished result if not. The stream replays everything either way. */
  function reopen(id) {
    resetRun(true);
    fromLink = true;
    // Neutral until the stream says whether the scan is running or finished (CVL-446).
    $('scanBtn').textContent = 'Loading this scan…'; $('mDot').className = 'dot';
    renderSteps();
    // The stitch start() keeps, kept here too: a reopened link then signed up from
    // any door still lands the account on this scan.
    if (CLAIMABLE.test(id)) try { localStorage.setItem('cvl_scan_id', id); } catch (e) { /* private mode */ }
    doors(id); wall.reopened(id);
    // W-4 S2: every scan page with the events module counts its link opened (a check handed off from another site
    // lands here as often as on /seo-audit).
    if (window.CvlScanEvents) window.CvlScanEvents.trackOnce('share_link_opened', id, { crawl_run_id: id });
    showLeave(id);
    setTimeout(function () {
      if (!document.documentElement.classList.contains('scan-pending')) return;
      shownEarly = !finished;
      settle();
    }, PENDING_MS);
    listen(id);
  }

  function doors(id) { // both carry the scan to the account that lands (S34)
    // CVL-603 (S0 survey 10-29): only an id the claim doors take (a uuid: oauth.mjs isScanId, pending-scan.js RUN_RE).
    // An older one still reopens, but its doors carry nothing to claim: never a claim button that fails.
    var q = CLAIMABLE.test(id) ? '?scan=' + encodeURIComponent(id) : '';
    $('gateCta').setAttribute('href', '/start' + q);
    // CVL-920: the closing band's "Start free" keeps the scan too. A page cached from before it had the button has none.
    if ($('closeCta')) $('closeCta').setAttribute('href', '/start' + q);
    // CVL-787 VS2: /seo-audit's wall is one "Start free" (gateCta); /agent-readiness and /webmcp keep both OAuth doors.
    if ($('gateGoogle')) $('gateGoogle').closest('form').setAttribute('action', '/api/auth/google/start' + q);
    if ($('gateGithub')) $('gateGithub').closest('form').setAttribute('action', '/api/auth/github/start' + q);
    if (q && window.CvlScanOffers) window.CvlScanOffers.started(id); // CVL-566: the wait card's doors, only on /seo-audit
  }

  function listen(id) {
    stopListening(); // one stream and one clock, whatever came before
    scanId = id;
    // /webmcp asks for its first answer from here, while the scan runs (agent-readiness-result.js started).
    if (window.CvlScanResult.started) window.CvlScanResult.started({ spider: SPIDER, scanId: id });
    lastFrameAt = Date.now();
    clock = setInterval(tickClock, 1000);
    connect();
  }

  /** One EventSource. Called again after a stream that will not retry by
   *  itself (a crawler answering 502 mid-deploy, a CORS failure on reconnect
   *  ends EventSource at readyState 2): the replay from `open` is idempotent,
   *  so reconnecting can never double the table. */
  function connect() {
    var id = scanId;
    // CVL-462 F06: the stream is read from our own origin (staging/api/scan/stream.mjs relays the crawler's frames);
    // only the scan START goes to the crawler, which limits it per visitor address.
    es = new EventSource('/api/scan/stream?scanId=' + encodeURIComponent(id));
    var parse = function (e) {
      // The browser's own `open` Event shares the name of the crawler's open
      // frame and carries no data; only the frame is read.
      if (typeof e.data !== 'string') return null;
      try { return JSON.parse(e.data); } catch (err) { return null; }
    };

    es.addEventListener('open', function (e) {
      var d = parse(e);
      if (!d) return;
      frame();
      retryMs = 3000;
      // A reconnect replays the run from its first row: start the table again
      // rather than print every page twice.
      rowsEl.innerHTML = ''; seen = 0; findings = 0; $('mFindings').textContent = '0';
      // CVL-604 (SEO v2 Lead): the live report's tally starts over too, the report kept where it stands.
      if (opened && liveOk && !fromLink) liveCall('restart');
      // Decided on the FIRST open only: a scan watched live whose stream drops
      // and comes back after it finished is still the scan this visitor
      // watched, not a result reopened later.
      // Only a finished status is a replay (CVL-702): any other first status is a scan still under way.
      if (!opened) replayed = TERMINAL.indexOf(d.status) >= 0;
      if (!opened && fromLink && !replayed) { settle(); $('scanBtn').textContent = STEP_WORDS.starting; $('mDot').className = 'dot live'; scrollToRun(); }
      if (!opened && !replayed && window.CvlScanOffers) window.CvlScanOffers.running(); // CVL-566: the wait card, live runs only
      opened = true;
      // A crawler that sends the clock also beats every 30 s while it works;
      // only then is a silent minute news (the stall line).
      beats = typeof d.serverNow === 'number';
      if (!target && d.startUrl) {
        target = d.startUrl;
        $('mTarget').textContent = target.replace(/^https?:\/\//, '').replace(/\/$/, '');
        // A reopened link: the box says which site this is, as it did then.
        if (!$('scanUrl').value) $('scanUrl').value = $('mTarget').textContent;
      }
      if (typeof d.serverNow === 'number') clockOffset = Date.now() - d.serverNow;
      startedAtMs = typeof d.startedAt === 'number' && isFinite(d.startedAt) ? d.startedAt : null;
      if (d.maxPages) maxPages = d.maxPages;
      if (!replayed) restarted(d.restarts);
      else hide($('startOver'));
      offerStop();
      // CVL-742: how long scans usually take is for one under way: a finished one (cached or reopened) never shows it, so
      // a cached answer arriving after the press does not push the notes and the leave box down (0.25 at 1440).
      renderTypical(replayed ? null : d.typical);
      renderSteps(); tickClock();
      if (replayed && d.status === 'done') holdEnd();
    });
    es.addEventListener('page', function (e) { var d = parse(e); if (!d) return; frame(); addRow(d); livePage(d); renderSteps(); });
    es.addEventListener('progress', function (e) {
      var p = parse(e);
      if (!p) return;
      frame();
      crawled = p.crawled || 0;
      queued = Number(p.queued) || 0;
      if (p.maxPages) maxPages = p.maxPages;
      $('mCrawled').textContent = String(p.crawled);
      $('mQueued').textContent = String(p.queued);
      if (liveOk && !fromLink) liveCall('progress', p);
      renderSteps();
    });
    es.addEventListener('stage', function (e) { var d = parse(e); if (!d) return; frame(); stages = d; renderSteps(); });
    es.addEventListener('alive', function () { frame(); });
    // The crawler's own word that it began the run again (crawl/stream: its restart count rose).
    es.addEventListener('restarted', function (e) { var d = parse(e); if (!d) return; frame(); restarted(Number(d.count) || 0); });
    es.addEventListener('summary', function (e) {
      var d = parse(e); if (!d) return; frame(); gotSummary = true;
      if (typeof d.pagesOpened === 'number' && isFinite(d.pagesOpened)) summaryPages = d.pagesOpened;
      if (d.timeLimited === true) timeLimited = true;
      summaryWalls = wallsOf(d);
      summaryScore = scoreHead(d.score);
      var cap = typeof d.maxPages === 'number' && d.maxPages > 0 ? d.maxPages : maxPages;
      // Over an empty note or the 45 s one only: never over another (a cached result's, a stop's).
      if (d.timeLimited === true && summaryPages != null && cap && ($('runNote').textContent === '' || isLongNote())) {
        $('runNote').textContent = timeLimitNote(pagesRead(null), cap);
      }
      // CVL-560: what the stream said of the cap, for the wall (seo-audit-cap.js).
      window.CvlScanResult.render(d, { maxPages: maxPages, queued: queued, target: target, scanId: scanId, spider: SPIDER });
    });
    es.addEventListener('done', function (e) {
      var d = parse(e);
      if (!d) return;
      frame();
      // The crawler also ends ONE STREAM at its 30-minute ceiling with the run
      // still going ('running'): that is a stream to reopen, not a scan that
      // ended, so the page reconnects as it does after a drop.
      if (TERMINAL.indexOf(d.status) < 0) {
        es.close(); es = null;
        retryTimer = setTimeout(function () { retryTimer = null; if (!finished && scanId === id) connect(); }, 1000);
        return;
      }
      // A finished scan whose closing numbers did not come (the crawler withholds a summary it could not build): the
      // stream is opened again, up to three times, 2 s, 4 s, 8 s apart; the crawler builds a missing one on its next
      // read. /agent-readiness and /webmcp read their own result (CvlScanResult.done) and need no summary.
      if (d.status === 'done' && seen > 0 && !gotSummary && !window.CvlScanResult.done && summaryTries < 3) {
        es.close(); es = null;
        var wait = 2000 * Math.pow(2, summaryTries++);
        retryTimer = setTimeout(function () { retryTimer = null; if (!finished && scanId === id) connect(); }, wait);
        return;
      }
      // #2212 review: only an end that folds holds; a stopped or empty one gives back what its open frame held.
      if (d.status === 'done' && seen > 0) holdEnd(); else release();
      finished = true; finalStatus = d.status;
      // CVL-604: the live report reads the finished one into its own place. A good read ends the page as a reopened link
      // does (the server's report state); a failed one, or no report bundle, shows the page's own result: never blank.
      // A run that ended any other way leaves the live state as today.
      if (liveOn && d.status === 'done' && seen > 0) {
        Promise.resolve(liveCall('finish', id)).then(function (ok) {
          if (scanId !== id) return;
          liveOff();
          // The run card folds as it does today (collapseRun): the reopened link's state would drop it at once.
          if (ok) document.documentElement.classList.add('scan-live-done');
        });
      } else if (liveOn) { liveCall('reset'); liveOff(); }
      if (isLongNote()) $('runNote').textContent = '';
      $('restartNote').textContent = '';
      // Their place kept, unseen: /agent-readiness keeps the run card open, and a button row that went would move it.
      $('startOver').classList.add('vhidden'); $('stopScan').classList.add('vhidden');
      // "While it runs…" is run-time words: an ended scan keeps its place, unseen; a new run shows it again (expandRun).
      $('tryWhile').classList.add('vhidden');
      // How long it took, on the crawler's own clocks: from the run's start to
      // the end of its last stage. Unknown for a crawler that sends no stages
      // and a result reopened later, and then not shown.
      var last = stages && stages.stages && stages.stages.length ? stages.stages[stages.stages.length - 1] : null;
      tookMs = startedAtMs != null && last && last.endedAt != null ? Math.max(0, last.endedAt - startedAtMs)
        : startedAtMs != null && !replayed ? Math.max(0, serverNow() - startedAtMs) : null;
      stopListening();
      progressLine(null);
      $('scanBtn').disabled = false; $('scanBtn').textContent = AGAIN_LABEL; $('scanBtn').removeAttribute('aria-busy');
      $('leaveHead').textContent = 'Your result is saved at this link.' + (d.status === 'done' && seen > 0 ? ' Share it: anyone with it sees this result.' : '');
      // What the end hides in the leave box (the email row) keeps its place, unseen, until the fold.
      var shownBefore = runEl.style.minHeight ? [].filter.call($('leave').children, function (c) { return !c.classList.contains('hidden'); }) : [];
      if (window.CvlScanEmail) window.CvlScanEmail.finished(d.status === 'done' && seen > 0);
      if (window.CvlScanOffers) window.CvlScanOffers.finished();
      for (var k = 0; k < shownBefore.length; k++) {
        var gone = shownBefore[k];
        if (gone.classList.contains('hidden')) { gone.classList.remove('hidden'); gone.classList.add('vhidden'); gone.setAttribute('data-fold-hide', ''); }
      }
      if (d.status === 'done') {
        $('mDot').className = 'dot done';
        if (seen === 0) {
          notifyDone(false);
          problem('Nothing came back', 'The crawl ran but your server returned nothing we could read. That usually means it blocked us, or the address is not serving a website.');
          return;
        }
        notifyDone(true);
        if (!gotSummary && !window.CvlScanResult.done) {
          // Never a blank end: the pages above are real; the summary is what is missing, and the link brings it back.
          $('runNote').textContent = NO_SUMMARY_NOTE;
        }
        // The result is drawn (summary) and the run folds below: both show together (CVL-614 settle()), once the
        // to-dos carry their fixes (CVL-601 review: the cards grew under the reader when the fixes came after).
        window.CvlScanResult.viewed();
        if (window.CvlScanResult.whenFixed) window.CvlScanResult.whenFixed(settle); else settle();
        // S39: /agent-readiness reads its result now, summary frame or not.
        if (window.CvlScanResult.done) window.CvlScanResult.done({ spider: SPIDER, scanId: id });
        // CVL-558: where the card stays open, its step list still folds to one line now; the card keeps the height it
        // had, so nothing under it jumps. Its head keeps its height too: the shorter finished label rewraps it a line
        // shorter on a phone, which moved the steps under the visitor's eyes once the page stopped scrolling past the
        // card (/agent-readiness, owner 31 Oct).
        if (runStays()) {
          var head = $('stageCard').querySelector('.run-head');
          $('stageCard').style.minHeight = $('stageCard').offsetHeight + 'px';
          if (head) head.style.minHeight = head.offsetHeight + 'px';
        }
        renderSteps();
        collapseRun();
      } else {
        notifyDone(false);
        if (window.CvlScanResult.stopped) window.CvlScanResult.stopped();
        settle();
        $('mDot').className = 'dot bad';
        // A scan this tab stopped already says so (STOP_NOTE); the crawler's own reason is for every other stop.
        // CVL-541: the site answered 429 at the start, so nothing was read; the crawler gives no time to come back.
        if ($('runNote').textContent !== STOP_NOTE) {
          $('runNote').textContent = d.code === 'rate-limited' && d.reason ? d.reason + ', so nothing was read. Try again later.'
            : d.reason || 'The crawl stopped before it finished.';
        }
      }
      renderSteps(); tickClock();
    });
    es.onerror = function () {
      // readyState 0: EventSource is retrying by itself, and the stall line
      // says so. readyState 2: it has given up. Before any frame that is a
      // scan this page cannot load; after one, it is a dropped connection to
      // a scan that carries on, so the page reconnects itself, backing off.
      if (!es || es.readyState !== 2 || finished) return;
      if (!opened) {
        // A link somebody opened may be mistyped; a scan this page just started
        // is not, and that visitor typed no link.
        if (fromLink) problem('We could not load that scan', 'The scan link may be mistyped, or the scanner did not answer. Try again in a moment.');
        else problem('We lost the connection', 'The live scan could not be streamed to this page. Try again in a moment.');
        return;
      }
      es.close(); es = null;
      retryTimer = setTimeout(function () { retryTimer = null; if (!finished && scanId === id) connect(); }, retryMs);
      retryMs = Math.min(retryMs * 2, 30000);
    };
  }

  // CVL-604 (owner: "no where to change it"): Start over at any moment of a scan. This tab stops listening and gives the
  // form back; the scan itself carries on, and its link still opens it.
  $('startOver').addEventListener('click', function () {
    runSeq += 1;
    stopListening(); scanId = null;
    leaveReport();
    hide(runEl); hide($('log')); hide(resultEl); hide($('leave')); hide($('startOver')); hide($('stopScan'));
    release();
    $('runNote').textContent = ''; $('restartNote').textContent = '';
    history.replaceState(null, '', PAGE);
    settle();
    $('scanBtn').disabled = false; $('scanBtn').textContent = IDLE_LABEL; $('scanBtn').removeAttribute('aria-busy');
    document.title = BASE_TITLE;
    $('scanUrl').focus(); $('scanUrl').select();
  });

  // [removed when published: a note that named a real site or a private business detail]
  // /api/scan/cancel); the stream then ends it as 'cancelled', and the page says who stopped it.
  $('stopScan').addEventListener('click', function () {
    var id = scanId, token = stopToken(id), mine = runSeq;
    if (!token) return;
    var btn = $('stopScan');
    if (btn.getAttribute('aria-busy') === 'true') return;
    // aria-disabled, not disabled: a keyboard press keeps its focus while the cancel runs (the note says how it went).
    btn.textContent = STEP_WORDS.stopping; btn.setAttribute('aria-disabled', 'true'); btn.setAttribute('aria-busy', 'true');
    // A cancel that never answers gives up after 10 s, as a refused one does: the scan carries on, and the page says so.
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var giveUp = ctl ? setTimeout(function () { ctl.abort(); }, STOP_WAIT_MS) : null;
    fetch(SPIDER + '/api/scan/cancel', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scanId: id, cancelToken: token }),
      signal: ctl ? ctl.signal : undefined
    }).then(function (r) { return r.status; }, function () { return 0; }).then(function (status) {
      if (giveUp) clearTimeout(giveUp);
      // Spent: cleared, unless the same scan was started again since and holds a token of its own now.
      try { if (sessionStorage.getItem(STOP_TOKEN_KEY + id) === token) sessionStorage.removeItem(STOP_TOKEN_KEY + id); } catch (e) { /* gone with the tab */ }
      // The answer for a run this page has since left (Start over, a new scan, the same link opened again) touches
      // nothing: that run has its own Stop and its own note.
      if (mine !== runSeq) return;
      // Its place kept, unseen (nothing moves), and ready to say Stop again for the next scan.
      btn.classList.add('vhidden'); btn.textContent = STEP_WORDS.stop; btn.removeAttribute('aria-disabled'); btn.removeAttribute('aria-busy');
      // A run that has already ended says how it ended: stopped is this tab's stop; any other end keeps its own note.
      if (finished) { if (finalStatus === 'cancelled') $('runNote').textContent = STOP_NOTE; return; }
      $('runNote').textContent = status === 200 ? STOP_NOTE : STOP_FAILED_NOTE;
    });
  });

  // CVL-599 handoff (to-do ba98b5f2): after a result the box still holds that site, and people clicked it again and
  // again (rage bursts, each followed by a new scan) to get rid of it. Once a scan is over, the first click into the box
  // selects the whole address, so typing replaces it; a second click places the caret as usual. Only while the box still
  // holds the scanned address: what the visitor typed since is theirs (review of #2113).
  var picked = false, scanned = null;
  $('scanUrl').addEventListener('blur', function () { picked = false; });
  $('scanUrl').addEventListener('click', function () {
    var box = $('scanUrl');
    if (picked || !box.value || $('scanBtn').disabled || $('scanBtn').textContent !== AGAIN_LABEL) return;
    if (box.value.trim() !== scanned && box.value.trim() !== $('mTarget').textContent) return;
    picked = true;
    box.select();
  });

  // CVL-849 (owner Q28): the × in the box empties it and puts the caret back; hand.css hides it while the box is empty.
  // /seo-audit only: /webmcp and /agent-readiness run this file too and have no ×.
  if ($('scanClear')) $('scanClear').addEventListener('click', function () { var box = $('scanUrl'); box.value = ''; box.focus(); });

  // S39: the form is a WebMCP tool (agent-readiness.html says why); a press an agent
  // filled in runs this same handler and is answered with what the person sees.
  $('scanForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var v = $('scanUrl').value.trim();
    scanned = v;
    var outcome = v ? start(v) : Promise.resolve({ status: 'refused', reason: 'No address', detail: 'Give the address of a website.' });
    if (e.agentInvoked && typeof e.respondWith === 'function') e.respondWith(outcome);
  });

  // CVL-604 PR 5: on a phone the stage list with its times folds under "Details": the steps above carry the run. Set
  // before the run card ever shows, so it moves nothing.
  // Turned to landscape or widened, the list opens again: above 600 px it has no Details to press (scan-run.css).
  if ($('stageDetails') && window.matchMedia) {
    var phone = window.matchMedia('(max-width: 600px)');
    if (phone.matches) $('stageDetails').open = false;
    var widened = function (e) { if (!e.matches) $('stageDetails').open = true; };
    if (phone.addEventListener) phone.addEventListener('change', widened); else if (phone.addListener) phone.addListener(widened);
  }

  // The result link (S33), or the landing-hero handoff, the same as /funnel-audit.
  var params = new URLSearchParams(location.search);
  var shared = params.get('scan');
  var q = params.get('url');
  if (shared && /^[A-Za-z0-9-]{8,80}$/.test(shared)) reopen(shared);
  else if (q) { $('scanUrl').value = q; start(q); }
})();
