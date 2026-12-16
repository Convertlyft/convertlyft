// CVL-388 S-A (0404): the support allowance grant's words. Pure, tested in apps/web/tests/admin-allowance-grants-logic.test.ts.

export const GRANT_KIND_LABEL = {
  page_plans: 'SEO content briefs',
  keywords: 'Google rankings tracked',
  competitors: 'Competitors tracked',
  fix_drafts: 'Fix drafts (hidden fair-use cap)',
};

const num = (v) => Number(v).toLocaleString('en-US');

/** The request body the preview route reads. */
export const grantRequestBody = (form, accountId) => ({
  billing_account_id: accountId, kind: form.kind, extra: Number(form.extra), until: form.until, reason: form.reason,
});

/** "SEO content briefs: 15 → 115 (+100 until 2026-10-31; 3 used)". */
export function grantPreviewLine(preview) {
  if (!preview?.ok) return '';
  const last = new Date(Date.parse(preview.grant.endsAt) - 86_400_000).toISOString().slice(0, 10);
  return `${GRANT_KIND_LABEL[preview.grant.kind]}: ${num(preview.before.limit)} → ${num(preview.after.limit)} (+${num(preview.grant.extra)} until ${last}; ${num(preview.after.used)} used)`;
}

const ERRORS = {
  bad_account: 'Pick an account.',
  bad_kind: 'Pick what to grant.',
  bad_extra: 'Enter how many, from 1 to 100,000.',
  bad_until: 'Pick the last day, today or later (UTC).',
  reason_required: 'A reason is required; it is kept in the audit log.',
  no_account: 'That account does not exist.',
  no_v2_allowance: 'This account has no Pricing v2 allowance, so a grant would change nothing.',
  step_up_required: 'Confirm with your authenticator first.',
};
export const grantErrorText = (code) => ERRORS[code] ?? 'The grant did not run. Nothing changed.';
