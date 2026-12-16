import type { PgDriver } from '../driver';
import { folderOf, normaliseRule, validRule, type RuleKind } from './owner-rules';
import type { PageType, PageTypeStatus, SetByKind } from './types';

/**
 * SUGGESTED FOLDER RULES (Page types epic, slice PT10; owner ruling F-Q12). The room offers
 * "(Suggested) Pages under /collections/ are Category pages" for a folder whose pages already agree.
 * Nothing changes until the owner presses Apply (PT9's applyRule); Dismiss hides it for good
 * (page_type_rule_dismissals, 0319), and a re-crawl never brings it back.
 *
 * A folder is suggested only when (the epic's risk: never a folder whose pages are mixed)
 *   - it is a first-segment folder (owner-rules.ts folderOf: a locale prefix is part of it,
 *     "/ar/collections/") holding at least MIN_PAGES pages;
 *   - EVERY page in it that is not Confirmed is Estimated, all as the same type: one page that needs
 *     you, or one not sorted yet, and it is not;
 *   - no page in it is held by a rule of yours as another type, and no live rule of yours already
 *     speaks for the folder (of any type: the owner has answered for it);
 *   - the owner has not dismissed (folder, type);
 *   - Apply would change at least one page.
 * A page someone confirmed one at a time is left out of the agreement: no rule ever changes it.
 *
 * Each says its pages, what Apply would change, and its page views over the room's window WITH the
 * denominator (every page view of the window). Most visited first, MAX_SUGGESTIONS at most.
 */

export const MIN_PAGES = 3;
export const MAX_SUGGESTIONS = 5;

export interface SuggestPage {
  pathKey: string;
  status: PageTypeStatus;
  type: PageType | null;
  setBy: SetByKind | null;
  /** Page views over the window (measured); 0 without one. */
  views: number;
}

export interface RuleKey {
  kind: RuleKind;
  pattern: string;
  type: PageType;
}

export interface ViewsWindow {
  /** Every page view of the window, on any page: the denominator. */
  total: number;
  window: { from: string; to: string; days: number };
}

export interface FolderSuggestion {
  kind: 'under';
  pattern: string;
  type: PageType;
  pages: number;
  wouldChange: number;
  visits: { matched: number; total: number; window: ViewsWindow['window'] } | null;
}

const ONE_AT_A_TIME: ReadonlySet<string> = new Set(['you', 'teammate', 'app']);
const keyOf = (r: { kind: string; pattern: string; type: string }) => `${r.kind}|${r.pattern}|${r.type}`;

/** The suggestions over a site's pages (pure). */
export function suggestRules(
  pages: readonly SuggestPage[],
  { rules, dismissed, views }: { rules: readonly RuleKey[]; dismissed: readonly RuleKey[]; views: ViewsWindow | null },
): FolderSuggestion[] {
  const folders = new Map<string, SuggestPage[]>();
  for (const p of pages) {
    const f = folderOf(p.pathKey);
    if (f) folders.set(f, [...(folders.get(f) ?? []), p]);
  }
  const ruled = new Set(rules.filter((r) => r.kind === 'under').map((r) => normaliseRule(r).pattern));
  const gone = new Set(dismissed.map(keyOf));
  const out: FolderSuggestion[] = [];
  for (const [folder, inside] of folders) {
    const pattern = normaliseRule({ kind: 'under' as const, pattern: folder }).pattern;
    if (inside.length < MIN_PAGES || ruled.has(pattern)) continue;
    const open = inside.filter((p) => !(p.status === 'confirmed' && ONE_AT_A_TIME.has(p.setBy ?? '')));
    const types = new Set(open.filter((p) => p.status !== 'confirmed').map((p) => p.type));
    if (open.some((p) => p.status === 'needs_you' || p.status === 'not_sorted') || types.size !== 1) continue;
    const type = [...types][0]!;
    // A page your rule holds as another type: a suggestion never overrides your rule.
    if (open.some((p) => p.status === 'confirmed' && p.type !== type)) continue;
    const rule = { kind: 'under' as const, pattern, type };
    if (!validRule(rule) || gone.has(keyOf(rule))) continue;
    const wouldChange = open.filter((p) => p.status !== 'confirmed').length;
    const matched = inside.reduce((sum, p) => sum + p.views, 0);
    out.push({
      kind: 'under', pattern: rule.pattern, type, pages: inside.length, wouldChange,
      visits: views ? { matched, total: views.total, window: views.window } : null,
    });
  }
  return out
    .sort((a, b) => (b.visits?.matched ?? 0) - (a.visits?.matched ?? 0) || b.pages - a.pages || (a.pattern < b.pattern ? -1 : 1))
    .slice(0, MAX_SUGGESTIONS);
}

/**
 * The same over the store, for one workspace. `viewsCtes` are the room's own `win (f, t)` and
 * `v (k, views)` (apps/web/page-types-sql.mjs PAGE_VIEWS_CTES), so the share is counted exactly as the
 * room counts; without them, no share is said.
 */
export async function suggestedRules(db: PgDriver, ws: string, opts: { viewsCtes?: string } = {}): Promise<FolderSuggestion[]> {
  const ctes = opts.viewsCtes ?? `win as (select null::date f, null::date t), v as (select null::text k, 0::bigint views where false)`;
  const [row] = await db.query<{ blob: Record<string, any> }>(
    `with ${ctes}
     select json_build_object(
       'pages', (select coalesce(json_agg(json_build_object('pathKey', t.path_key, 'status', t.status, 'type', t.type,
                   'setBy', t.set_by, 'views', coalesce(v.views, 0))), '[]'::json)
                  from page_types t left join v on v.k = t.path_key
                 where t.workspace_id = $1 and t.path_key like '/%/%'),
       'rules', (select coalesce(json_agg(json_build_object('kind', kind, 'pattern', pattern, 'type', type)), '[]'::json)
                  from page_type_rules where workspace_id = $1 and removed_at is null),
       'dismissed', (select coalesce(json_agg(json_build_object('kind', kind, 'pattern', pattern, 'type', type)), '[]'::json)
                  from page_type_rule_dismissals where workspace_id = $1),
       'total', (select coalesce(sum(views), 0)::bigint from v),
       'from', (select f::text from win), 'to', (select t::text from win), 'days', (select (t - f + 1)::int from win)
     ) blob`,
    [ws],
  );
  const b = row!.blob;
  return suggestRules(
    b.pages.map((p: SuggestPage) => ({ ...p, views: Number(p.views) })),
    {
      rules: b.rules,
      dismissed: b.dismissed,
      views: opts.viewsCtes && b.from ? { total: Number(b.total), window: { from: b.from, to: b.to, days: b.days } } : null,
    },
  );
}

/** "Not this one", for good: recorded once (a second press is no error). Never deleted by the room. */
export async function dismissSuggestion(db: PgDriver, ws: string, input: RuleKey): Promise<void> {
  const rule = normaliseRule(input);
  if (!validRule(rule)) throw new Error('not a page type rule');
  await db.query(
    `insert into page_type_rule_dismissals (workspace_id, kind, pattern, type) values ($1, $2, $3, $4)
     on conflict (workspace_id, kind, pattern, type) do nothing returning 1`,
    [ws, rule.kind, rule.pattern, rule.type],
  );
}
