/**
 * CVL-602 slices 2–4 (the SEO v2 Lead's ruling, 7 Nov), for the free scan's result (seo-audit-result.js calls it): the
 * result's own section nav, and the refused AI agents named. Split out of seo-audit-result.js to keep that file within
 * the repo's 500-line cap; loaded just before it on /seo-audit.
 */
window.CvlScanSections = (function () {
  var $ = function (id) { return document.getElementById(id); };
  /** owner-words.ts SCAN_NAV, SCAN_AGENTS and AGENT_ROWS, spelled here (a static page cannot import them;
   *  seo-audit-report-nav-cvl602.test.ts and seo-audit-agents-named-cvl602.test.ts pin them). */
  var NAV = { score: 'Score', fixFirst: 'Fix these first', issues: 'Issues', pages: 'Pages', agents: 'AI assistants', clean: 'nothing to fix' };
  var REFUSED = 'Refused:';
  var ROBOTS = { allowed: 'robots.txt lets it in', blocked: 'robots.txt keeps it out', unknown: 'robots.txt was not read', none: 'No robots.txt file was served' };
  var ASKED_REFUSED = 'Refused when asked as this agent';
  /** The crawler's stored agent rows are read once per render; a later render's read wins. */
  var agentRead = 0;

  /** A new result: a read still out for the last one is dropped when it lands; the names are cleared and the link points
   *  at this scan. False where the page has no list (/agent-readiness and /webmcp run the result file without it). */
  function reset(ctx) {
    agentRead++;
    if (!$('agentRefused') || !$('agentRefusedHead') || !$('agentEach')) return false;
    $('agentRefused').innerHTML = '';
    $('agentRefused').classList.add('hidden'); $('agentRefusedHead').classList.add('hidden');
    $('agentEach').setAttribute('href', '/agent-readiness' + (ctx && ctx.scanId ? '?scan=' + encodeURIComponent(ctx.scanId) : ''));
    return true;
  }

  /** CVL-602 slice 4: the refused agents, named, from GET <spider>/api/scan/agent-readiness (it reads what the scan
   *  stored and starts nothing). A read that fails, is slow or names none leaves the counts and the link: never a blank,
   *  never a guessed name. Text only (textContent). */
  function nameRefused(ctx) {
    var ticket = agentRead;
    var slow = new Promise(function (done) { setTimeout(function () { done(null); }, 8000); });
    var read = fetch(ctx.spider + '/api/scan/agent-readiness?scanId=' + encodeURIComponent(ctx.scanId))
      .then(function (res) { return res && res.status === 200 ? res.json() : null; });
    Promise.race([read, slow]).then(function (body) {
      var ai = body && body.aiAccess;
      var rows = ai && Array.isArray(ai.agents) ? ai.agents.filter(function (g) { return g && g.live_verdict === 'blocked' && g.agent; }) : [];
      if (ticket !== agentRead || !rows.length) return;
      var list = $('agentRefused');
      for (var i = 0; i < rows.length; i++) {
        var g = rows[i];
        var robots = ai.robotsTxt === true ? ROBOTS[g.robots_allows === true ? 'allowed' : g.robots_allows === false ? 'blocked' : 'unknown']
          : ai.robotsTxt === false ? ROBOTS.none : ROBOTS.unknown;
        var li = document.createElement('li');
        li.textContent = g.agent + (g.vendor ? ' (' + g.vendor + ')' : '') + ': ' + robots + ' · ' + ASKED_REFUSED;
        list.appendChild(li);
      }
      $('agentRefusedHead').textContent = REFUSED;
      $('agentRefusedHead').classList.remove('hidden'); list.classList.remove('hidden');
    }).catch(function () {});
  }

  /** CVL-602 slices 2–3 (the SEO v2 Lead's ruling, 7 Nov): the report's own blocks, each the page shows, in page order,
   *  with its count. Issues and AI assistants (refused) read ✓ at 0, with words for a screen reader; Score and Pages
   *  carry no ✓. Left on a wide screen, sticky tabs on a phone (lean-scan-run.css .reportnav). */
  function renderNav(s) {
    var list = $('reportNavList');
    if (!list) return;
    list.innerHTML = '';
    var on = function (id) { var e = $(id); return !!e && !e.hidden && !e.classList.contains('hidden'); };
    var items = [];
    if (on('scoreBlock')) items.push([NAV.score, 'scoreBlock']);
    var fixes = document.querySelectorAll('#issues .issue').length;
    if (on('fixHead') && fixes > 0) items.push([NAV.fixFirst + ' ' + fixes, 'fixHead']);
    var report = reportIssues();
    if (report != null && on('scanReport')) items.push(report > 0 ? [NAV.issues + ' ' + report, 'scanReport'] : [NAV.issues + ' ✓', 'scanReport', NAV.issues + ': ' + NAV.clean]);
    var a = s.agents;
    var asked = a ? (Number(a.listed) || 0) - (Number(a.notProbed) || 0) : 0;
    // The teaser shows whenever an agent was asked and the probes landed (seo-audit-result.js renderAgents): same rule.
    if (!s.agentsPending && asked > 0) {
      var r = Number(a.refused) || 0;
      items.push(r > 0 ? [NAV.agents + ' ' + r, 'agentTeaser', NAV.agents + ': ' + r + ' refused'] : [NAV.agents + ' ✓', 'agentTeaser', NAV.agents + ': ' + NAV.clean]);
    }
    if (Number(s.pagesOpened) > 0 && $('log')) items.push([NAV.pages + ' ' + s.pagesOpened, 'log']);
    items.sort(function (x, y) { return $(x[1]).compareDocumentPosition($(y[1])) & 4 ? -1 : 1; });
    for (var i = 0; i < items.length; i++) {
      var li = document.createElement('li'), link = document.createElement('a');
      link.href = '#' + items[i][1];
      link.textContent = items[i][0];
      if (items[i][2]) link.setAttribute('aria-label', items[i][2]);
      li.appendChild(link); list.appendChild(li);
    }
    $('reportNav').classList.toggle('hidden', items.length === 0);
    // The wide-screen column layout is the nav's own (lean-scan-run.css #result.has-nav): no nav, no column.
    $('result').classList.toggle('has-nav', items.length > 0);
  }

  /** The full report's issue count on a result link (the server's data block, apps/web/free-scan-page.mjs), or null. */
  function reportIssues() {
    var data = $('cvl-scan-report');
    if (!data) return null;
    try {
      var issues = JSON.parse(data.textContent).native1.issues;
      return Array.isArray(issues) ? issues.length : null;
    } catch (e) { return null; }
  }

  return { reset: reset, nameRefused: nameRefused, nav: renderNav };
})();
