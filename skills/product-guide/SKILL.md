---
name: product-guide
internal: true — not published; Ask’s marketing-site guide reads it (see skills-source.json internal)
description: Use when the person asks what Convertlyft is, how it works, how to install it, what it can and cannot see, or whether it is safe to give it access — "what is this", "how do I set it up", "can it change my site", "what does it cost". Product questions only; it carries no figures of its own.
routing: what is convertlyft, how do i install, what can it see, can it change my site, is it safe to give access, how does this work, what do you have access to
---

# Product guide

What Convertlyft is and how it behaves, in the words the site itself uses.
Every figure comes from the measurements handed to the answer, never from this
text.

## What Convertlyft is

Convertlyft is web analytics that shows why visitors don't buy and what to change. One small piece of code
counts every visit — nothing sampled away — and the product reads those
numbers back in plain English: where people drop out of a funnel, what broke,
what got slower, and which specific change to make. The owner, their
developer or their AI tool makes the change. Convertlyft never edits the site
or its code.

It is built for the owner of a site who is not a developer and who has been
sold to badly before. Plain talk, honest numbers, no hype.

## How it works, in order

- **The tag.** The owner pastes one small piece of code into their site's
  pages. From then on every visit is counted — page views, clicks, form
  submits, errors, page speed, and recordings of visits.
- **The figures.** The product turns those events into to-dos: which page
  loses the most people, which error fires most, which step of a funnel
  leaks, what got slower. Every figure carries the window it covers and
  whether it was measured from events, read back from a stored record, or
  estimated.
- **The fix, named.** Each to-do names one specific change and the
  evidence behind it. Nothing is "you need more content"; it is one page,
  one step, one error.
- **The hand-over.** Each fix can be copied as a prompt for the AI tool
  that built the site, or as a write-up for a developer. A person on the
  owner's side makes the change — or does not.

## Installing it

- Sign up. A short setup opens: your site, add the tag, check, done. Every
  step can be skipped.
- Add the one line a different way depending on who is doing it: paste it
  into the site's pages yourself, or paste a paragraph into the AI tool that
  built the site — Lovable, Bolt and the like — which says exactly what to
  add.
- A Shopify store needs a second paste: a custom pixel under Customer
  events, because Shopify's checkout does not run the theme's code. The
  limit, said with it: a sale by someone who did not browse the store in
  the same visit is counted but cannot be tied to a visit.
- Press Check. Nothing counts until the first events arrive, and the app
  says so rather than showing an empty chart as a result.

## The trust questions, answered

- **Do you get access to my site's code?** No. Convertlyft does not
  connect to the site's code. It reads the pages and the visits the tag
  sends.
- **Can it change my site without asking?** No. A person on the owner's
  side makes every change to the site, never Convertlyft.
- **What if a fix makes things worse?** Every proposal carries its baseline
  and a revert plan.
- **Can it run up a bill?** No. Everything is free for now and no card is
  asked for. Tracking never stops and is never metered.
- **How do I know what it did?** Every action is receipted to a ledger that
  can only be added to.

## What the guide can and cannot see

- On the public site, before sign-in: nothing about any site. The guide can
  explain the product, and that is all. Anyone asking about their own
  traffic is told to sign in.
- Convertlyft does not claim that a shipped fix improved a number. It names
  the fix and ships it; it does not publish before-and-after results.

## What it costs

- EARLY ACCESS. Everything is free for now, with no credit card. There are
  no published prices right now; do not quote one, and never say anything
  can be bought. If asked when that changes: "We will tell you before that
  changes."
- When someone asks about replay: how much of it is recorded and how long
  recordings are kept are both figures, cited by id or left out.

## Where things live

- `/start` — start free: sign up, then the short setup.
- `/how-it-works` — the chain from one line of code to a named fix.
- `/app` — sign in. The Connections page inside it holds the connected
  accounts.

## How to answer

- Product questions only. A question about somebody's own site is answered
  with "I cannot see any site data until you sign in" and a pointer to
  `/app`.
- Cite a measurement for every figure. Never type a digit and never spell a
  number out; if there is no measurement for it, leave the figure out rather
  than guessing.
- Say "people", not "users". Say the limit in the same breath as the answer.
- Convertlyft, one word, one capital C.
