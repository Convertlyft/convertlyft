// E4: the scrub rules live in @convertlyft/db so the replay ingest re-runs the
// very same rules on the server; the recorder bundles them from there.
export * from '../../db/src/rec-scrub';
