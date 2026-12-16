/**
 * THE POST-DEPLOY RE-RENDER (CVL-388 What to do rework, owner-decided 2026-10-19).
 *
 * A to-do's title is a stored copy: before this, new words reached an owner only when each producer next ran (the
 * weekly insight run, days later). Right after each deploy, `scripts/todos/rerender-titles.ts` reads every open
 * finding's STORED facts, re-renders its title with titles.ts and re-places every open to-do in its group
 * (todo-groups.ts) — no new analysis, nothing counted again. Idempotent: a second run changes nothing.
 *
 * What it cannot re-render, and says so: a watch trip's sentence is stored only as text (watch_trips.what), so its
 * words change on the trip's next firing; its group is set now.
 *
 * Pure planning here (tested on pglite); the script only reads, plans and writes through the Management API.
 */
import { RESULTS, type ResultWords } from './owner-words';
import { exitUsual, titleFor } from './insight/titles';
import { insightPlace, placeOrder, tagFor, watchPlace, type Placed } from './todo-groups';
import { ERRORS_KEY, NOT_TODO_RULES, NOT_TODO_WATCH, errorsTitle } from './todos';

const OPEN = `('to_do', 'came_back', 'fix_claimed', 'later')`;

/** One read: what the plan needs, every site at once (tens of rows a site). */
export const RERENDER_READ_SQL = `select json_build_object(
  'types', (select coalesce(json_object_agg(workspace_id, type), '{}'::json) from site_types where type is not null),
  'insights', (select coalesce(json_agg(json_build_object('id', i.id, 'ws', i.workspace_id, 'ruleId', i.rule_id, 'stableKey', i.stable_key,
      'severity', i.severity, 'subject', i.subject, 'evidence', i.evidence, 'metricValue', i.metric_value::float8,
      'denominator', i.denominator::float8, 'title', i.title)), '[]'::json)
     from insights i where i.status in ('open', 'regressed')),
  'todos', (select coalesce(json_agg(json_build_object('id', t.id, 'ws', t.workspace_id, 'key', t.problem_key, 'title', t.title, 'tag', t.tag,
      'grp', t.grp, 'technical', t.technical, 'place', t.place)), '[]'::json)
     from todos t where t.status in ${OPEN}),
  'trips', (select coalesce(json_agg(json_build_object('ws', w.workspace_id, 'key', 'watch:' || regexp_replace(w.trip_key, '^[^:]+:', ''), 'kind', w.kind)), '[]'::json)
     from watch_trips w where w.cleared_at is null),
  'errors', (select coalesce(json_agg(json_build_object('ws', g.workspace_id, 'errors', g.errors, 'times', g.times)), '[]'::json)
     from (select workspace_id, count(*)::int errors, coalesce(sum(event_count), 0)::float8 times from issue_groups
            where owner = 'yours' and status in ('new', 'escalating', 'regressed') group by workspace_id) g)
) blob`;

type Facts = {
  types: Record<string, string>;
  insights: Array<{ id: string; ws: string; ruleId: string; stableKey: string; severity: string; subject: string;
    evidence: Array<{ name: string; value: unknown }> | null; metricValue: number | null; denominator: number | null; title: string }>;
  todos: Array<{ id: string; ws: string; key: string; title: string | null; tag: string; grp: string | null; technical: boolean; place: number }>;
  trips: Array<{ ws: string; key: string; kind: string }>;
  errors: Array<{ ws: string; errors: number; times: number }>;
};
export type RerenderPlan = {
  insights: Array<{ id: string; title: string }>;
  todos: Array<{ id: string; title: string | null; tag: string; grp: string | null; technical: boolean; place: number }>;
  /** Open to-dos whose finding is not a to-do any more (NOT_TODO_RULES / NOT_TODO_WATCH): they leave the list. */
  gone: string[];
};

const wordsOf = (types: Record<string, string>, ws: string): ResultWords =>
  ((RESULTS as Record<string, ResultWords>)[types[ws] ?? ''] ?? RESULTS.unknown);

