/**
 * CVL-519 S2 — the errors visitors hit, from the MCP's own cvl_issues_list in-process (UTC days): the errors seen in
 * the review's days that are the site's own code or could not be traced (the tool's own `issues`; apps and browsers
 * are its `not_yours_to_fix` and are left out), in the tool's order (those that hit a buying page first). People and
 * visits are the tool's all-time counts, and the page says so. No claim of lost orders: that needs a matched
 * comparison (CVL-516), not this list.
 */
import type { PgDriver } from '../../packages/db/src/driver';
import { runReadTool } from './tools';

export const ERRORS_SHOWN = 5;

export interface ErrorRow { title: string; firstSeen: string; people: number; buyingVisits: number }

type Issues = { issues: Array<{ title: string; first_seen: string; people: number; buying_page_visits: number; status: string; resolved?: boolean }> };

export function errorRowsOf(answer: Issues): ErrorRow[] {
  return answer.issues
    .filter((i) => !i.resolved && i.status !== 'ignored' && i.status !== 'resolved')
    .slice(0, ERRORS_SHOWN)
    .map((i) => ({ title: i.title.length > 90 ? `${i.title.slice(0, 89)}…` : i.title, firstSeen: String(i.first_seen).slice(0, 10), people: i.people, buyingVisits: i.buying_page_visits }));
}

export async function errorRows(db: PgDriver, workspaceId: string, from: string, to: string): Promise<ErrorRow[]> {
  return errorRowsOf(await runReadTool<Issues>(db, workspaceId, 'cvl_issues_list', { from, to }));
}
