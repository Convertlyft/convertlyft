// C5: the Ask chunk (askBundle.js), fetched once. A failed fetch resolves to
// null: the dashboard then runs without Ask instead of failing to open.
let bundle = null;
let pending = null;

export function loadAsk() {
  pending ??= import('./askBundle').then(
    (m) => {
      bundle = m;
      return m;
    },
    () => null,
  );
  return pending;
}

/** The Ask chunk if it has arrived, else null. */
export const askBundle = () => bundle;
