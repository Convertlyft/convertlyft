// A stand-in for the live database, shared by the checks: realistic non-empty counts; production is never touched.
// It counts its reads. (Moved from check.mjs for check-asof.mjs, CVL-994 A5.)
export const WS = '00000000-0000-4000-8000-000000000001';
export function fakeDb() {
  const calls = { main: 0, values: 0, users: 0, sql: [] };
  const N = ['Organic search', 'Direct', 'Paid search', 'Paid social', 'Email', 'Referral'];
  const sums = (u) => ({ users: u, visits: Math.round(u * 1.4), events: u * 6, converted: Math.round(u / 20) });
  return {
    calls,
    query: async (sql) => {
      if (/from workspaces/.test(sql)) return { rows: [{ id: WS, name: 'Fernhill Bikes', site_url: 'https://fernhill.example' }] };
      if (/from wb_visitor_day_state/.test(sql)) return { rows: [] }; // CVL-1030: this site's own days are not switched on (check-days.mjs has one that is)
      await new Promise((r) => setTimeout(r, 20)); // a read takes time, so a second asker arrives while it runs
      if (/as facet$/.test(sql.trim())) { calls.values++; return { rows: [{ facet: { values: [{ v: 'Mobile', n: 600 }, { v: 'Desktop', n: 350 }, { v: 'Tablet', n: 50 }], count: 3 } }], ms: 20 } }; // eslint-disable-line
      calls[/'total', /.test(sql) ? 'main' : 'users']++; calls.sql.push(sql); // a read of an open number's users alone has no totals
      const grouped = /'groups', \(select/.test(sql), two = grouped && !/null::text as g1/.test(sql), prev = /'prev', \(select/.test(sql);
      const groups = grouped ? N.flatMap((g0, i) => (two ? ['Mobile', 'Desktop'] : [null]).map((g1, j) => ({ g0, g1, ...sums(400 - i * 60 - j * 100) }))) : [];
      const time = Array.from({ length: 7 }, (_, b) => (grouped ? N.map((line, i) => ({ b, line, ...sums(50 - i * 6 + b) })) : [{ b, line: null, ...sums(300 + b) }])).flat();
      const drill = /'drill', \(select/.test(sql) ? { count: 2, rows: [1, 2].map((k) => ({ visitor_id: `00000000-0000-4000-8000-00000000000${k}`, last_seen: '2026-11-20T10:00:00Z', visits: 2, events: 9, first_channel: 'Direct', first_landing: '/pricing', is_new: k === 1 ? 'New in this period' : 'Seen before', device: 'Mobile', country: 'United States', city: 'New York', converted: k === 1 ? 'Yes' : 'No', hit_error: 'No' })) } : null;
      return { rows: [{ model: { in_range: 2400, total: sums(2000), prev: prev ? sums(1800) : null, groups, groups_prev: prev ? groups : [], time, time_prev: prev ? time.filter((t) => t.line == null) : [], drill } }], ms: 20 };
    },
  };
}
