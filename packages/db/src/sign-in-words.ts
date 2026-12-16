/**
 * GRW-3 (docs/GLOSSARY.md D29): the sign-in and sign-up screen's own words: what a "Continue with Google / GitHub"
 * button says once pressed, while the provider page loads (about 5–6 s), and CVL-570's sign-up and confirmation-link lines. Part of the owner words (owner-words.ts re-exports it into OWNER_WORD_TABLES); kept in its
 * own module because the sign-in screen is in /app's first download, and importing owner-words.ts there costs
 * ~7.3 KB brotli over the C6 budget (scripts/ci/bundle-budget.mjs). The static site (Home Page/site/oauth-wait.js)
 * repeats the words, pinned by apps/web/tests/oauth-opening.test.ts.
 */
export const SIGN_IN = {
  openingGoogle: 'Opening Google…',
  openingGithub: 'Opening GitHub…',
  // CVL-570 (owner 2026-10-29): the password is chosen once, on the emailed link's page.
  signupNoPassword: 'We’ll email you a link. Open it to choose your password.',
  neverOpened: 'New here and never opened your link? Sign up again and we’ll send a new one.',
  linkExpired: 'That confirmation link was already used or has expired. If you already chose your password, sign in. If not, sign up again and we’ll send a new link.',
} as const;
