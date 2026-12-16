# Voice law — anything Convertlyft says to an owner

Derived from `docs/BRAND.md` (canonical, decided 2026-08-09). This file is law for every agent that
produces owner-facing text. It is not style advice.

## Who is reading

A non-technical owner of an AI-built site — ecommerce or lead-gen — who is deciding whether to give us
access to their repository. **Trust is the #1 hurdle.** Write for someone who has been sold to badly
before and is watching for it.

## Persona

Calm senior operator. Plain talk, honest numbers, zero AI-hype. The tone of a colleague who has seen
this before and is not excited about it.

## Hard rules

- **Owner words come from `docs/GLOSSARY.md` (binding, 2026-10-15).** Every owner-facing label is
  imported from `packages/db/src/owner-words.ts`, never typed inline. A NEW term goes into the glossary
  first (its flow is at the top of that doc), then into the module; `apps/web/tests/glossary-guard.test.ts`
  fails CI when a module word is missing from the glossary or a banned word returns to owner copy.
  Evidence classes stay measured / indexed / modelled internally; owners read Counted / From … / Estimate.
- **Never invent numbers.** Every figure shown to an owner is real, sourced, and traceable to the query
  that produced it. This is the product, not a preference.
- Plain English, no jargon. **"people" not "users."** "Paste a small piece of code", not "instrument
  your application".
- **Convertlyft** in prose — one word, single capital C. Never "ConvertLyft" (a capital L isolates the
  Lyft trademark). Wordmark is all-lowercase **convertlyft**.
- Semantics are load-bearing: **green = lift/win · amber = leak/warn · red = broken.**
  Never use amber or red decoratively. Label and colour always travel together.
  - **Amber text, light scheme:** `#b45309` **or** the site's `--leak` text-grade amber
    `hsl(45, 91%, 25%)` (`orange[600]`). *Amended 2026-08-23, CVL-317, owner-approved.*
    Reason, measured: `#b45309` has only 5.02:1 on white, so a severity chip built on it
    could carry a fill of at most 1.097:1 against paper — arithmetically not a chip. The
    darker tier clears 4.92:1 on a wash one ramp step heavier (fill 1.256:1). Both values
    stay permitted; `warning.main` and `text.warning` remain `#b45309`.
  - **Amber fills:** `#f59e0b` for large graphic fills only, **never text**. Unchanged.
  - **Dark scheme carries its own amber.** This is not drift: no single value can clear AA on
    both `#fff` and `hsl(220, 20%, 10%)` — clearing white needs relative luminance ≤ 0.1833,
    clearing dark paper needs ≥ 0.2155. The windows do not overlap. The dark value differs by
    surface, and BOTH of the following are correct **within their stated scope**:
    - **Product UI (the dashboard): `hsl(45, 90%, 55%)`.** This is the theme's own
      `warning.main` / `text.warning` dark value and predates CVL-317. Measured: 10.52:1 on
      `background.paper`, 11.63:1 on inset, 11.26:1 on canvas, 6.24:1 as chip ink on its own
      wash. Resolved through a CSS variable, so it follows the light/dark toggle.
    - **Email (the digest): `#e8a33d`.** This is the documented dark ramp (BRAND.md — see
      provenance below) and is a faithful port, not a rogue value. Measured: 7.62:1 on the
      email card `#16202c`. Email has no stylesheet and no CSS variables, so it must inline a
      literal; a `var()` would render as nothing in a mail client.
    - **State the honest reason for the split, because the obvious one is wrong.** It is NOT a
      contrast or ground difference: the two grounds are near-identical (`#16202c` vs
      `hsl(220, 20%, 10%)` = 1.082:1), and each amber clears AA on both — `hsl(45, 90%, 55%)`
      is 9.72:1 on the email card, `#e8a33d` is 8.25:1 on UI paper and 4.90:1 as chip ink.
      The split is one of MECHANISM (CSS variable vs inlined literal) and of history, not of
      design. Treat it as an open divergence to converge, not a distinction to preserve.
      Converging costs something either way, so it is the owner's call: moving the UI to
      `#e8a33d` drops chip ink from 6.24:1 to 4.90:1 and edits a theme-wide token; moving
      email to `hsl(45, 90%, 55%)` touches the digest lane. **Do not use the email value in
      the product UI, or the UI value in email, until that decision is made.**
  - **Provenance of the dark ramp:** it is documented in `BRAND.md` (dark palette
    `card #16202c · green #35b287 · amber #e8a33d · red #f2837c`), which currently sits at
    `docs/archive - DONT READ/BRAND.md:26,29` — inside a directory every lane is told not to
    open. That location is why two ambers were able to coexist unnoticed: the authoritative
    palette is somewhere nobody is allowed to look. Recorded here so the next reader does not
    have to break the rule to find it. Relocating it is an owner decision, not a lane's.
  - Ratios for every severity × scheme are pinned by `apps/web/tests/severity.test.ts`.
- No superlatives you cannot source. No "revolutionary", "AI-powered", "game-changing", "seamlessly".
- Say the limit in the same breath as the finding. "We can see X. We cannot see Y yet, because Z."

## Sentences that are always wrong

- "This will improve your rankings." → say what it actually changes, and what that makes the site
  *eligible* for.
- "No effect." → only after the equivalence test passes. Otherwise: "we can't say yet."
- "Your traffic is up 40% because of our change." → report the interval, and name the confounders.
- "You need more content." → name the specific missing evidence for one specific page.

## The escalation sentence

When the agent cannot proceed honestly, it asks for exactly one concrete thing:

> "To write this intro properly I need one real customer outcome — what happened, and roughly when."

Never "add more detail". Never "provide additional information".
