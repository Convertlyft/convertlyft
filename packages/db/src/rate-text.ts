/**
 * A rate as an owner reads it: one decimal from 0.1%, one significant digit below that, "<0.01%" below that.
 * [removed when published: a note that named a real site or a private business detail]
 * (owner screenshot, 2026-10-21). Only a true zero reads 0.0%, and a rate short of all never reads 100.0%.
 */
export function rateText(ratio: number | null | undefined): string {
  if (ratio == null) return '—';
  const r = Number(ratio);
  // 12 significant digits drop float noise, so a tie rounds up as (100*n)/d did: 23/80 is 28.75%, not 28.749999…
  const p = Number((r * 100).toPrecision(12));
  if (!Number.isFinite(p)) return '—';
  const a = Math.abs(p);
  const sign = p < 0 ? '-' : '';
  if (a === 0 || a >= 0.1) {
    const oneDp = Math.round(Number((a * 10).toPrecision(12))) / 10;
    // 0.9998 (errors present) must not read "100.0%": the crash-free tile picks this rate exactly when errors exist.
    if (r > 0 && r < 1 && oneDp >= 100) return '99.9%';
    return `${sign}${oneDp.toFixed(1)}%`;
  }
  return a < 0.01 ? `${sign}<0.01%` : `${sign}${Number(a.toPrecision(1))}%`;
}

/** The same rule for screens that show whole percents ("50%"): 1% and up stay whole, a real share below 1% reads as
 *  rateText does ("0.2%"), never "0%" (UX QA 10-21: attribution "Share: 0%" for 1 of 433 buyers), and, as rateText,
 *  a share short of all never reads "100%". */
export function wholeRateText(ratio: number | null | undefined): string {
  if (ratio == null) return '—';
  const r = Number(ratio);
  const p = Number((r * 100).toPrecision(12));
  if (!Number.isFinite(p)) return '—';
  if (p !== 0 && Math.abs(p) < 1) {
    // 0.95% to just under 1% rounds to "1.0%" at one decimal: say it whole, "1%", like the shares beside it (#1384 LOW).
    const t = rateText(ratio);
    return t === '1.0%' || t === '-1.0%' ? t.replace('.0', '') : t;
  }
  const whole = Math.round(p);
  return r > 0 && r < 1 && whole >= 100 ? '99%' : `${whole}%`;
}
