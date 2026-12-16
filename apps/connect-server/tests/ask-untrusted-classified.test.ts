import { describe, expect, it } from 'vitest';
import { ASK_TOOL_NAMES, GITHUB_ONLY_ASK_TOOLS, type AskToolOutcome } from '../lib/ask-tools.ts';
import { METRICS } from '../lib/ask-metrics.ts';
import { historyUntrusted, readUntrusted, TRUSTED_READINGS, UNTRUSTED_READINGS } from '../lib/ask-untrusted.ts';

// CVL-400 row 5 (OCR CON-252, CF NV-03): the untrusted list was a blocklist, so a reading
// nobody put on it counted as our own words — cvl_replays_list (a visitor-chosen session id)
// reached the narration brief that way. Every Ask tool is now classified, and an unclassified
// name is untrusted.

const ALL = [...new Set([...ASK_TOOL_NAMES, ...GITHUB_ONLY_ASK_TOOLS])].sort();
const ok = (name: string): AskToolOutcome => ({ name, ok: true, payload: {} }) as AskToolOutcome;

/** The string fields each tool hands the narration brief (ask-metrics projections). A 'date'
 *  that does not parse is passed through as written (ask-dates ownerDate), so it counts too. */
const STRING_UNITS = new Set(['text', 'date']);
function textFields(tool: string): string[] {
  const p = METRICS[tool];
  if (!p) return [];
  const scalars = (p.scalars ?? []).filter((m) => STRING_UNITS.has(m.unit)).map((m) => m.field);
  const lists = (p.lists ?? []).flatMap((l) => l.columns.filter((c) => STRING_UNITS.has(c.unit)).map((c) => `${l.source}[].${c.field}`));
  return [...scalars, ...lists].sort();
}

describe('every Ask tool is classified (CVL-400)', () => {
  it('each tool on the menu is in exactly one of the two sets', () => {
    for (const name of ALL) {
      expect({ name, both: TRUSTED_READINGS.has(name) && UNTRUSTED_READINGS.has(name) }).toEqual({ name, both: false });
      expect({ name, classified: TRUSTED_READINGS.has(name) || UNTRUSTED_READINGS.has(name) }).toEqual({ name, classified: true });
    }
  });

  it('a reading on neither list counts as a stranger’s text, now and in a stored thread', () => {
    expect(readUntrusted([ok('cvl_some_new_reading')])).toBe(true);
    expect(historyUntrusted([{ untrusted: null, tools_used: ['cvl_some_new_reading'] }])).toBe(true);
  });

  it.each(['cvl_replays_list', 'cvl_funnels_list', 'cvl_todos_list', 'cvl_proposals_list', 'cvl_experiment_results', 'cvl_seo_rank', 'cvl_seo_keywords'])(
    '%s quotes visitor or provider text into the brief, so it is untrusted',
    (name) => {
      expect(UNTRUSTED_READINGS.has(name)).toBe(true);
      expect(readUntrusted([ok('cvl_kpi'), ok(name)])).toBe(true);
    },
  );

  // A trusted tool's text fields are vetted one by one: our own words, enums, owner-only
  // text. Adding a text field to a trusted tool fails here until someone decides it.
  it('the text a trusted tool hands the brief is exactly this vetted list', () => {
    const actual = Object.fromEntries(
      [...TRUSTED_READINGS].sort().map((t) => [t, textFields(t)] as const).filter(([, f]) => f.length > 0),
    );
    expect(actual).toEqual({
      cvl_connections_list: ['connections[].service', 'connections[].state'], // our words for a provider and its state
      cvl_github_access: ['app', 'note', 'push', 'repository', 'status'], // our constants; the repo name is never returned
      cvl_install_verify: ['last_event_at', 'state'], // a server timestamp; TagState said in TAG_WORDS (CVL-649 S5.3)
      cvl_kpi: ['window.from', 'window.to'], // the window the server read
      cvl_recall: ['rows[].created_at', 'rows[].kind', 'rows[].receipt_stale', 'rows[].statement', 'rows[].turn_stale'], // kept notes; a timestamp; kind and swept evidence in our words
      cvl_remember: ['kind'], // what was kept, said in MEMORY_WORDS
      cvl_sessions_summary: ['by_channel[].source'], // CHANNEL_WORDS, not the raw channel
    });
  });
});
