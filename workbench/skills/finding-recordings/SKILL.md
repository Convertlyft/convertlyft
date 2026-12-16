---
name: finding-recordings
description: Finds which visits behind a number, a person or a funnel drop-off have a recording that can be played, and hands the owner the links to the app's own player with what to watch for. The workbench cannot watch a recording itself. Use when asked to see what someone did, for recordings or session replays of a group, a page, a funnel step or one person, or to confirm a hypothesis from clicks or a funnel.
routing: recording, recordings, replay, replays, session replay, watch what they did, see what they did
---

# Finding recordings

A recording is the visit as the person saw it. The workbench lists which visits have one that can be
played and gives the link to the app's player; the owner signs in there and watches. You cannot watch it:
never describe what a recording shows.

## Ways in

- **The newest recordings of a site.** With no filter on screen, `wb recordings --site=<name>` (Ask:
  `workbench_recordings`) lists the people behind the newest recordings in the dates (50 at most), each with
  the link to their newest one. The answer says how many recordings it looked at.
- **People behind a number.** Put the group on screen with a filter or an open number (finding-who-converts),
  then the same command: the people listed who have a recorded visit. `wb users` shows a Recorded column too.
- **One person.** `wb user <id>` (Ask: `workbench_user`) lists every visit in the dates and, for each visit
  with a recording, its player link.
- **A funnel drop-off.** `wb funnel …` on live data lists, per step, the newest 20 people who dropped there
  and which have a recording (building-funnels).
- **A page problem.** After reading-page-behaviour, filter to people who landed on that page
  (`wb only first_landing <path>`) and list recordings; say the recording is of the visit, not only that page.

## Hand it to the owner

For each link: who it is (an id is enough), when, which device, and **what to watch for** in one line
taken from the hypothesis ("the plan switch on /pricing; did it answer?"). Two or three links, not twenty.

## Limits

- Only recordings that can be played are listed.
- With no filter, the list looks at the newest 2,000 recordings that began in the dates and no further. To reach
  older ones, end the dates earlier (`wb fix <YYYY-MM-DD>`) or set a filter.
- Not every visit has a recording: an empty list means none was stored for those people, not that they did nothing.
- The player asks the owner to sign in; the link carries the site and the visit, nothing else.
- What a recording shows is the owner's to report back. Until then the hypothesis stays a hypothesis.
