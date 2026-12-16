import { describe, expect, it } from 'vitest';
import { MAPPED_PAGES, readingForPage } from '../lib/ask-page-map.ts';

/**
 * CVL-661 Ask S10 — G21 (owner, 2026-10-31): THE SERVER'S PAGE MAP DECIDES THE FIRST READING AND THE "LOOKING AT"
 * CHIP. What to do, Funnels, Recordings, Site health's Friction and Errors, and SEO are mapped, each to its reading;
 * Home (its Ask box), Traffic (the reading floor), AI apps and Settings (help only) have no chip. The pane shows the chip
 * only for a page on this list (apps/web askPane.js paneChip), so the list is the promise.
 */
describe('G21: the pages Ask reads first, and the chip', () => {
  it('maps each G21 page to its reading', () => {
    expect(readingForPage('insights')).toBe('cvl_todos_list'); // CVL-1062: the successor of cvl_recommendations
    expect(readingForPage('funnels')).toBe('cvl_funnels_list');
    expect(readingForPage('sessions')).toBe('cvl_sessions_summary');
    expect(readingForPage('replays')).toBe('cvl_replays_list');
    expect(readingForPage('friction')).toBe('cvl_dead_clicks');
    expect(readingForPage('errors')).toBe('cvl_issues_list');
    expect(readingForPage('seo')).toBe('cvl_seo_audit');
  });

  it('gives Home, Traffic, AI apps and Settings (and their tabs) no chip', () => {
    for (const page of ['home', 'analytics', 'paths', 'connected-apps', 'developer', 'settings', 'install', 'billing', 'digests', 'channels', 'destinations', 'page-types', 'notifications']) {
      expect(MAPPED_PAGES, page).not.toContain(page);
    }
  });
});
