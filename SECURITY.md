# Security

## Reporting a problem

Please report security problems privately, not in a public issue.

- Use **Report a vulnerability** on this repository's Security tab, or
- email support@convertlyft.com with "Security" in the subject.

Say what you found, how to reproduce it, and what an attacker could do with it. We aim to reply within
a few working days. Please give us reasonable time to fix a problem before you publish it.

## What is covered

- The code in this repository, at the latest commit on `main`. Older commits are not patched.
- The hosted service at convertlyft.com, when you test only with your own account and your own
  site's data.

Please do not run denial-of-service tests, send bulk or automated traffic at the hosted service, or
try to read another customer's data.

There is no paid bounty. With your permission we credit reporters in the fix.

## If you run your own copy

You are responsible for your own deployment: its keys, its database access rules, its updates. The
defaults in this repository are placeholders, not secrets. `docs/self-hosting.md` lists every value
you must set yourself.
