// The Traffic attribution card's two reads, and how it reads the answer back (CVL-388 QA-012b).
// ONE place for both, so the card and the contract test against the LIVE handler
// (.archive/web/app/api/reports/attribution/route.ts) cannot drift apart again: #982 shipped a card asking
// `models=` of a live handler that only knew `model=`, and the card hung on "Loading…".

/** The order the comparison table shows them in. */
export const MODELS = ['last_non_direct', 'first', 'last', 'linear', 'position', 'time_decay'];

/** Every model in one call: the table compares them, the tiles read the chosen one. */
export const attributionUrl = ({ ws, from, to, lookback, goal, firstOnly, group }) =>
  `/api/reports/attribution?ws=${ws}&from=${from}&to=${to}&lookback=${lookback}&goal=${goal}&first_purchase=${firstOnly ? 1 : 0}&group=${group}&models=${MODELS.join(',')}`;

export const pathsUrl = ({ ws, from, to, lookback, goal, firstOnly, group, collapse }) =>
  `/api/reports/conversion-paths?ws=${ws}&from=${from}&to=${to}&lookback=${lookback}&goal=${goal}&first_purchase=${firstOnly ? 1 : 0}&group=${group}&collapse=${collapse ? 1 : 0}`;

/** The one answer for every model, as each model's own result: the shared totals with that model's rows. */
export function byModelOf(data) {
  if (!data?.models) return {};
  const { models, ...totals } = data;
  return Object.fromEntries(models.map((m) => [m.model, { ...totals, model: m.model, rows: m.rows }]));
}
