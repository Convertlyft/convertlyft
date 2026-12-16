---
name: keeping-the-notebook
description: Saves a finding to the workbench notebook so the owner can come back to it — the question on screen with its dates and totals, a plain-language note with the numbers and their denominators, and its progress (open, done, acted). Use when the owner asks to save, keep, note or remember a finding, at the end of an analysis the owner wants kept, or when reading back what was found before.
routing: save this, keep this, note this, notebook, write it down, what did we find
---

# Keeping the notebook

The notebook is shared with the window. Each analysis keeps the question it was saved from (site, dates,
groups, filters) and its totals at that moment, so it can be opened again exactly.

## Before saving

1. Read what is already there: `wb notes` (Ask: `workbench_notes`). Do not save the same finding twice;
   add to the existing one instead (`wb add <id> "text"`, terminal only).
2. Put the question on screen that proves the finding (the filters and groups the note talks about).
3. Run checking-numbers on every figure in the note.

## Save

`wb save "<title>" "<note>"` (Ask: `workbench_save`, with a title and a note).
- **Title:** what was found, not what was done: "Paid search converts at twice the site's rate", not "Channel analysis".
- **Note:** plain sentences. The numbers with what they are a share of, the dates, the source (live), what it
  suggests, what it does not show, and the next step. Short.
- A note not tied to a question: `wb note "<title>" "<note>"` (terminal only).

## Progress

`wb status <id> open|done|acted ["next step"]` (terminal only): open while looking, done when answered,
acted when the site changed because of it. Ask cannot change a status or delete a note: those are the
owner's.

## Example (invented data)

> **Phones lose most people between the cart and payment** — example.com, 28 days to 23 Nov (live). Of 1,900
> people on phones who added to cart, 410 (22%) reached payment; on desktop 520 of 1,100 (47%). Suggests the
> payment step on phones; it does not show why. Next: three recordings of phone drop-offs at payment.
