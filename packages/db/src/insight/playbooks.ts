/**
 * CVL-388 S11 (owner ruling Q5, PICK): the playbook section each rule's Do line comes from, as
 * 'skill-name#PB-ID'. The sections live in the public skills (Convertlyft/skills, `### PB-…` headings,
 * parsed by scripts/build-public-skills.mjs); packages/db/tests/insight-playbooks.test.ts holds every
 * rule to one, and every one to a section that exists in the bundle.
 */
export const PLAYBOOKS: Readonly<Record<string, string>> = {
  'acq.conversion-trend': 'diagnosing-conversion-drops#PB-DROP-SOURCE-RATE-FELL',
  'acq.paid-no-conversion': 'running-paid-ads#PB-ACQ-CAMPAIGN-NOTHING',
  'acq.source-win': 'optimizing-conversions#PB-ACQ-SOURCE-WINS',
  'acq.unattributed': 'measuring-with-analytics#PB-MEASURE-UNATTRIBUTED',
  'behavior.scroll-bottom': 'reading-behaviour-data#PB-BEHAVIOUR-SCROLL-SHORT',
  'cro.cold-cta': 'optimizing-conversions#PB-CRO-ATTENTION-OFF-ACTION',
  'cro.page-leak': 'optimizing-conversions#PB-CRO-LANDING-VS-LANDING',
  'cro.source-landing': 'optimizing-conversions#PB-CRO-LANDING-VS-LANDING',
  'acq.ad-wrong-page': 'running-paid-ads#PB-ACQ-AD-WRONG-PAGE',
  'acq.ai-tools': 'optimizing-conversions#PB-ACQ-AI-TOOLS',
  'health.slow-money-page': 'optimizing-conversions#PB-CRO-SLOW-MONEY-PAGE',
  'cro.product-short': 'optimizing-conversions#PB-CRO-PRODUCT-SHORT',
  'acq.campaign-nothing': 'running-paid-ads#PB-ACQ-CAMPAIGN-NOTHING',
  'cro.page-win': 'optimizing-conversions#PB-CRO-PAGE-WINS',
  'ecom.step-drop': 'optimizing-conversions#PB-FUNNEL-BIGGEST-LEAK',
  'errors.browser-noise': 'fixing-production-errors#PB-ERR-CANTSEE',
  'errors.site-code': 'fixing-production-errors#PB-ERR-YOURS',
  'form.abandon': 'finding-ux-friction#PB-FRICTION-FORM-ABANDON',
  'friction.dead-block': 'finding-ux-friction#PB-FRICTION-STUCK-BLOCK',
  'friction.dead-cta': 'finding-ux-friction#PB-FRICTION-STUCK-CONTACT',
  'friction.rage': 'finding-ux-friction#PB-FRICTION-RAGE',
  'funnel.anomaly': 'diagnosing-conversion-drops#PB-FUNNEL-STEP-FELL',
  'health.ad-blocked': 'measuring-with-analytics#PB-MEASURE-AD-BLOCKED',
  'health.slow-page': 'optimizing-conversions#PB-CRO-SLOW-MONEY-PAGE',
  'health.vital-poor': 'improving-search-rankings#PB-SPEED-VITAL-POOR',
  // Until a PB-CONV-TRACKING-BROKE section lands in the public skills repo (needs owner approval to push there).
  'health.results-stopped': 'measuring-with-analytics#PB-MEASURE-MAP-CONVERSION',
  'heatmaps.no-contact': 'optimizing-conversions#PB-CRO-NO-CONTACT',
  'install.conversion-mapping': 'measuring-with-analytics#PB-MEASURE-MAP-CONVERSION',
  // CVL-388 What to do rework: naming what the site sells is that playbook's first step ("decide what a win is").
  'install.site-type': 'measuring-with-analytics#PB-MEASURE-MAP-CONVERSION',
  'paths.exit-spike': 'reading-behaviour-data#PB-BEHAVIOUR-EXIT-PAGE',
  'replays.friction-evidence': 'watching-session-replays#PB-REPLAY-WATCH-FRICTION',
  'seo.crawl-more': 'auditing-site-seo#PB-AUDIT-CRAWL-MORE',
  'seo.crawl-problem': 'auditing-site-seo#PB-AUDIT-CRAWL-PROBLEM',
  'seo.crawl-stale': 'auditing-site-seo#PB-AUDIT-CRAWL-STALE',
  'seo.no-structured-data': 'adding-schema-markup#PB-SCHEMA-NONE',
  'seo.not-set-up': 'getting-started-with-convertlyft#PB-START-SEO',
  'seo.rank-lost': 'improving-search-rankings#PB-RANK-LOST',
  'seo.brand-unrecognised': 'improving-search-rankings#PB-BRAND-UNRECOGNISED',
  'sessions.crashed': 'fixing-production-errors#PB-ERR-CRASHED-VISITS',
};

export const playbookOf = (ruleId: string): string | null => PLAYBOOKS[ruleId] ?? null;
