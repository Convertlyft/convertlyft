import { targetKey, targetLabel } from './behavior';
import { deadClickAnsweredSql } from './behaviour-rules';
import type { PgDriver } from './driver';
import type { CaptureDevice } from './heatmap';

/**
 * CVL-388 (owner "name the fix", rage/dead; Pane 3's to-do "Evidence"): WHICH element a rage or dead-click to-do is
 * about, and where its clicks landed — the read behind the element crop (apps/mcp-server/lib/render/element-crop.ts).
 * The element is picked once, by the same identity and words the rage and dead tools use (behavior.ts targetKey /
 * targetLabel), so the crop's label is the one the Do line names; a watch to-do names its element by its words.
 */
export type CropKind = 'rage' | 'dead';
export interface CropTarget { kind: CropKind; path: string; label: string | null }

/** The rage/dead to-do's element target, or null for any other to-do. */
export function cropTargetOf(todo: { problem_key: string; finding: { rule_id: string; subject: string } | null }): CropTarget | null {
  const rule = todo.finding?.rule_id;
  if (rule === 'friction.rage' && todo.finding?.subject) return { kind: 'rage', path: todo.finding.subject, label: null };
  if ((rule === 'friction.dead-cta' || rule === 'friction.dead-block') && todo.finding?.subject) {
    return { kind: 'dead', path: todo.finding.subject, label: null };
  }
  // watch-rules.ts: subject `${path}::${element words}`.
  const w = /^watch:(rage_clicks|dead_clicks):(.+?)::(.+)$/.exec(todo.problem_key);
  if (w) return { kind: w[1] === 'rage_clicks' ? 'rage' : 'dead', path: w[2]!, label: w[3]! };
  return null;
}

/** How long back the clicks are read: the presence rules' week (tiered.ts). */
export const CROP_DAYS = 7;

/** A phone screen is under 768 CSS px wide, a computer's 1024 or more; a tablet in between is placed on neither photo. */
export const deviceOfWidth = (vw: number): CaptureDevice | null => (vw > 0 && vw < 768 ? 'mobile' : vw >= 1024 ? 'desktop' : null);

export interface CropSource {
  element_key: string;
  label: string | null;
  device: CaptureDevice;
  /** The clicks on that device class that carry a page position. */
  spots: Array<{ px: number; py: number; vw: number }>;
  /** The first of those clicks, ISO. */
  first_at: string;
}

const WORDS = (a: string) => `coalesce(nullif(${a}.properties->>'target_label', ''), nullif(btrim(${a}.properties->'elements'->0->>'text'), ''), 'an element')`;

/**
 * The element (most bursts or unanswered dead clicks on the page in the last CROP_DAYS; a watch's by its words) and the
 * page positions of its clicks on the device class that has more of them. Null when no click of it carries a position
 * (the heatmap lane was not on for those visits).
 */
export async function cropSource(db: PgDriver, workspaceId: string, t: CropTarget, now = new Date()): Promise<CropSource | null> {
  const key = t.kind === 'rage' ? 'rageclick' : 'dead_click';
  const rows = await db.query<{ element_key: string; label: string | null; spots: Array<{ px: number; py: number; vw: number; at: string }> }>(
    `with c as (select ${targetKey('e')} k, ${targetLabel('e')} label, e.properties->'spot' sp, e.occurred_at
       from events_v2 e
       where e.workspace_id = $1 and e.path = $2 and e.event_key = $3 and not e.is_internal
         and e.occurred_at >= $5::timestamptz - ($6::int * interval '1 day')
         and e.received_at >= $5::timestamptz - ($6::int * interval '1 day') - interval '5 minutes'
         and ($4::text is null or ${WORDS('e')} = $4::text)
         ${t.kind === 'dead' ? `and not ${deadClickAnsweredSql('e')}` : ''}),
     top as (select k, min(label) label, count(*) n from c where k is not null group by k order by n desc, k limit 1)
     select top.k element_key, top.label,
       coalesce(json_agg(json_build_object('px', (c.sp->>'px')::float8, 'py', (c.sp->>'py')::float8, 'vw', (c.sp->>'vw')::float8,
           'at', to_char(c.occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) order by c.occurred_at)
         filter (where jsonb_typeof(c.sp) = 'object' and c.sp ? 'px' and c.sp ? 'py' and c.sp ? 'vw'), '[]'::json) spots
     from top join c using (k) group by top.k, top.label`,
    [workspaceId, t.path, key, t.label, now.toISOString(), CROP_DAYS],
  );
  const row = rows[0];
  if (!row) return null;
  const by: Record<CaptureDevice, typeof row.spots> = { desktop: [], mobile: [] };
  for (const s of row.spots) {
    const d = deviceOfWidth(Number(s.vw));
    if (d) by[d].push(s);
  }
  const device: CaptureDevice = by.mobile.length > by.desktop.length ? 'mobile' : 'desktop';
  const spots = by[device];
  if (spots.length === 0) return null;
  return {
    element_key: row.element_key,
    label: row.label,
    device,
    spots: spots.map((s) => ({ px: Number(s.px), py: Number(s.py), vw: Number(s.vw) })),
    first_at: spots[0]!.at,
  };
}

/** CVL-392: the element's own tag, id, first class and link, so a dead click's Do line can name the link it has. */
export interface SampleElement { tag: string | null; id: string | null; class0: string | null; href: string | null }

/** A to-do detail never waits longer than this on its sample element; past it, it has none. */
export const SAMPLE_TIMEOUT_MS = 2000;

/**
 * [removed when published: a note that named a real site or a private business detail]
 * counted click of ONE rage or dead-click to-do (its page, a watch's words), read only when that to-do is opened —
 * the drawer and cvl_todo_detail — never by a room. One row, newest first on (workspace_id, event_key, received_at),
 * [removed when published: a note that named a real site or a private business detail]
 * SAMPLE_TIMEOUT_MS; a timeout or any failure is no sample, never a failed detail.
 */
export async function sampleElement(db: Pick<PgDriver, 'transaction'>, workspaceId: string, t: CropTarget, now = new Date()): Promise<SampleElement | null> {
  try {
    return await db.transaction(async (tx) => {
      await tx.exec(`set local statement_timeout = '${SAMPLE_TIMEOUT_MS}ms'`);
      const rows = await tx.query<SampleElement>(
        `select z.e0->>'tag' tag, nullif(z.e0->>'id', '') id, nullif(z.e0->'classes'->>0, '') class0, left(nullif(z.e0->>'href', ''), 200) href
           from (select e.properties->'elements'->0 e0 from events_v2 e
             where e.workspace_id = $1 and e.event_key = $3 and e.path = $2 and not e.is_internal
               and e.received_at >= $5::timestamptz - ($6::int * interval '1 day') - interval '5 minutes'
               and jsonb_typeof(e.properties->'elements'->0) = 'object'
               and ($4::text is null or ${WORDS('e')} = $4::text)
               ${t.kind === 'dead' ? `and not ${deadClickAnsweredSql('e')}` : ''}
             order by e.received_at desc, e.event_id limit 1) z`,
        [workspaceId, t.path, t.kind === 'rage' ? 'rageclick' : 'dead_click', t.label, now.toISOString(), CROP_DAYS],
      );
      return rows[0] ?? null;
    });
  } catch {
    return null;
  }
}
