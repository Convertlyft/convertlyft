// SEO room rebuild (PRD 2026-10-07) — the flow engine (deep module, pure).
// Crawl → Keywords → Competitors → Opportunities (+ brief). Inputs are rows
// already stored; no I/O anywhere below. Tests: tests/seo-flow-engine.test.ts.
export { keywordsForSite, crawlTopics, mapKeywords, MAP_STRICT_FLAG } from './seo-flow-keywords.mjs';
export { scoreCompetitors, labelDomain, positionWeight, DIRECTORY_SEED } from './seo-flow-competitors.mjs';
export { opportunities, winnability, moneyIntent } from './seo-flow-opportunities.mjs';
export { briefFor, noCopy } from './seo-flow-brief.mjs';