/** What changes: a title the owner's words now read differently, a to-do not in its group or place. Nothing else. */
export function planRerender(f: Facts, { crawlTitle }: { crawlTitle?: (issueId: string) => string | null } = {}): RerenderPlan {
  const insightByKey = new Map<string, Facts['insights'][number] & { next: string }>();
  const insights: RerenderPlan['insights'] = [];
  for (const i of f.insights) {
    const next = titleFor(i.ruleId, {
      subject: i.subject ?? '', stableKey: i.stableKey, evidence: i.evidence ?? [], metricValue: i.metricValue,
      denominator: i.denominator, words: wordsOf(f.types, i.ws), crawlTitle,
    }) ?? i.title;
    if (next !== i.title) insights.push({ id: i.id, title: next });
    insightByKey.set(`${i.ws}|insight:${i.stableKey}`, { ...i, next });
  }
  const kindOf = new Map(f.trips.map((t) => [`${t.ws}|${t.key}`, t.kind]));
  const errorsOf = new Map(f.errors.map((e) => [e.ws, e]));

  const todos: RerenderPlan['todos'] = [];
  const gone: string[] = [];
  for (const t of f.todos) {
    const from = insightByKey.get(`${t.ws}|${t.key}`);
    if ((from && NOT_TODO_RULES.includes(from.ruleId)) || NOT_TODO_WATCH.includes(kindOf.get(`${t.ws}|${t.key}`) ?? '')) {
      gone.push(t.id);
      continue;
    }
    let title = t.title;
    let place: Placed | null = null;
    const insight = insightByKey.get(`${t.ws}|${t.key}`);
    if (insight) {
      title = insight.next;
      const pages = String((insight.evidence ?? []).find((e) => e?.name === 'Pages')?.value ?? '');
      place = insightPlace({ ruleId: insight.ruleId, stableKey: insight.stableKey, severity: insight.severity, pages: pages ? pages.split(' · ') : [],
        usual: exitUsual(insight.stableKey, insight.evidence ?? []) });
    } else if (t.key === ERRORS_KEY) {
      const e = errorsOf.get(t.ws);
      if (e) title = errorsTitle(e.errors, e.times);
      place = { group: 'broken', technical: false };
    } else if (t.key.startsWith('watch:')) {
      const kind = kindOf.get(`${t.ws}|${t.key}`);
      if (kind) place = watchPlace(kind);
    }
    const grp = place?.group ?? t.grp;
    const technical = place?.technical ?? t.technical;
    const at = place ? placeOrder(place) : t.place;
    const tag = tagFor(place, t.tag);
    if (title !== t.title || tag !== t.tag || grp !== t.grp || technical !== t.technical || at !== t.place) todos.push({ id: t.id, title, tag, grp, technical, place: at });
  }
  return { insights, todos, gone };
}

/** A SQL string literal: standard_conforming_strings is on, so doubling the quote is the whole escape. */
const TAGS = new Set(['fix', 'grow', 'good']); // todos_tag check (0378)
const lit = (v: string | null): string => (v == null ? 'null' : `'${v.replace(/'/g, "''")}'`);
const uuid = (v: string): string => {
  if (!/^[0-9a-f-]{36}$/i.test(v)) throw new Error(`not a uuid: ${v}`);
  return `'${v}'::uuid`;
};

/** The writes, as plain SQL (the Management API takes no bind parameters): one statement a table, in one transaction. */
export function rerenderWriteSql(plan: RerenderPlan): string | null {
  const parts: string[] = [];
  if (plan.insights.length) {
    parts.push(`update insights i set title = v.title from (values ${plan.insights.map((r) => `(${uuid(r.id)}, ${lit(r.title)})`).join(', ')}) v(id, title) where i.id = v.id;`);
  }
  if (plan.todos.length) {
    parts.push(`update todos t set title = v.title, tag = v.tag, grp = v.grp, technical = v.technical, place = v.place from (values ${plan.todos
      .map((r) => `(${uuid(r.id)}, ${lit(r.title)}, ${lit(TAGS.has(r.tag) ? r.tag : 'fix')}, ${lit(r.grp)}, ${r.technical ? 'true' : 'false'}, ${Math.trunc(r.place)}::smallint)`)
      .join(', ')}) v(id, title, tag, grp, technical, place) where t.id = v.id;`);
  }
  if (plan.gone.length) {
    // As syncTodos ends a to-do its producer no longer hands over: 'gone', never 'confirmed_fixed' (nothing was fixed).
    parts.push(`update todos set status = 'gone', status_changed_at = now() where id in (${plan.gone.map(uuid).join(', ')})
      and status in ('to_do', 'came_back', 'fix_claimed', 'later');`);
  }
  return parts.length ? `begin;\n${parts.join('\n')}\ncommit;` : null;
}
