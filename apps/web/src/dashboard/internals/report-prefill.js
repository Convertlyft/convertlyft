/**
 * CVL-560: the free scan's "Continue this report in SEO reports" opens #/seo-reports?url=<the scanned site>, and the
 * SEO reports page fills its address in from it. Only a website address is taken (a bare host, or http/https, no
 * spaces or control characters, at most 2,048 characters); anything else is ignored. Filling it in never starts a
 * report: the owner presses Get the report, which is the spend.
 */
const MAX = 2048;

export function reportUrlFromHash(hash) {
  const i = (hash ?? '').indexOf('?');
  if (i < 0) return '';
  let v;
  try { v = new URLSearchParams(hash.slice(i)).get('url'); } catch { return ''; }
  if (!v || v.length > MAX || /[\s\u0000-\u001f\u007f]/.test(v)) return '';
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(v);
  if (scheme && !/^https?:\/\//i.test(v)) return '';
  try { new URL(scheme ? v : `https://${v}`); } catch { return ''; }
  return v;
}

/**
 * CVL-561: a signed-out visitor who presses "Continue this report in SEO reports" signs in first, and every door lands
 * elsewhere (Google and GitHub on Home, email with a free scan waiting on its findings). So the signed-out gate keeps
 * where they were going, in this browser, for TARGET_MINUTES, and the first signed-in landing goes back there once.
 * Only #/seo-reports?url=<a website address> is ever kept, rebuilt from the checked address on the way in and checked
 * again on the way out: never a path or a URL of the visitor's, so it cannot redirect anywhere else.
 */
export const TARGET_KEY = 'cvl_after_sign_in';
export const TARGET_MINUTES = 30;
const targetOf = (hash) => {
  const url = /^#\/seo-reports\?/.test(hash ?? '') ? reportUrlFromHash(hash) : '';
  return url ? `#/seo-reports?url=${encodeURIComponent(url)}` : null;
};

/** The signed-out gate, on #/seo-reports?url=…: keep it (anything else keeps nothing). Never throws. */
export function rememberReportTarget(hash, store, now = Date.now()) {
  const target = targetOf(hash);
  if (!target) return;
  try { store?.setItem(TARGET_KEY, JSON.stringify({ hash: target, at: now })); } catch { /* storage refused: the door lands as before */ }
}

/** A signed-in landing: the kept target, once (it is removed whatever it held), or null when none is fresh. */
export function takeReportTarget(store, now = Date.now()) {
  let kept = null;
  try {
    kept = JSON.parse(store?.getItem(TARGET_KEY) ?? 'null');
    store?.removeItem(TARGET_KEY);
  } catch { return null; }
  if (!kept || typeof kept.at !== 'number' || now - kept.at > TARGET_MINUTES * 60_000 || now < kept.at) return null;
  return targetOf(kept.hash);
}
