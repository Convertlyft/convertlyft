/**
 * Puts the W7 password-reset email into Supabase Auth (GoTrue), which renders
 * and sends the reset itself: `POST /api/auth/reset` calls GoTrue `/recover`,
 * so `renderPasswordResetEmail` never ran in that path and people got
 * Supabase's bare default (a heading, a sentence, a link). Since 2026-10-11 it
 * also installs and switches on the password-changed notice. Recovery was the
 * only GoTrue email this product triggered — signup and invite create users through
 * the admin API and mail through our own Resend lane.
 *
 *   npx vite-node scripts/supabase-auth-email.ts --dry-run   # print, write nothing
 *   npx vite-node scripts/supabase-auth-email.ts             # PATCH, then read back
 *
 * Needs SUPABASE_ACCESS_TOKEN (a Management API token) and CVL_SUPABASE_REF,
 * from the environment or CVL_CREDENTIALS_FILE.
 */
import { readFileSync } from 'node:fs';
import {
  PASSWORD_CHANGED_SUBJECT,
  PASSWORD_RESET_SUBJECT,
  renderPasswordChangedEmail,
  renderPasswordResetEmail,
} from '../packages/db/src/security-email-templates';

for (const line of (() => {
  try {
    return process.env.CVL_CREDENTIALS_FILE ? readFileSync(process.env.CVL_CREDENTIALS_FILE, 'utf8').split(/\r?\n/) : [];
  } catch {
    return [];
  }
})()) {
  const m = /^(SUPABASE_ACCESS_TOKEN|CVL_SUPABASE_REF)=(.*)$/.exec(line.trim());
  if (m && !process.env[m[1]!]) process.env[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
}

const ref = process.env.CVL_SUPABASE_REF ?? 'xxxxxxxxxxxxxxxxxxxx';
const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!token) {
  console.error('supabase-auth-email: SUPABASE_ACCESS_TOKEN is not set');
  process.exit(1);
}

// GoTrue's own placeholder. escapeHtml leaves it intact (no & < > "), and Go's
// html/template escapes the real URL for the href it lands in.
const { html } = renderPasswordResetEmail({ resetUrl: '{{ .ConfirmationURL }}' });
// 2026-10-11, owner decision: GoTrue's password-changed notice, on and in the same
// design. `{{ .Email }}` is GoTrue's own placeholder for the account address.
const changed = renderPasswordChangedEmail({ email: '{{ .Email }}', forgotUrl: 'https://convertlyft.example/app/#/forgot' });
const want: Record<string, string | boolean> = {
  mailer_subjects_recovery: PASSWORD_RESET_SUBJECT,
  mailer_templates_recovery_content: html,
  mailer_notifications_password_changed_enabled: true,
  mailer_subjects_password_changed_notification: PASSWORD_CHANGED_SUBJECT,
  mailer_templates_password_changed_notification_content: changed.html,
};

const url = `https://api.supabase.com/v1/projects/${ref}/config/auth`;
const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

if (process.argv.includes('--dry-run')) {
  console.log(JSON.stringify({ dry_run: true, ref, keys: Object.keys(want), bytes: html.length + changed.html.length }));
  process.exit(0);
}

const res = await fetch(url, { method: 'PATCH', headers, body: JSON.stringify(want) });
if (!res.ok) {
  console.error(`supabase-auth-email: PATCH answered ${res.status}: ${await res.text()}`);
  process.exit(1);
}
// Read back: a 200 proves the request landed, not that the stored template is ours.
const stored = (await (await fetch(url, { headers })).json()) as Record<string, unknown>;
const ok = Object.entries(want).every(([k, v]) => stored[k] === v);
console.log(JSON.stringify({ ref, updated: ok, recovery: stored.mailer_subjects_recovery, password_changed: stored.mailer_notifications_password_changed_enabled }));
if (!ok) process.exitCode = 1;
