import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../lib/catalogue';
import { ROUTE_LOCK } from '../../../.archive/web/lib/route-lock';
import { ASK_TOOL_SAFETY } from '../../../packages/db/src/ask-tool-safety';
import { ASK_TOOL_NAMES, TOOL_WORDS } from '../../connect-server/lib/ask-tools';
import { UNTRUSTED_READINGS } from '../../connect-server/lib/ask-untrusted';
import { PAGE_READINGS } from '../../connect-server/lib/ask-page-map';

/**
 * CVL-1062 (CVL-388 option A): the four retiring tools are removed on their sunset day, 2026-12-16, not
 * just deprecated. The route lock keeps each line, marked removed (never deleted). Only what was announced
 * goes: the tools, and cvl_seo_issue_on_purpose's REST mirror. GET /api/board was never announced and
 * stays (CVL-1063), and so does the Site audit's "Not a problem" room action, which the successor writes.
 */
const GONE = ['cvl_seo_write_fix', 'cvl_board_list', 'cvl_recommendations', 'cvl_seo_issue_on_purpose'];
const root = new URL('../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

describe('CVL-1062: the four retired tools are gone, not deprecated', () => {
  it('no door lists or runs them, and their successors are still there', () => {
    const names = TOOLS.map((t) => t.name);
    for (const name of GONE) expect(names, name).not.toContain(name);
    for (const name of ['cvl_todos_list', 'cvl_seo_issue_not_a_problem']) expect(names).toContain(name);
  });

  it('the route lock keeps each line, removed on its sunset day', () => {
    for (const name of GONE) {
      const entry = ROUTE_LOCK.tools.find((t) => t.name === name);
      expect(entry, name).toMatchObject({ sunset: '2026-12-16', removed: '2026-12-16' });
    }
  });

  it('Ask can no longer call cvl_recommendations, and no safety row or chip is left for any of them', () => {
    for (const name of GONE) {
      expect(ASK_TOOL_NAMES as readonly string[], name).not.toContain(name);
      expect(TOOL_WORDS, name).not.toHaveProperty(name);
      expect(ASK_TOOL_SAFETY, name).not.toHaveProperty(name);
      expect([...UNTRUSTED_READINGS], name).not.toContain(name);
      expect(Object.values(PAGE_READINGS), name).not.toContain(name);
    }
  });

  // POST /api/seo/issue-on-purpose, its announced REST mirror, answers 404 no_such_tool: .archive/web/tests/470-prod-door-class-gate.test.ts.
  it('GET /api/board and the room action stay', () => {
    expect(ROUTE_LOCK.routes).toContain('GET /api/board');
    expect(read('.archive/web/app/api/board/route.ts')).toMatch(/export async function GET\(/);
    expect(read('apps/web/seo-room-actions.mjs')).toContain("async 'issue-on-purpose'(ws, body)");
  });
});
