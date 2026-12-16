# Convertlyft

Web analytics that records what visitors do on a customer's site and shows why they don't buy. This file names the storage concepts behind recordings and raw visitor history; owner-facing wording lives in `docs/GLOSSARY.md`.

## Language

### Recordings

**Settled recording**:
A recording that has received no upload for 6 minutes, after which its contents are treated as final for playback.
_Avoid_: finished, closed, cooled (cooled was the old 3-day rule)

**Packed recording**:
A **settled recording** whose upload files have been folded into one file, with later stragglers still played alongside it.
_Avoid_: archived, compressed, merged

### Raw history

**Hot window**:
How far back raw visitor events stay in Postgres; older events are still kept, in cheaper storage, up to the promised history length.
_Avoid_: retention (that is the promised total, not where the data lives), TTL

## Relationships

- A recording becomes a **settled recording** before it can become a **packed recording**; packing never makes a recording unplayable.
- The **hot window** is shorter than the promised history, so history outside the **hot window** is kept but not in Postgres.

## Example dialogue

> **Dev:** "Can the packer take this recording now?"
> **Domain expert:** "Only once it's a **settled recording**. If an upload lands after it's a **packed recording**, the player shows that straggler too."
> **Dev:** "And a visit from 18 months ago, is it deleted?"
> **Domain expert:** "No. It's outside the **hot window**, so it isn't in Postgres, but we keep 24 months in total."
